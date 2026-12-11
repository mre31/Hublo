use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    path::{Path as FsPath, PathBuf},
    time::Duration,
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use uuid::Uuid;

use crate::{
    AppState, Nullable,
    error::{ApiJson, AppError, Result, blocking},
    nonempty, nullable,
    services::{
        media,
        mounts::{Mount, mount_table},
    },
};

#[derive(Deserialize)]
struct BlockTree {
    blockdevices: Vec<BlockNode>,
}

#[derive(Deserialize)]
struct BlockNode {
    name: String,
    path: String,
    label: Option<String>,
    model: Option<String>,
    fstype: Option<String>,
    size: u64,
    #[serde(default)]
    mountpoints: Option<Vec<Option<PathBuf>>>,
    rm: bool,
    hotplug: bool,
    #[serde(rename = "type")]
    kind: String,
    pkname: Option<String>,
    #[serde(default)]
    children: Vec<BlockNode>,
}

/// A drive that holds any of these is part of the running system.
const SYSTEM_PREFIXES: [&str; 8] = [
    "/boot", "/home", "/var", "/usr", "/opt", "/srv", "/etc", "/root",
];

impl BlockNode {
    fn mountpoints(&self) -> impl Iterator<Item = &PathBuf> {
        self.mountpoints.iter().flatten().flatten()
    }

    fn system(&self) -> bool {
        self.fstype.as_deref() == Some("swap")
            || self.mountpoints().any(|path| {
                path == FsPath::new("/")
                    || path == FsPath::new("[SWAP]")
                    || SYSTEM_PREFIXES
                        .iter()
                        .any(|prefix| path.starts_with(prefix))
            })
            || self.children.iter().any(Self::system)
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BlockDevice {
    id: String,
    dev_path: String,
    label: Option<String>,
    model: Option<String>,
    fs_type: Option<String>,
    size: u64,
    mountpoint: Option<PathBuf>,
    removable: bool,
    location_id: Option<String>,
    #[serde(skip)]
    disk_path: String,
    #[serde(skip)]
    array_member: bool,
}

#[derive(Clone, Deserialize, Serialize, sqlx::FromRow)]
struct Share {
    id: String,
    name: String,
    kind: String,
    host: String,
    share: String,
    username: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkShare {
    #[serde(flatten)]
    details: Share,
    mounted: bool,
    location_id: Option<String>,
}

#[derive(Deserialize)]
struct ShareData {
    name: String,
    kind: String,
    host: String,
    share: String,
    username: Option<String>,
    password: Option<String>,
}

#[derive(Deserialize)]
struct SharePatch {
    name: Option<String>,
    kind: Option<String>,
    host: Option<String>,
    share: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    username: Option<Nullable<String>>,
    #[serde(default, deserialize_with = "nullable")]
    password: Option<Nullable<String>>,
}

pub struct MountedLocation {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub root: PathBuf,
    pub ejectable: bool,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/storage/devices", get(devices))
        .route("/storage/devices/{id}/mount", post(mount_device))
        .route("/storage/devices/{id}/unmount", post(unmount_device))
        .route("/storage/devices/{id}/eject", post(eject))
        .route("/storage/shares", get(shares).post(create_share))
        .route(
            "/storage/shares/{id}",
            patch(update_share).delete(delete_share),
        )
        .route("/storage/shares/{id}/mount", post(mount_share))
        .route("/storage/shares/{id}/unmount", post(unmount_share))
}

/// Run a command, giving it a chance to clean up (SIGTERM, relayed by `sudo` to its child)
/// before it is killed when the time runs out.
async fn command(command: &mut Command, timeout: u64) -> Result<Vec<u8>> {
    let child = command
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null())
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AppError::unsupported("Required storage command is unavailable")
            } else {
                AppError::internal(error)
            }
        })?;
    let pid = child.id();
    let waiting = child.wait_with_output();
    tokio::pin!(waiting);
    let output = match tokio::time::timeout(Duration::from_secs(timeout), &mut waiting).await {
        Ok(output) => output.map_err(AppError::internal)?,
        Err(_) => {
            if let Some(pid) = pid.and_then(|pid| rustix::process::Pid::from_raw(pid as i32)) {
                let _ = rustix::process::kill_process(pid, rustix::process::Signal::TERM);
            }
            // Dropping the future afterwards kills whatever is left.
            let _ = tokio::time::timeout(Duration::from_secs(5), &mut waiting).await;
            return Err(AppError::conflict("Storage command timed out"));
        }
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let last = stderr.lines().last().unwrap_or_default();
        tracing::warn!(command = ?command.as_std().get_program(), stderr = %last, "storage command failed");
        // Messages from Hublo's own helper are meant for people. Anything else may carry
        // system details, so only the log keeps it.
        let message = last
            .strip_prefix("hublo-mount: ")
            .map(|message| message.chars().take(200).collect::<String>())
            .unwrap_or_else(|| "Storage command failed. See the Hublo log for details.".into());
        return Err(AppError::conflict(message));
    }
    Ok(output.stdout)
}

fn is_array_member(fstype: Option<&str>, children: &[BlockNode]) -> bool {
    matches!(
        fstype,
        Some("linux_raid_member" | "LVM2_member" | "zfs_member" | "crypto_LUKS")
    ) || children
        .iter()
        .any(|child| child.kind.starts_with("raid") || child.kind == "lvm" || child.kind == "crypt")
}

fn protected_disks(nodes: &[BlockNode], inherited: Option<&str>, protected: &mut HashSet<String>) {
    for node in nodes {
        let ancestor = if node.kind == "disk" {
            Some(node.name.as_str())
        } else {
            inherited
        };
        if node.system() {
            protected.insert(node.name.clone());
            if let Some(disk) = ancestor.or(node.pkname.as_deref()) {
                protected.insert(disk.to_owned());
            }
        }
        protected_disks(&node.children, ancestor, protected);
    }
}

#[derive(Clone, Default)]
struct Disk {
    name: String,
    path: String,
    model: Option<String>,
    removable: bool,
    protected: bool,
}

fn collect_devices(
    nodes: Vec<BlockNode>,
    parent: &Disk,
    protected: &HashSet<String>,
    data_dir: &FsPath,
    out: &mut HashMap<String, BlockDevice>,
) {
    for node in nodes {
        let system = protected.contains(&node.name)
            || node
                .pkname
                .as_ref()
                .is_some_and(|name| protected.contains(name));
        let disk = if node.kind == "disk" || parent.name.is_empty() {
            Disk {
                name: node.name.clone(),
                path: node.path.clone(),
                model: node.model.clone(),
                removable: node.rm || node.hotplug,
                protected: system,
            }
        } else {
            parent.clone()
        };
        let removable = (node.rm || node.hotplug || disk.removable) && !disk.protected && !system;
        let mountpoint = node.mountpoints().find(|path| path.is_absolute()).cloned();
        let exposed = removable
            && mountpoint
                .as_ref()
                .is_some_and(|path| !data_dir.starts_with(path) && !path.starts_with(data_dir));
        if node.fstype.is_some()
            && !matches!(node.kind.as_str(), "loop" | "rom")
            && (node.path.starts_with("/dev/")
                && node
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b)))
        {
            let array_member = is_array_member(node.fstype.as_deref(), &node.children);
            let id = node.name;
            let device = BlockDevice {
                location_id: exposed.then(|| format!("usb-{id}")),
                id: id.clone(),
                dev_path: node.path,
                label: node.label,
                model: node.model.or(disk.model.clone()),
                fs_type: node.fstype,
                size: node.size,
                mountpoint,
                removable,
                disk_path: disk.path.clone(),
                array_member,
            };
            out.entry(id)
                .and_modify(|previous| {
                    // lsblk can show one filesystem below multiple disks. Any system ancestor takes precedence.
                    if !device.removable {
                        previous.removable = false;
                        previous.location_id = None;
                    }
                })
                .or_insert(device);
        }
        collect_devices(node.children, &disk, protected, data_dir, out);
    }
}

/// Every file or thumbnail request on a USB or network location resolves the location
/// list. Without this, opening a photo folder spawned one `lsblk` per thumbnail.
static DEVICE_CACHE: std::sync::Mutex<Option<(std::time::Instant, Vec<BlockDevice>)>> =
    std::sync::Mutex::new(None);
const DEVICE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(3);

fn forget_devices() {
    if let Ok(mut cache) = DEVICE_CACHE.lock() {
        *cache = None;
    }
}

async fn cached_block_devices(state: &AppState) -> Result<Vec<BlockDevice>> {
    if let Ok(cache) = DEVICE_CACHE.lock()
        && let Some((at, devices)) = cache.as_ref()
        && at.elapsed() < DEVICE_CACHE_TTL
    {
        return Ok(devices.clone());
    }
    block_devices(state).await
}

async fn block_devices(state: &AppState) -> Result<Vec<BlockDevice>> {
    let output = command(
        Command::new("lsblk").args([
            "-J",
            "-b",
            "-o",
            "NAME,PATH,LABEL,MODEL,FSTYPE,SIZE,MOUNTPOINTS,RM,HOTPLUG,TYPE,PKNAME",
        ]),
        8,
    )
    .await?;
    let tree: BlockTree = serde_json::from_slice(&output)?;
    let mut protected = HashSet::new();
    protected_disks(&tree.blockdevices, None, &mut protected);
    let mut found = HashMap::new();
    collect_devices(
        tree.blockdevices,
        &Disk::default(),
        &protected,
        &state.0.config.data_dir,
        &mut found,
    );
    let mut devices: Vec<_> = found.into_values().collect();
    devices.sort_by(|a, b| a.id.cmp(&b.id));
    if let Ok(mut cache) = DEVICE_CACHE.lock() {
        *cache = Some((std::time::Instant::now(), devices.clone()));
    }
    Ok(devices)
}

async fn devices(State(state): State<AppState>) -> Result<Json<Vec<BlockDevice>>> {
    Ok(Json(block_devices(&state).await?))
}

fn find_device(devices: Vec<BlockDevice>, id: &str) -> Result<BlockDevice> {
    devices
        .into_iter()
        .find(|device| device.id == id)
        .ok_or_else(|| AppError::not_found("Storage device not found"))
}

fn allow_removable(device: &BlockDevice) -> Result<()> {
    if !device.removable {
        return Err(AppError::forbidden(
            "Only removable, non-system devices can be managed",
        ));
    }
    Ok(())
}

async fn udisks(action: &str, path: &str) -> Result<()> {
    let mut udisksctl = Command::new("udisksctl");
    udisksctl.args([action, "--no-user-interaction", "-b", path]);
    if action == "mount" {
        // Same restrictions as network shares: nothing on a stick runs or acts as a device node.
        udisksctl.args(["-o", "nosuid,nodev,noexec"]);
    }
    command(&mut udisksctl, 35).await?;
    Ok(())
}

async fn device_action(state: &AppState, id: &str, mount: bool) -> Result<Json<BlockDevice>> {
    let _guard = state.0.mount_changes.lock().await;
    let device = find_device(block_devices(state).await?, id)?;
    allow_removable(&device)?;
    if device.mountpoint.is_some() == mount {
        return Ok(Json(device));
    }
    udisks(if mount { "mount" } else { "unmount" }, &device.dev_path).await?;
    Ok(Json(find_device(block_devices(state).await?, id)?))
}

async fn mount_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<BlockDevice>> {
    device_action(&state, &id, true).await
}

async fn unmount_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<BlockDevice>> {
    device_action(&state, &id, false).await
}

async fn eject(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    let _guard = state.0.mount_changes.lock().await;
    forget_devices();
    let all = block_devices(&state).await?;
    let device = all
        .iter()
        .find(|device| device.id == id)
        .ok_or_else(|| AppError::not_found("Storage device not found"))?;
    allow_removable(device)?;
    let siblings: Vec<_> = all
        .iter()
        .filter(|other| other.disk_path == device.disk_path)
        .collect();
    // Check everything before touching anything, so a refusal never leaves a half-ejected drive.
    for sibling in &siblings {
        allow_removable(sibling)?;
        if sibling.array_member {
            return Err(AppError::forbidden(
                "This drive belongs to a RAID or LVM volume and cannot be ejected here",
            ));
        }
    }
    let ejected = async {
        for sibling in siblings {
            if sibling.mountpoint.is_some() {
                udisks("unmount", &sibling.dev_path).await?;
            }
        }
        udisks("power-off", &device.disk_path).await
    }
    .await;
    // The listing above refilled the cache with the drive still mounted, so Files would keep
    // showing it until the cache expired.
    forget_devices();
    ejected?;
    Ok(StatusCode::NO_CONTENT)
}

fn share_state(state: &AppState, share: Share, mounts: &[Mount]) -> NetworkShare {
    let path = state.0.config.mounts.network_root.join(&share.id);
    let filesystem = match share.kind.as_str() {
        "smb" => &["cifs", "smb3"][..],
        _ => &["nfs", "nfs4"][..],
    };
    let mounted = mounts
        .iter()
        .rev()
        .find(|mount| mount.path == path)
        .is_some_and(|mount| filesystem.contains(&mount.filesystem.as_str()));
    NetworkShare {
        location_id: mounted.then(|| format!("net-{}", share.id)),
        mounted,
        details: share,
    }
}

async fn share_rows(state: &AppState) -> Result<Vec<Share>> {
    Ok(
        sqlx::query_as(
            "SELECT id, name, kind, host, share, username FROM shares ORDER BY name, id",
        )
        .fetch_all(&state.0.db)
        .await?,
    )
}

async fn find_share(state: &AppState, id: &str) -> Result<Share> {
    sqlx::query_as("SELECT id, name, kind, host, share, username FROM shares WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.0.db)
        .await?
        .ok_or_else(|| AppError::not_found("Network share not found"))
}

async fn mounts() -> Result<Vec<Mount>> {
    blocking(|| Ok(mount_table()?)).await
}

async fn shares(State(state): State<AppState>) -> Result<Json<Vec<NetworkShare>>> {
    let mounts = mounts().await?;
    Ok(Json(
        share_rows(&state)
            .await?
            .into_iter()
            .map(|share| share_state(&state, share, &mounts))
            .collect(),
    ))
}

pub async fn mounted_locations(state: &AppState) -> Result<Vec<MountedLocation>> {
    let mut locations = Vec::new();
    if let Ok(devices) = cached_block_devices(state).await {
        locations.extend(devices.into_iter().filter_map(|device| {
            Some(MountedLocation {
                id: device.location_id?,
                name: device.label.unwrap_or(device.id),
                kind: "external",
                root: device.mountpoint?,
                ejectable: true,
            })
        }));
    }
    let mounts = mounts().await?;
    for share in share_rows(state).await? {
        let share = share_state(state, share, &mounts);
        if let Some(id) = share.location_id {
            locations.push(MountedLocation {
                id,
                name: share.details.name,
                kind: "network",
                root: state.0.config.mounts.network_root.join(share.details.id),
                ejectable: false,
            });
        }
    }
    Ok(locations)
}

fn valid_host(host: &str) -> bool {
    if host.parse::<IpAddr>().is_ok() {
        return true;
    }
    let host = host.strip_suffix('.').unwrap_or(host);
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.as_bytes()[0].is_ascii_alphanumeric()
                && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn validate(share: &Share, password: Option<&str>) -> Result<()> {
    nonempty(&share.name, "Name")?;
    if !valid_host(&share.host) {
        return Err(AppError::invalid("Invalid share hostname or IP"));
    }
    let path = &share.share;
    let safe = !path.is_empty()
        && path.len() <= 1024
        && !path.contains("..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/ ._-$".contains(&b));
    let kind_ok = match share.kind.as_str() {
        "smb" => !path.contains('/') && path != "." && !path.trim().is_empty(),
        "nfs" => path.starts_with('/') && !path.split('/').any(|component| component == "."),
        _ => false,
    };
    if !safe || !kind_ok {
        return Err(AppError::invalid(
            "Invalid SMB share name or NFS export path",
        ));
    }
    let unsafe_value = |value: &str| value.len() > 4096 || value.contains(['\r', '\n', '\0']);
    if share.username.as_deref().is_some_and(unsafe_value) || password.is_some_and(unsafe_value) {
        return Err(AppError::invalid("Invalid SMB credentials"));
    }
    Ok(())
}

fn credentials_path(state: &AppState, id: &str) -> PathBuf {
    state
        .0
        .config
        .data_dir
        .join("credentials")
        .join(format!("{id}.credentials"))
}

fn credentials(share: &Share, password: Option<&str>) -> Option<Vec<u8>> {
    if share.kind != "smb" {
        return None;
    }
    share.username.as_ref().map(|username| {
        format!("username={username}\npassword={}\n", password.unwrap_or("")).into_bytes()
    })
}

async fn write_credentials(path: PathBuf, value: Option<Vec<u8>>) -> Result<()> {
    blocking(move || match value {
        Some(bytes) => media::atomic_write(&path, &bytes),
        None => match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        },
    })
    .await
}

async fn helper(state: &AppState, share: &Share, mount: bool) -> Result<()> {
    let mut runner = Command::new("sudo");
    runner.arg("-n").arg(&state.0.config.mounts.mount_helper);
    if mount {
        runner.args(["mount", &share.kind, &share.id, &share.host, &share.share]);
        if share.kind == "smb" && share.username.is_some() {
            runner.arg(credentials_path(state, &share.id));
        }
    } else {
        runner.args(["umount", &share.id]);
    }
    command(&mut runner, 45).await?;
    Ok(())
}

async fn create_share(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<ShareData>,
) -> Result<Json<NetworkShare>> {
    let _guard = state.0.mount_changes.lock().await;
    let share = Share {
        id: Uuid::new_v4().to_string(),
        name: data.name,
        kind: data.kind,
        host: data.host,
        share: data.share,
        username: data.username.filter(|name| !name.is_empty()),
    };
    validate(&share, data.password.as_deref())?;
    let path = credentials_path(&state, &share.id);
    write_credentials(path.clone(), credentials(&share, data.password.as_deref())).await?;
    let result = async {
        helper(&state, &share, true).await?;
        let result = share_state(&state, share.clone(), &mounts().await?);
        if !result.mounted {
            return Err(AppError::conflict(
                "Network share was not mounted at the configured path",
            ));
        }
        sqlx::query(
            "INSERT INTO shares (id, name, kind, host, share, username) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&share.id)
        .bind(&share.name)
        .bind(&share.kind)
        .bind(&share.host)
        .bind(&share.share)
        .bind(&share.username)
        .execute(&state.0.db)
        .await?;
        Ok(Json(result))
    }
    .await;
    if result.is_err() {
        let _ = helper(&state, &share, false).await;
        let _ = write_credentials(path, None).await;
    }
    result
}

async fn update_share(
    State(state): State<AppState>,
    Path(id): Path<String>,
    ApiJson(patch): ApiJson<SharePatch>,
) -> Result<Json<NetworkShare>> {
    let _guard = state.0.mount_changes.lock().await;
    let previous = find_share(&state, &id).await?;
    let mut share = previous.clone();
    if let Some(value) = patch.name {
        share.name = value;
    }
    if let Some(value) = patch.kind {
        share.kind = value;
    }
    if let Some(value) = patch.host {
        share.host = value;
    }
    if let Some(value) = patch.share {
        share.share = value;
    }
    if let Some(value) = patch.username {
        share.username = value.into_option().filter(|name| !name.is_empty());
    }

    let path = credentials_path(&state, &id);
    let old_credentials = match tokio::fs::read(&path).await {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let old_password = old_credentials
        .as_deref()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|value| {
            value
                .lines()
                .find_map(|line| line.strip_prefix("password="))
        });
    let supplied_password = patch.password.map(Nullable::into_option);
    let destination_changed = previous.host != share.host || previous.share != share.share;
    if share.kind == "smb"
        && destination_changed
        && old_password.is_some_and(|value| !value.is_empty())
        && share.username.is_some()
        && supplied_password
            .as_ref()
            .and_then(|value| value.as_deref())
            .is_none_or(str::is_empty)
    {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "share_password_required",
            "Enter the SMB password again when changing the host or share name",
        ));
    }
    let password = match &supplied_password {
        Some(value) => value.as_deref(),
        None if !destination_changed => old_password,
        None => None,
    };
    validate(&share, password)?;
    let new_credentials = credentials(&share, password);
    let old_mount = share_state(&state, previous.clone(), &mounts().await?).mounted;
    let reconnect = old_mount
        && (share.kind != previous.kind
            || share.host != previous.host
            || share.share != previous.share
            || new_credentials != old_credentials);
    if reconnect {
        helper(&state, &previous, false).await?;
    }
    let result = async {
        if new_credentials != old_credentials {
            write_credentials(path.clone(), new_credentials.clone()).await?;
        }
        if reconnect {
            helper(&state, &share, true).await?;
        }
        let result = share_state(&state, share.clone(), &mounts().await?);
        if reconnect && !result.mounted {
            return Err(AppError::conflict(
                "Network share was not mounted at the configured path",
            ));
        }
        sqlx::query(
            "UPDATE shares SET name = ?, kind = ?, host = ?, share = ?, username = ? WHERE id = ?",
        )
        .bind(&share.name)
        .bind(&share.kind)
        .bind(&share.host)
        .bind(&share.share)
        .bind(&share.username)
        .bind(&id)
        .execute(&state.0.db)
        .await?;
        Ok(Json(result))
    }
    .await;
    if result.is_err() {
        if reconnect {
            let _ = helper(&state, &share, false).await;
        }
        if new_credentials != old_credentials {
            let _ = write_credentials(path, old_credentials).await;
        }
        if reconnect && let Err(error) = helper(&state, &previous, true).await {
            tracing::warn!(%id, ?error, "could not restore prior network mount");
        }
    }
    result
}

async fn share_action(state: &AppState, id: &str, mount: bool) -> Result<Json<NetworkShare>> {
    let _guard = state.0.mount_changes.lock().await;
    let share = find_share(state, id).await?;
    let status = share_state(state, share.clone(), &mounts().await?);
    if status.mounted == mount {
        return Ok(Json(status));
    }
    helper(state, &share, mount).await?;
    let status = share_state(state, share, &mounts().await?);
    if status.mounted != mount {
        return Err(AppError::conflict(
            "Network mount did not reach the requested state",
        ));
    }
    Ok(Json(status))
}

async fn mount_share(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<NetworkShare>> {
    share_action(&state, &id, true).await
}

async fn unmount_share(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<NetworkShare>> {
    share_action(&state, &id, false).await
}

async fn delete_share(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    let _guard = state.0.mount_changes.lock().await;
    let share = find_share(&state, &id).await?;
    if share_state(&state, share.clone(), &mounts().await?).mounted {
        helper(&state, &share, false).await?;
    }
    // Remove the password file first: if that fails nothing has changed, and no orphaned
    // credentials can remain once the record is gone.
    write_credentials(credentials_path(&state, &id), None).await?;
    sqlx::query("DELETE FROM shares WHERE id = ?")
        .bind(&id)
        .execute(&state.0.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
