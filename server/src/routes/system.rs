use std::{collections::BTreeSet, time::Duration};

use axum::{
    Extension, Json, Router,
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::StatusCode,
    response::Response,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use sysinfo::{Networks, System};
use tokio::{process::Command, sync::watch};

use crate::{
    AppState,
    auth::Session,
    error::{ApiJson, ApiQuery, AppError, Result, blocking},
    nonempty,
    services::{
        net::{is_link_local, is_virtual_interface},
        usage::{Usage, history},
    },
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemInfo {
    device_name: String,
    hostname: String,
    os: String,
    kernel: String,
    hublo_version: &'static str,
    cpu_model: String,
    cpu_threads: usize,
    memory_total: u64,
    local_ips: Vec<String>,
    uptime_secs: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceName {
    device_name: String,
}

#[derive(Deserialize)]
struct LogQuery {
    lines: Option<usize>,
}

#[derive(Deserialize)]
struct HistoryQuery {
    #[serde(default)]
    range: history::Range,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/info", get(info))
        .route("/system/device", patch(device))
        .route("/system/usage", get(usage))
        .route("/system/usage/history", get(usage_history))
        .route("/system/usage/stream", get(stream))
        .route("/system/restart", post(restart))
        .route("/system/shutdown", post(shutdown))
        .route("/system/logs", get(logs))
}

async fn info(State(state): State<AppState>) -> Result<Json<SystemInfo>> {
    let device_name: String = sqlx::query_scalar("SELECT device_name FROM account WHERE id = 1")
        .fetch_one(&state.0.db)
        .await?;
    blocking(move || {
        let system = System::new_with_specifics(
            sysinfo::RefreshKind::nothing()
                .with_cpu(sysinfo::CpuRefreshKind::nothing())
                .with_memory(sysinfo::MemoryRefreshKind::everything()),
        )
        .map_err(AppError::internal)?;
        let networks = Networks::new_with_refreshed_list().map_err(AppError::internal)?;
        let ips: BTreeSet<_> = networks
            .iter()
            .filter(|(name, _)| !is_virtual_interface(&name.to_string_lossy()))
            .flat_map(|(_, network)| network.ip_networks().iter())
            .map(|entry| entry.addr)
            .filter(|ip| !ip.is_loopback() && !ip.is_unspecified())
            .filter(|ip| !is_link_local(ip))
            .collect();
        let mut ips: Vec<_> = ips.into_iter().collect();
        ips.sort_by_key(ip_rank);
        Ok(Json(SystemInfo {
            device_name,
            hostname: System::host_name().unwrap_or_default(),
            os: System::long_os_version()
                .or_else(|_| System::name())
                .unwrap_or_default(),
            kernel: System::kernel_version().unwrap_or_default(),
            hublo_version: env!("CARGO_PKG_VERSION"),
            cpu_model: system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().to_owned())
                .unwrap_or_default(),
            cpu_threads: system.cpus().len(),
            memory_total: system.total_memory(),
            local_ips: ips.iter().map(|ip| ip.to_string()).collect(),
            uptime_secs: System::uptime().unwrap_or_default(),
        }))
    })
    .await
}

async fn device(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<DeviceName>,
) -> Result<Json<SystemInfo>> {
    nonempty(&data.device_name, "Device name")?;
    sqlx::query("UPDATE account SET device_name = ? WHERE id = 1")
        .bind(data.device_name)
        .execute(&state.0.db)
        .await?;
    info(State(state)).await
}

async fn usage(State(state): State<AppState>) -> Json<Usage> {
    Json(state.0.usage.borrow().clone())
}

async fn usage_history(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<HistoryQuery>,
) -> Json<history::History> {
    Json(history::read(state.0.usage_history.as_ref(), query.range).await)
}

async fn stream(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    ws: WebSocketUpgrade,
) -> Response {
    let receiver = state.0.usage.subscribe();
    session.upgrade(state, ws, |socket| stream_usage(socket, receiver))
}

async fn stream_usage(mut socket: WebSocket, mut receiver: watch::Receiver<Usage>) {
    loop {
        let encoded = serde_json::to_string(&*receiver.borrow_and_update());
        let Ok(encoded) = encoded else {
            return;
        };
        let delivery = tokio::time::timeout(
            Duration::from_secs(5),
            socket.send(Message::Text(encoded.into())),
        );
        if !matches!(delivery.await, Ok(Ok(()))) {
            return;
        }
        loop {
            tokio::select! {
                change = receiver.changed() => {
                    if change.is_err() { return; }
                    break;
                }
                msg = socket.recv() => {
                    if matches!(msg, None | Some(Err(_)) | Some(Ok(Message::Close(_)))) { return; }
                }
            }
        }
    }
}

async fn power(state: &AppState, operation: &str) -> Result<StatusCode> {
    if state.0.config.dev {
        tracing::info!(
            operation,
            "ignoring system power request in development mode"
        );
        return Ok(StatusCode::ACCEPTED);
    }
    let output = Command::new("systemctl")
        .args(["--no-block", operation])
        .output()
        .await?;
    if !output.status.success() {
        return Err(AppError::internal(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(StatusCode::ACCEPTED)
}

async fn restart(State(state): State<AppState>) -> Result<StatusCode> {
    power(&state, "reboot").await
}

async fn shutdown(State(state): State<AppState>) -> Result<StatusCode> {
    power(&state, "poweroff").await
}

async fn logs(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<LogQuery>,
) -> Result<Json<serde_json::Value>> {
    let count = query.lines.unwrap_or(200).min(1000);
    let lines: Vec<String> = if state.0.config.dev {
        let ring = state.0.logs.lock().expect("log ring lock");
        ring.iter()
            .skip(ring.len().saturating_sub(count))
            .cloned()
            .collect()
    } else {
        let output = Command::new("journalctl")
            .args([
                "-u",
                "hublo",
                "-n",
                &count.to_string(),
                "--no-pager",
                "-o",
                "short-iso",
            ])
            .output()
            .await?;
        if !output.status.success() {
            return Err(AppError::internal(String::from_utf8_lossy(&output.stderr)));
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::to_owned)
            .collect()
    };
    Ok(Json(serde_json::json!({"lines": lines})))
}

/// LAN (RFC 1918) IPv4 first, then other IPv4 (e.g. Tailscale 100.64/10), then IPv6.
fn ip_rank(ip: &std::net::IpAddr) -> u8 {
    match ip {
        std::net::IpAddr::V4(v4) if v4.is_private() => 0,
        std::net::IpAddr::V4(v4) if v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64 => 2,
        std::net::IpAddr::V4(_) => 1,
        std::net::IpAddr::V6(_) => 3,
    }
}
