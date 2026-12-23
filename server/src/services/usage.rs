use std::{
    collections::HashSet,
    path::Path,
    time::{Duration, Instant},
};

pub mod history;

use chrono::{DateTime, Utc};
use serde::Serialize;
use sysinfo::{Components, CpuRefreshKind, Disks, Networks, RefreshKind, System};
use tokio::{process::Command, sync::watch};

use crate::services::{
    mounts::mount_table,
    net::{is_link_local, is_virtual_interface},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    ts: DateTime<Utc>,
    cpu: Cpu,
    memory: Memory,
    storage: Storage,
    network: Network,
    gpu: Option<Gpu>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cpu {
    percent: f32,
    threads: usize,
    temperature_c: Option<f32>,
}

#[derive(Clone, Serialize)]
struct Memory {
    used: u64,
    total: u64,
    #[serde(flatten)]
    swap: SwapUsage,
}

/// Active swap, split by where the pages end up. `None` means no such device is active.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
struct SwapUsage {
    /// Swap files and partitions on a disk.
    swap: Option<Capacity>,
    /// Compressed swap that itself lives in RAM.
    zram: Option<Zram>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
struct Capacity {
    used: u64,
    total: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Zram {
    /// Uncompressed size of the pages stored.
    used: u64,
    total: u64,
    /// RAM taken by the compressed pages.
    ram_used: Option<u64>,
}

#[derive(Clone, Default, Serialize)]
struct Storage {
    used: u64,
    total: u64,
    disks: Vec<DiskUsage>,
}

#[derive(Clone, Serialize)]
struct DiskUsage {
    mountpoint: String,
    device: String,
    filesystem: String,
    used: u64,
    total: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Network {
    rx_bytes_per_sec: u64,
    tx_bytes_per_sec: u64,
    interfaces: Vec<Interface>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Interface {
    name: String,
    rx_bytes_per_sec: u64,
    tx_bytes_per_sec: u64,
    rx_total_bytes: u64,
    tx_total_bytes: u64,
    addresses: Vec<String>,
    mac: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Gpu {
    name: String,
    percent: f32,
    memory_used: Option<u64>,
    memory_total: Option<u64>,
}

pub struct Sampler {
    system: System,
    disks: Disks,
    networks: Networks,
    components: Components,
    sampled_at: Instant,
}

impl Sampler {
    pub fn new() -> anyhow::Result<(Self, Usage)> {
        let sampler = Self {
            system: System::new_with_specifics(
                RefreshKind::nothing()
                    .with_cpu(CpuRefreshKind::nothing().with_usage())
                    .with_memory(sysinfo::MemoryRefreshKind::everything()),
            )?,
            disks: Disks::new_with_refreshed_list()?,
            networks: Networks::new_with_refreshed_list()?,
            components: Components::new_with_refreshed_list()?,
            sampled_at: Instant::now(),
        };
        let initial = sampler.snapshot(0.0);
        Ok((sampler, initial))
    }

    fn sample(&mut self) -> Usage {
        self.system.refresh_cpu_usage();
        self.system.refresh_memory();
        self.disks.refresh(true);
        self.networks.refresh(true);
        self.components.refresh(true);
        let now = Instant::now();
        let elapsed = now.duration_since(self.sampled_at).as_secs_f64();
        self.sampled_at = now;
        self.snapshot(elapsed)
    }

    fn snapshot(&self, elapsed: f64) -> Usage {
        let temperature_c = self
            .components
            .iter()
            .filter_map(|sensor| {
                let temp = sensor.temperature().filter(|temp| temp.is_finite())?;
                let label = sensor.label().to_ascii_lowercase();
                let cpu = ["cpu", "core", "package", "k10temp", "tctl", "tccd"]
                    .iter()
                    .any(|name| label.contains(name));
                Some((cpu, temp))
            })
            .max_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)))
            .map(|(_, temp)| temp);
        let network = self.network(elapsed);
        Usage {
            ts: Utc::now(),
            cpu: Cpu {
                percent: self.system.global_cpu_usage(),
                threads: self.system.cpus().len(),
                temperature_c,
            },
            memory: Memory {
                used: self.system.used_memory(),
                total: self.system.total_memory(),
                swap: swap_usage(),
            },
            storage: self.storage(),
            network,
            gpu: None,
        }
    }

    /// Physical and tunnel interfaces only: bridges and veth pairs would count container traffic twice.
    fn network(&self, elapsed: f64) -> Network {
        let rate = |bytes: u64| {
            if elapsed > 0.0 {
                (bytes as f64 / elapsed) as u64
            } else {
                0
            }
        };
        let mut interfaces: Vec<Interface> = self
            .networks
            .iter()
            .filter_map(|(name, data)| {
                let name = name.to_string_lossy().into_owned();
                if name == "lo" || is_virtual_interface(&name) {
                    return None;
                }
                let mut addresses: Vec<_> = data
                    .ip_networks()
                    .iter()
                    .map(|entry| entry.addr)
                    .filter(|ip| !is_link_local(ip))
                    .collect();
                addresses.sort();
                let mac = data.mac_address();
                Some(Interface {
                    name,
                    rx_bytes_per_sec: rate(data.received()),
                    tx_bytes_per_sec: rate(data.transmitted()),
                    rx_total_bytes: data.total_received(),
                    tx_total_bytes: data.total_transmitted(),
                    addresses: addresses.iter().map(ToString::to_string).collect(),
                    mac: (!mac.is_unspecified()).then(|| mac.to_string()),
                })
            })
            .collect();
        // Interfaces with an address first, so unplugged ports sink to the bottom.
        interfaces.sort_by(|a, b| {
            a.addresses
                .is_empty()
                .cmp(&b.addresses.is_empty())
                .then_with(|| a.name.cmp(&b.name))
        });
        Network {
            rx_bytes_per_sec: interfaces.iter().map(|i| i.rx_bytes_per_sec).sum(),
            tx_bytes_per_sec: interfaces.iter().map(|i| i.tx_bytes_per_sec).sum(),
            interfaces,
        }
    }

    fn storage(&self) -> Storage {
        let mounts = mount_table().unwrap_or_default();
        let mut seen = HashSet::new();
        let mut storage = Storage::default();
        for disk in self.disks.iter() {
            let Some(mount) = mounts
                .iter()
                .rev()
                .find(|mount| mount.path == disk.mount_point())
            else {
                continue;
            };
            let fs = mount.filesystem.as_str();
            if !(matches!(
                fs,
                "ext2"
                    | "ext3"
                    | "ext4"
                    | "xfs"
                    | "btrfs"
                    | "zfs"
                    | "vfat"
                    | "exfat"
                    | "msdos"
                    | "f2fs"
                    | "bcachefs"
                    | "jfs"
                    | "reiserfs"
                    | "hfs"
                    | "hfsplus"
                    | "udf"
                    | "iso9660"
                    | "nilfs2"
                    | "fuseblk"
                    | "apfs"
            ) || fs.starts_with("ntfs"))
            {
                continue;
            }
            let identity = match fs {
                "btrfs" => mount.source.as_str(),
                "zfs" => mount.source.split('/').next().unwrap_or(&mount.source),
                _ => mount.device.as_str(),
            };
            if seen.insert(identity) {
                let total = disk.total_space();
                let used = total.saturating_sub(disk.available_space());
                storage.total = storage.total.saturating_add(total);
                storage.used = storage.used.saturating_add(used);
                storage.disks.push(DiskUsage {
                    mountpoint: mount.path.to_string_lossy().into_owned(),
                    device: mount.source.clone(),
                    filesystem: mount.filesystem.clone(),
                    used,
                    total,
                });
            }
        }
        storage
            .disks
            .sort_by(|a, b| a.mountpoint.cmp(&b.mountpoint));
        storage
    }
}

pub fn start(sender: watch::Sender<Usage>, mut sampler: Sampler, history: Option<history::Store>) {
    let mut recorder = history.map(history::Recorder::start);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval_at(
            tokio::time::Instant::now() + Duration::from_secs(2),
            Duration::from_secs(2),
        );
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let sample = tokio::task::spawn_blocking(move || {
                let usage = sampler.sample();
                (sampler, usage, amd_gpu())
            });
            let (result, nvidia) = tokio::join!(sample, nvidia_gpu());
            let Ok((next, mut usage, amd)) = result else {
                tracing::error!("system usage sampler stopped");
                return;
            };
            sampler = next;
            usage.gpu = nvidia.or(amd);
            if let Some(recorder) = &mut recorder {
                recorder.record(&usage);
            }
            sender.send_replace(usage);
        }
    });
}

/// Looked up once: spawning a missing binary every two seconds is pure waste.
fn has_nvidia_smi() -> bool {
    static FOUND: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FOUND.get_or_init(|| {
        std::env::var_os("PATH")
            .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .chain(["/usr/bin".into(), "/usr/local/bin".into()])
            .any(|dir| dir.join("nvidia-smi").is_file())
    })
}

async fn nvidia_gpu() -> Option<Gpu> {
    if !has_nvidia_smi() {
        return None;
    }
    let output = tokio::time::timeout(
        Duration::from_millis(900),
        Command::new("nvidia-smi")
            .args([
                "--query-gpu=name,utilization.gpu,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout.lines().find_map(|line| {
        let mut fields = line.split(',').map(str::trim);
        let name = fields.next()?.to_owned();
        let percent = fields
            .next()?
            .parse::<f32>()
            .ok()
            .filter(|value| value.is_finite())?;
        let memory = |value: Option<&str>| value?.parse::<u64>().ok()?.checked_mul(1024 * 1024);
        Some(Gpu {
            name,
            percent,
            memory_used: memory(fields.next()),
            memory_total: memory(fields.next()),
        })
    })
}

fn amd_gpu() -> Option<Gpu> {
    let entries = std::fs::read_dir("/sys/class/drm").ok()?;
    entries.flatten().find_map(|entry| {
        let name = entry.file_name();
        let index = name.to_str()?.strip_prefix("card")?.parse::<u32>().ok()?;
        let device = entry.path().join("device");
        let percent = sys_number(&device.join("gpu_busy_percent"))? as f32;
        let name = std::fs::read_to_string(device.join("product_name"))
            .ok()
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| format!("AMD GPU (card{index})"));
        Some(Gpu {
            name,
            percent: percent.clamp(0.0, 100.0),
            memory_used: sys_number(&device.join("mem_info_vram_used")),
            memory_total: sys_number(&device.join("mem_info_vram_total")),
        })
    })
}

fn swap_usage() -> SwapUsage {
    // Missing on kernels built without swap support.
    let table = std::fs::read_to_string("/proc/swaps").unwrap_or_default();
    parse_swaps(&table, |device| {
        std::fs::read_to_string(format!("/sys/block/{device}/mm_stat")).ok()
    })
}

/// Reads `/proc/swaps`, whose sizes are in KiB. `mm_stat` returns that file for a zram device.
fn parse_swaps(table: &str, mm_stat: impl Fn(&str) -> Option<String>) -> SwapUsage {
    let mut usage = SwapUsage::default();
    for line in table.lines().skip(1) {
        // Whitespace inside a path is escaped, so the columns are safe to split.
        let mut fields = line.split_whitespace();
        let Some(path) = fields.next() else { continue };
        let mut bytes = fields
            .skip(1)
            .map_while(|field| field.parse::<u64>().ok()?.checked_mul(1024));
        let (Some(total), Some(used)) = (bytes.next(), bytes.next()) else {
            continue;
        };
        let zram = path
            .strip_prefix("/dev/")
            .filter(|device| device.starts_with("zram"));
        if let Some(device) = zram {
            // Third column: memory allocated for the compressed data, allocator overhead included.
            let ram_used = mm_stat(device)
                .and_then(|stat| stat.split_whitespace().nth(2)?.parse::<u64>().ok());
            let first = usage.zram.is_none();
            let sum = usage.zram.get_or_insert_default();
            sum.used += used;
            sum.total += total;
            // One unreadable device would make the sum too low, so report nothing instead.
            sum.ram_used = if first {
                ram_used
            } else {
                sum.ram_used.zip(ram_used).map(|(a, b)| a + b)
            };
        } else {
            let sum = usage.swap.get_or_insert_default();
            sum.used += used;
            sum.total += total;
        }
    }
    usage
}

fn sys_number(path: &Path) -> Option<u64> {
    std::fs::read_to_string(path).ok()?.trim().parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n";

    #[test]
    fn swaps_are_split_into_disk_and_zram() {
        let table = format!(
            "{HEADER}/swap/swap\\040file                      file\t\t100\t\t0\t\t10\n\
             /dev/sda2                               partition\t50\t\t5\t\t-2\n\
             /dev/zram0                              partition\t200\t\t40\t\t200\n\
             /dev/zram1                              partition\t200\t\t20\t\t200\n"
        );
        let stat = |device: &str| {
            let ram = if device == "zram0" { 8000 } else { 4000 };
            Some(format!("40960 7000 {ram} 0 9000 1 2 3 4\n"))
        };
        assert_eq!(
            parse_swaps(&table, stat),
            SwapUsage {
                swap: Some(Capacity {
                    used: 5 * 1024,
                    total: 150 * 1024,
                }),
                zram: Some(Zram {
                    used: 60 * 1024,
                    total: 400 * 1024,
                    ram_used: Some(12000),
                }),
            }
        );
        let partial = parse_swaps(&table, |device| {
            (device == "zram1").then(|| stat(device)).flatten()
        });
        assert_eq!(partial.zram.unwrap().ram_used, None);
    }

    #[test]
    fn no_active_swap_reports_nothing() {
        assert_eq!(parse_swaps(HEADER, |_| None), SwapUsage::default());
        assert_eq!(parse_swaps("", |_| None), SwapUsage::default());
    }
}
