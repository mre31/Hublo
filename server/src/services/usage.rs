use std::{
    collections::HashSet,
    path::Path,
    time::{Duration, Instant},
};

use serde::Serialize;
use sysinfo::{Components, CpuRefreshKind, Disks, Networks, RefreshKind, System};
use tokio::{process::Command, sync::watch};

use crate::{now, services::mounts::mount_table};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    ts: String,
    cpu: Cpu,
    memory: Capacity,
    storage: Capacity,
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

#[derive(Clone, Default, Serialize)]
struct Capacity {
    used: u64,
    total: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Network {
    rx_bytes_per_sec: u64,
    tx_bytes_per_sec: u64,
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
        let mut network = Network {
            rx_bytes_per_sec: 0,
            tx_bytes_per_sec: 0,
        };
        if elapsed > 0.0 {
            for (_, interface) in self.networks.iter().filter(|(name, _)| *name != "lo") {
                network.rx_bytes_per_sec = network
                    .rx_bytes_per_sec
                    .saturating_add((interface.received() as f64 / elapsed) as u64);
                network.tx_bytes_per_sec = network
                    .tx_bytes_per_sec
                    .saturating_add((interface.transmitted() as f64 / elapsed) as u64);
            }
        }
        Usage {
            ts: now(),
            cpu: Cpu {
                percent: self.system.global_cpu_usage(),
                threads: self.system.cpus().len(),
                temperature_c,
            },
            memory: Capacity {
                used: self.system.used_memory(),
                total: self.system.total_memory(),
            },
            storage: self.storage(),
            network,
            gpu: None,
        }
    }

    fn storage(&self) -> Capacity {
        let mounts = mount_table().unwrap_or_default();
        let mut seen = HashSet::new();
        let mut capacity = Capacity::default();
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
                capacity.total = capacity.total.saturating_add(total);
                capacity.used = capacity
                    .used
                    .saturating_add(total.saturating_sub(disk.available_space()));
            }
        }
        capacity
    }
}

pub fn start(sender: watch::Sender<Usage>, mut sampler: Sampler) {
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
            sender.send_replace(usage);
        }
    });
}

async fn nvidia_gpu() -> Option<Gpu> {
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

fn sys_number(path: &Path) -> Option<u64> {
    std::fs::read_to_string(path).ok()?.trim().parse().ok()
}
