//! Disk health from SMART data.
//!
//! `smartctl` needs root, so it runs through the narrow `hublo-smart` helper (sudo, one whole
//! disk per call). Hublo turns the JSON it prints into a status and a list of findings.

use std::{
    collections::HashMap,
    future::Future,
    time::{Duration, Instant},
};

use axum::{Json, Router, extract::State, routing::get};
use chrono::{SecondsFormat, Utc};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{process::Command, sync::Mutex};

use crate::{
    AppState,
    error::{ApiQuery, Result},
};

/// SMART data changes slowly and every read is a (cheap) disk command.
const TTL: Duration = Duration::from_secs(10 * 60);
/// Without a usable `smartctl` the answer can change as soon as it is installed.
const UNAVAILABLE_TTL: Duration = Duration::from_secs(60);
const FORCE_INTERVAL: Duration = Duration::from_secs(30);
const READ_TIMEOUT: Duration = Duration::from_secs(30);

pub fn routes() -> Router<AppState> {
    Router::new().route("/storage/health", get(health))
}

#[derive(Clone, Copy, Serialize, PartialEq, PartialOrd, Debug)]
#[serde(rename_all = "lowercase")]
enum Status {
    Unknown,
    Ok,
    Warning,
    Critical,
}

#[derive(Clone, Serialize, PartialEq, Debug)]
struct Finding {
    code: &'static str,
    severity: Status,
    value: Option<i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskHealth {
    id: String,
    dev_path: String,
    model: Option<String>,
    size: u64,
    /// "hdd", "ssd", "nvme" or "unknown".
    kind: &'static str,
    status: Status,
    findings: Vec<Finding>,
    temperature_c: Option<i64>,
    power_on_hours: Option<u64>,
    /// Estimated share of the flash endurance already used.
    percentage_used: Option<u64>,
    reallocated_sectors: Option<u64>,
    pending_sectors: Option<u64>,
    checked_at: Option<String>,
    /// Shown from an earlier reading because the drive is asleep.
    stale: bool,
    /// Why there is no reading: "standby", "unsupported" or "failed".
    error: Option<&'static str>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    available: bool,
    /// Why SMART cannot be read at all: "not_installed", "helper_missing" or "permission_denied".
    reason: Option<&'static str>,
    status: Status,
    checked_at: Option<String>,
    disks: Vec<DiskHealth>,
}

#[derive(Default)]
pub struct Cache {
    taken: Option<Instant>,
    report: Option<Report>,
    /// The last good reading of each disk, for drives that are asleep when asked again.
    last_good: HashMap<String, DiskHealth>,
}

pub type Shared = Mutex<Cache>;

#[derive(Deserialize)]
struct CheckQuery {
    #[serde(default)]
    force: bool,
}

async fn health(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<CheckQuery>,
) -> Result<Json<Report>> {
    // Holding the lock while reading makes concurrent callers share one reading.
    let mut cache = state.0.smart.lock().await;
    if let (Some(taken), Some(report)) = (cache.taken, cache.report.as_ref()) {
        let ttl = if report.available {
            TTL
        } else {
            UNAVAILABLE_TTL
        };
        let age = taken.elapsed();
        if age < ttl && !(query.force && age >= FORCE_INTERVAL) {
            return Ok(Json(report.clone()));
        }
    }
    let helper = state.0.config.smart.helper.clone();
    let last_good = std::mem::take(&mut cache.last_good);
    let reader = |device: String, kind: &'static str| {
        let helper = helper.clone();
        async move { run_helper(&helper, &device, kind).await }
    };
    let (report, last_good) = match list_disks().await {
        Ok(disks) => build_report(disks, last_good, reader).await,
        Err(error) => {
            tracing::warn!(%error, "could not list disks for the health check");
            (unavailable("failed"), last_good)
        }
    };
    cache.last_good = last_good;
    cache.taken = Some(Instant::now());
    cache.report = Some(report.clone());
    Ok(Json(report))
}

fn unavailable(reason: &'static str) -> Report {
    Report {
        available: false,
        reason: Some(reason),
        status: Status::Unknown,
        checked_at: None,
        disks: Vec::new(),
    }
}

/// A physical disk as `lsblk` lists it.
#[derive(Clone, Debug, PartialEq)]
struct Disk {
    name: String,
    path: String,
    model: Option<String>,
    size: u64,
    rotational: bool,
    usb: bool,
}

fn parse_disks(output: &[u8]) -> serde_json::Result<Vec<Disk>> {
    let tree: Value = serde_json::from_slice(output)?;
    let truthy = |value: &Value| match value {
        Value::Bool(flag) => *flag,
        Value::String(text) => text == "1" || text == "true",
        Value::Number(number) => number.as_u64() == Some(1),
        _ => false,
    };
    let mut disks: Vec<Disk> = tree["blockdevices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|node| node["type"] == "disk")
        .filter_map(|node| {
            let name = node["name"].as_str()?.to_owned();
            let path = node["path"].as_str()?.to_owned();
            // Only names the helper accepts: this also skips zram and other virtual disks.
            let supported = ["sd", "vd", "nvme", "mmcblk"]
                .iter()
                .any(|prefix| name.starts_with(prefix));
            supported.then(|| Disk {
                name,
                path,
                model: node["model"]
                    .as_str()
                    .map(|model| model.trim().to_owned())
                    .filter(|model| !model.is_empty()),
                size: node["size"]
                    .as_u64()
                    .or_else(|| node["size"].as_str()?.parse().ok())
                    .unwrap_or(0),
                rotational: truthy(&node["rota"]),
                usb: node["tran"] == "usb",
            })
        })
        .collect();
    disks.sort_by(|a, b| natord::compare(&a.name, &b.name));
    Ok(disks)
}

async fn list_disks() -> anyhow::Result<Vec<Disk>> {
    let output = Command::new("lsblk")
        .args([
            "--json",
            "--bytes",
            "--nodeps",
            "--output",
            "NAME,PATH,MODEL,SIZE,TYPE,TRAN,ROTA",
        ])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(Duration::from_secs(8), output).await??;
    anyhow::ensure!(output.status.success(), "lsblk failed");
    Ok(parse_disks(&output.stdout)?)
}

#[derive(Debug)]
enum HelperError {
    NotInstalled,
    HelperMissing,
    PermissionDenied,
    Failed,
}

async fn run_helper(
    helper: &std::path::Path,
    device: &str,
    kind: &'static str,
) -> std::result::Result<Vec<u8>, HelperError> {
    if !helper.is_file() {
        return Err(HelperError::HelperMissing);
    }
    // Hublo normally runs as its own user and needs sudo; as root it does not.
    let mut command = if rustix::process::geteuid().is_root() {
        Command::new(helper)
    } else {
        let mut sudo = Command::new("sudo");
        sudo.arg("-n").arg(helper);
        sudo
    };
    command
        .args([device, kind])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(READ_TIMEOUT, command.output())
        .await
        .map_err(|_| HelperError::Failed)?
        .map_err(|error| {
            tracing::warn!(%error, "could not start the SMART helper");
            HelperError::Failed
        })?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let last = stderr.lines().last().unwrap_or_default();
    tracing::warn!(device, stderr = %last, "SMART helper failed");
    Err(if last.contains("smartmontools is not installed") {
        HelperError::NotInstalled
    } else if last.contains("a password is required") || last.contains("not allowed") {
        HelperError::PermissionDenied
    } else {
        HelperError::Failed
    })
}

enum Reading {
    Health(Box<Parsed>),
    Standby,
    Unsupported,
}

async fn build_report<F, Fut>(
    disks: Vec<Disk>,
    mut last_good: HashMap<String, DiskHealth>,
    reader: F,
) -> (Report, HashMap<String, DiskHealth>)
where
    F: Fn(String, &'static str) -> Fut,
    Fut: Future<Output = std::result::Result<Vec<u8>, HelperError>>,
{
    let reader = &reader;
    let outcomes: Vec<(Disk, std::result::Result<Reading, HelperError>)> = stream::iter(disks)
        .map(|disk| async move {
            let outcome = read_disk(&disk, reader).await;
            (disk, outcome)
        })
        .buffered(4)
        .collect()
        .await;

    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    let mut results = Vec::new();
    for (disk, outcome) in outcomes {
        let reading = match outcome {
            Ok(reading) => reading,
            // Nothing can be read at all: say why instead of listing broken disks.
            Err(HelperError::NotInstalled) => return (unavailable("not_installed"), last_good),
            Err(HelperError::HelperMissing) => return (unavailable("helper_missing"), last_good),
            Err(HelperError::PermissionDenied) => {
                return (unavailable("permission_denied"), last_good);
            }
            Err(HelperError::Failed) => {
                results.push(unreadable(&disk, "failed"));
                continue;
            }
        };
        match reading {
            Reading::Health(parsed) => {
                let health = parsed.into_health(&disk, now.clone());
                last_good.insert(disk.name.clone(), health.clone());
                results.push(health);
            }
            Reading::Standby => match last_good.get(&disk.name) {
                Some(previous) => {
                    let mut previous = previous.clone();
                    previous.stale = true;
                    results.push(previous);
                }
                None => results.push(unreadable(&disk, "standby")),
            },
            Reading::Unsupported => results.push(unreadable(&disk, "unsupported")),
        }
    }
    last_good.retain(|name, _| results.iter().any(|disk| &disk.id == name));
    let status = results
        .iter()
        .map(|disk| disk.status)
        .fold(
            Status::Unknown,
            |worst, status| if status > worst { status } else { worst },
        );
    (
        Report {
            available: true,
            reason: None,
            status,
            checked_at: Some(now),
            disks: results,
        },
        last_good,
    )
}

async fn read_disk<F, Fut>(disk: &Disk, reader: &F) -> std::result::Result<Reading, HelperError>
where
    F: Fn(String, &'static str) -> Fut,
    Fut: Future<Output = std::result::Result<Vec<u8>, HelperError>>,
{
    let output = reader(disk.path.clone(), "auto").await?;
    let reading = interpret(&output, disk);
    // USB enclosures often need SAT pass-through spelled out.
    if matches!(reading, Reading::Unsupported) && disk.usb {
        let output = reader(disk.path.clone(), "sat").await?;
        return Ok(interpret(&output, disk));
    }
    Ok(reading)
}

fn interpret(output: &[u8], disk: &Disk) -> Reading {
    let Ok(json) = serde_json::from_slice::<Value>(output) else {
        return Reading::Unsupported;
    };
    let asleep = json["smartctl"]["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|message| message["string"].as_str())
        .any(|text| text.contains("STANDBY") || text.contains("SLEEP"));
    if asleep {
        return Reading::Standby;
    }
    match evaluate(&json, disk.rotational) {
        Some(parsed) => Reading::Health(Box::new(parsed)),
        None => Reading::Unsupported,
    }
}

fn unreadable(disk: &Disk, error: &'static str) -> DiskHealth {
    DiskHealth {
        id: disk.name.clone(),
        dev_path: disk.path.clone(),
        model: disk.model.clone(),
        size: disk.size,
        kind: "unknown",
        status: Status::Unknown,
        findings: Vec::new(),
        temperature_c: None,
        power_on_hours: None,
        percentage_used: None,
        reallocated_sectors: None,
        pending_sectors: None,
        checked_at: None,
        stale: false,
        error: Some(error),
    }
}

struct Parsed {
    kind: &'static str,
    findings: Vec<Finding>,
    temperature_c: Option<i64>,
    power_on_hours: Option<u64>,
    percentage_used: Option<u64>,
    reallocated_sectors: Option<u64>,
    pending_sectors: Option<u64>,
}

impl Parsed {
    fn into_health(self, disk: &Disk, checked_at: String) -> DiskHealth {
        let status = self.findings.iter().map(|finding| finding.severity).fold(
            Status::Ok,
            |worst, severity| if severity > worst { severity } else { worst },
        );
        DiskHealth {
            id: disk.name.clone(),
            dev_path: disk.path.clone(),
            model: disk.model.clone(),
            size: disk.size,
            kind: self.kind,
            status,
            findings: self.findings,
            temperature_c: self.temperature_c,
            power_on_hours: self.power_on_hours,
            percentage_used: self.percentage_used,
            reallocated_sectors: self.reallocated_sectors,
            pending_sectors: self.pending_sectors,
            checked_at: Some(checked_at),
            stale: false,
            error: None,
        }
    }
}

/// Wear is reported as "remaining life" by SATA SSDs: 100 when new, falling.
const WEAR_ATTRIBUTES: [u64; 4] = [177, 231, 233, 202];

fn attribute(table: &[Value], id: u64) -> Option<&Value> {
    table.iter().find(|entry| entry["id"].as_u64() == Some(id))
}

/// Counters can carry flags in their upper bytes on some vendors' drives.
fn raw_count(entry: &Value) -> Option<u64> {
    entry["raw"]["value"]
        .as_u64()
        .map(|value| value & 0xFFFF_FFFF)
}

fn finding(code: &'static str, severity: Status, value: Option<i64>) -> Finding {
    Finding {
        code,
        severity,
        value,
    }
}

/// Thresholds for temperature (°C): NVMe controllers run much hotter than spinning disks.
fn temperature_limits(kind: &str) -> (i64, i64) {
    if kind == "nvme" { (70, 80) } else { (55, 65) }
}

fn evaluate(json: &Value, rotational: bool) -> Option<Parsed> {
    let nvme = json["nvme_smart_health_information_log"].as_object();
    let table = json["ata_smart_attributes"]["table"].as_array();
    let scsi_defects = json["scsi_grown_defect_list"].as_u64();
    if nvme.is_none()
        && table.is_none()
        && scsi_defects.is_none()
        && json["smart_status"]["passed"].is_null()
    {
        return None;
    }
    let kind = if json["device"]["protocol"] == "NVMe" || nvme.is_some() {
        "nvme"
    } else {
        match json["rotation_rate"].as_u64() {
            Some(0) => "ssd",
            Some(_) => "hdd",
            None if rotational => "hdd",
            None => "ssd",
        }
    };
    let mut findings = Vec::new();
    let mut reallocated = scsi_defects;
    let mut pending = None;
    let mut used = None;

    if json["smart_status"]["passed"] == false {
        findings.push(finding("smart_failed", Status::Critical, None));
    }

    if let Some(table) = table {
        if table
            .iter()
            .any(|entry| entry["when_failed"].as_str() == Some("now"))
        {
            findings.push(finding("attribute_failing", Status::Critical, None));
        }
        reallocated = attribute(table, 5).and_then(raw_count);
        pending = attribute(table, 197).and_then(raw_count);
        let uncorrectable = attribute(table, 198).and_then(raw_count).unwrap_or(0);
        let reported = attribute(table, 187).and_then(raw_count).unwrap_or(0);
        if pending.unwrap_or(0) > 0 {
            findings.push(finding(
                "pending_sectors",
                Status::Critical,
                pending.map(|v| v as i64),
            ));
        }
        if uncorrectable > 0 {
            findings.push(finding(
                "offline_uncorrectable",
                Status::Critical,
                Some(uncorrectable as i64),
            ));
        }
        if let Some(count) = reallocated.filter(|count| *count > 0) {
            let severity = if count >= 50 {
                Status::Critical
            } else {
                Status::Warning
            };
            findings.push(finding("reallocated_sectors", severity, Some(count as i64)));
        }
        if reported > 0 {
            findings.push(finding(
                "reported_uncorrectable",
                Status::Warning,
                Some(reported as i64),
            ));
        }
        if kind == "ssd" {
            used = WEAR_ATTRIBUTES.iter().find_map(|id| {
                let entry = attribute(table, *id)?;
                let name = entry["name"].as_str()?.to_ascii_lowercase();
                if !(name.contains("wear") || name.contains("life")) {
                    return None;
                }
                let remaining = entry["value"]
                    .as_u64()
                    .filter(|value| (1..=100).contains(value))?;
                Some(100 - remaining)
            });
        }
    }
    if let Some(count) = scsi_defects.filter(|count| *count > 0) {
        let severity = if count >= 50 {
            Status::Critical
        } else {
            Status::Warning
        };
        findings.push(finding("reallocated_sectors", severity, Some(count as i64)));
    }

    // The most recent self-test is the first entry of the log.
    if json["ata_smart_self_test_log"]["standard"]["table"][0]["status"]["passed"] == false {
        findings.push(finding("selftest_failed", Status::Warning, None));
    }

    if let Some(log) = nvme {
        let number = |key: &str| log.get(key).and_then(Value::as_i64);
        if number("critical_warning").unwrap_or(0) != 0 {
            findings.push(finding(
                "critical_warning",
                Status::Critical,
                number("critical_warning"),
            ));
        }
        if let (Some(spare), Some(threshold)) = (
            number("available_spare"),
            number("available_spare_threshold"),
        ) && spare < threshold
        {
            findings.push(finding("spare_low", Status::Critical, Some(spare)));
        }
        if number("media_errors").unwrap_or(0) > 0 {
            findings.push(finding(
                "media_errors",
                Status::Warning,
                number("media_errors"),
            ));
        }
        used = log.get("percentage_used").and_then(Value::as_u64);
    }

    if let Some(used) = used.filter(|used| *used >= 80) {
        let severity = if used >= 95 {
            Status::Critical
        } else {
            Status::Warning
        };
        findings.push(finding("wear_high", severity, Some(used as i64)));
    }

    let temperature = json["temperature"]["current"]
        .as_i64()
        .filter(|t| (-50..=150).contains(t));
    if let Some(temperature) = temperature {
        let (warn, critical) = temperature_limits(kind);
        if temperature >= critical {
            findings.push(finding(
                "temperature_high",
                Status::Critical,
                Some(temperature),
            ));
        } else if temperature >= warn {
            findings.push(finding(
                "temperature_high",
                Status::Warning,
                Some(temperature),
            ));
        }
    }

    Some(Parsed {
        kind,
        findings,
        temperature_c: temperature,
        power_on_hours: json["power_on_time"]["hours"].as_u64(),
        percentage_used: used,
        reallocated_sectors: reallocated,
        pending_sectors: pending,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn ata(attributes: Value) -> Value {
        json!({
            "device": {"protocol": "ATA"},
            "rotation_rate": 7200,
            "smart_status": {"passed": true},
            "temperature": {"current": 34},
            "power_on_time": {"hours": 12000},
            "ata_smart_attributes": {"table": attributes}
        })
    }

    fn attr(id: u64, name: &str, value: u64, raw: u64) -> Value {
        json!({"id": id, "name": name, "value": value, "thresh": 10, "when_failed": "", "raw": {"value": raw}})
    }

    fn codes(parsed: &Parsed) -> Vec<(&'static str, Status)> {
        parsed
            .findings
            .iter()
            .map(|f| (f.code, f.severity))
            .collect()
    }

    #[test]
    fn healthy_hdd_has_no_findings() {
        let json = ata(json!([
            attr(5, "Reallocated_Sector_Ct", 100, 0),
            attr(197, "Current_Pending_Sector", 100, 0),
        ]));
        let parsed = evaluate(&json, true).unwrap();
        assert_eq!(parsed.kind, "hdd");
        assert!(parsed.findings.is_empty());
        assert_eq!(parsed.temperature_c, Some(34));
        assert_eq!(parsed.power_on_hours, Some(12000));
    }

    #[test]
    fn sector_counters_raise_findings() {
        let json = ata(json!([
            attr(5, "Reallocated_Sector_Ct", 90, 8),
            attr(197, "Current_Pending_Sector", 100, 2),
            attr(198, "Offline_Uncorrectable", 100, 0),
        ]));
        let parsed = evaluate(&json, true).unwrap();
        assert_eq!(
            codes(&parsed),
            vec![
                ("pending_sectors", Status::Critical),
                ("reallocated_sectors", Status::Warning)
            ]
        );
        assert_eq!(parsed.reallocated_sectors, Some(8));
        let many = ata(json!([attr(5, "Reallocated_Sector_Ct", 50, 120)]));
        assert_eq!(
            codes(&evaluate(&many, true).unwrap()),
            vec![("reallocated_sectors", Status::Critical)]
        );
    }

    #[test]
    fn upper_raw_bytes_are_ignored() {
        let json = ata(json!([attr(
            5,
            "Reallocated_Sector_Ct",
            100,
            0x0001_0000_0000
        )]));
        assert!(evaluate(&json, true).unwrap().findings.is_empty());
    }

    #[test]
    fn failed_overall_status_and_failing_attribute_are_critical() {
        let mut json = ata(
            json!([{"id": 1, "name": "Raw_Read_Error_Rate", "value": 5, "thresh": 50, "when_failed": "now", "raw": {"value": 9}}]),
        );
        json["smart_status"]["passed"] = json!(false);
        let parsed = evaluate(&json, true).unwrap();
        assert_eq!(
            codes(&parsed),
            vec![
                ("smart_failed", Status::Critical),
                ("attribute_failing", Status::Critical)
            ]
        );
    }

    #[test]
    fn sata_ssd_wear_uses_remaining_life() {
        let mut json = ata(json!([attr(177, "Wear_Leveling_Count", 12, 800)]));
        json["rotation_rate"] = json!(0);
        let parsed = evaluate(&json, false).unwrap();
        assert_eq!(parsed.kind, "ssd");
        assert_eq!(parsed.percentage_used, Some(88));
        assert_eq!(codes(&parsed), vec![("wear_high", Status::Warning)]);
        json["ata_smart_attributes"]["table"] = json!([attr(177, "Wear_Leveling_Count", 3, 900)]);
        assert_eq!(
            codes(&evaluate(&json, false).unwrap()),
            vec![("wear_high", Status::Critical)]
        );
    }

    #[test]
    fn temperature_limits_depend_on_the_drive_kind() {
        let mut hdd = ata(json!([]));
        hdd["temperature"]["current"] = json!(58);
        assert_eq!(
            codes(&evaluate(&hdd, true).unwrap()),
            vec![("temperature_high", Status::Warning)]
        );
        hdd["temperature"]["current"] = json!(66);
        assert_eq!(
            codes(&evaluate(&hdd, true).unwrap()),
            vec![("temperature_high", Status::Critical)]
        );
        let nvme = json!({
            "device": {"protocol": "NVMe"},
            "smart_status": {"passed": true},
            "temperature": {"current": 62},
            "nvme_smart_health_information_log": {
                "critical_warning": 0, "available_spare": 100, "available_spare_threshold": 10,
                "percentage_used": 4, "media_errors": 0
            }
        });
        let parsed = evaluate(&nvme, false).unwrap();
        assert_eq!(parsed.kind, "nvme");
        assert!(parsed.findings.is_empty());
        assert_eq!(parsed.percentage_used, Some(4));
    }

    #[test]
    fn nvme_problems_are_reported() {
        let nvme = json!({
            "device": {"protocol": "NVMe"},
            "smart_status": {"passed": true},
            "nvme_smart_health_information_log": {
                "critical_warning": 4, "available_spare": 5, "available_spare_threshold": 10,
                "percentage_used": 97, "media_errors": 3
            }
        });
        let parsed = evaluate(&nvme, false).unwrap();
        assert_eq!(
            codes(&parsed),
            vec![
                ("critical_warning", Status::Critical),
                ("spare_low", Status::Critical),
                ("media_errors", Status::Warning),
                ("wear_high", Status::Critical),
            ]
        );
    }

    #[test]
    fn failed_selftest_warns() {
        let mut json = ata(json!([]));
        json["ata_smart_self_test_log"] =
            json!({"standard": {"table": [{"status": {"passed": false}}]}});
        assert_eq!(
            codes(&evaluate(&json, true).unwrap()),
            vec![("selftest_failed", Status::Warning)]
        );
    }

    #[test]
    fn output_without_smart_data_is_unsupported() {
        assert!(evaluate(&json!({"smartctl": {"exit_status": 4}}), true).is_none());
    }

    #[test]
    fn lsblk_output_is_filtered_to_supported_disks() {
        let output = json!({"blockdevices": [
            {"name": "loop0", "path": "/dev/loop0", "model": null, "size": 4096, "type": "loop", "tran": null, "rota": false},
            {"name": "zram0", "path": "/dev/zram0", "model": null, "size": 4096, "type": "disk", "tran": null, "rota": false},
            {"name": "sda", "path": "/dev/sda", "model": "WDC WD40 ", "size": 4000787030016u64, "type": "disk", "tran": "sata", "rota": "1"},
            {"name": "nvme0n1", "path": "/dev/nvme0n1", "model": "Samsung", "size": 500107862016u64, "type": "disk", "tran": "nvme", "rota": false},
            {"name": "sdb", "path": "/dev/sdb", "model": null, "size": 100, "type": "disk", "tran": "usb", "rota": true}
        ]});
        let disks = parse_disks(output.to_string().as_bytes()).unwrap();
        let names: Vec<_> = disks.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, ["nvme0n1", "sda", "sdb"]);
        assert_eq!(disks[1].model.as_deref(), Some("WDC WD40"));
        assert!(disks[1].rotational && !disks[0].rotational);
        assert!(disks[2].usb);
    }

    fn disk(name: &str) -> Disk {
        Disk {
            name: name.into(),
            path: format!("/dev/{name}"),
            model: None,
            size: 1,
            rotational: true,
            usb: false,
        }
    }

    #[tokio::test]
    async fn report_marks_the_worst_disk_and_keeps_sleeping_ones() {
        let good = ata(json!([])).to_string().into_bytes();
        let bad = ata(json!([attr(197, "Current_Pending_Sector", 100, 4)]))
            .to_string()
            .into_bytes();
        let asleep =
            json!({"smartctl": {"messages": [{"string": "Device is in STANDBY mode, exit(2)"}]}})
                .to_string()
                .into_bytes();
        let reader = |outputs: HashMap<&'static str, Vec<u8>>| {
            move |device: String, _kind: &'static str| {
                let output = outputs.get(device.as_str()).cloned().unwrap();
                async move { Ok::<_, HelperError>(output) }
            }
        };
        let first = HashMap::from([("/dev/sda", good.clone()), ("/dev/sdb", bad)]);
        let (report, last_good) = build_report(
            vec![disk("sda"), disk("sdb")],
            HashMap::new(),
            reader(first),
        )
        .await;
        assert!(report.available);
        assert!(report.status == Status::Critical);
        assert!(report.disks[0].status == Status::Ok);

        let second = HashMap::from([("/dev/sda", asleep.clone()), ("/dev/sdb", asleep)]);
        let (report, _) =
            build_report(vec![disk("sda"), disk("sdb")], last_good, reader(second)).await;
        assert!(report.disks.iter().all(|d| d.stale));
        assert!(report.status == Status::Critical);

        let third = HashMap::from([("/dev/sda", Vec::from(*b"{}"))]);
        let (report, _) = build_report(vec![disk("sda")], HashMap::new(), reader(third)).await;
        assert_eq!(report.disks[0].error, Some("unsupported"));
        assert!(report.status == Status::Unknown);
    }

    #[tokio::test]
    async fn missing_smartmontools_is_reported_once() {
        let reader =
            |_: String, _: &'static str| async { Err::<Vec<u8>, _>(HelperError::NotInstalled) };
        let (report, _) =
            build_report(vec![disk("sda"), disk("sdb")], HashMap::new(), reader).await;
        assert!(!report.available);
        assert_eq!(report.reason, Some("not_installed"));
        assert!(report.disks.is_empty());
    }
}
