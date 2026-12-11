//! Release lookup and the root-only installer behind `hublo --self-update`.
//!
//! The installer takes no input from the unprivileged service: the repository, the asset name
//! and the target path are fixed here, so triggering it can only install a newer official release.

use std::{
    fs::{File, OpenOptions},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

use anyhow::{Context, bail, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
pub const BINARY: &str = "/usr/local/bin/hublo";
pub const UNIT: &str = "hublo-update.service";
const LATEST: &str = "https://api.github.com/repos/mre31/Hublo/releases/latest";
const MAX_BINARY: u64 = 256 * 1024 * 1024;

#[derive(Clone, Deserialize)]
pub struct Release {
    pub tag_name: String,
    pub html_url: String,
    pub body: Option<String>,
    pub published_at: Option<String>,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

#[derive(Clone, Deserialize)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
    /// `sha256:<hex>`, computed by GitHub when the asset is uploaded.
    pub digest: Option<String>,
}

impl Release {
    pub fn version(&self) -> &str {
        self.tag_name.strip_prefix('v').unwrap_or(&self.tag_name)
    }

    pub fn is_newer(&self) -> bool {
        parse(self.version())
            .zip(parse(CURRENT))
            .is_some_and(|(latest, current)| latest > current)
    }

    pub fn asset(&self) -> Option<&Asset> {
        let name = format!("hublo-{}-linux", std::env::consts::ARCH);
        self.assets.iter().find(|asset| asset.name == name)
    }
}

fn parse(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.').map(|part| part.parse().ok());
    let version = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(version)
}

/// Certificates are always verified here, unlike the client used for app health checks.
pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .user_agent(concat!("hublo/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
        .build()
}

/// `None` when the repository has no published release yet.
pub async fn latest(client: &reqwest::Client) -> anyhow::Result<Option<Release>> {
    let response = client
        .get(LATEST)
        .header("accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let bytes = response.error_for_status()?.bytes().await?;
    Ok(Some(serde_json::from_slice(&bytes)?))
}

/// Downloads the release next to `target`, verifies it and atomically replaces `target`.
/// The old binary is kept as `<target>.previous`.
async fn install(client: &reqwest::Client, release: &Release, target: &Path) -> anyhow::Result<()> {
    let asset = release
        .asset()
        .context("the release has no binary for this architecture")?;
    let expected = asset
        .digest
        .as_deref()
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .context("the release asset has no SHA-256 digest")?;
    let directory = target.parent().context("target has no parent directory")?;
    let (file, path) = tempfile::Builder::new()
        .prefix(".hublo-update-")
        .tempfile_in(directory)?
        .into_parts();
    let mut file = tokio::fs::File::from_std(file);
    let mut response = client
        .get(&asset.browser_download_url)
        .send()
        .await?
        .error_for_status()?;
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = response.chunk().await? {
        size += chunk.len() as u64;
        ensure!(size <= MAX_BINARY, "the download is too large");
        hash.update(&chunk);
        file.write_all(&chunk).await?;
    }
    ensure!(
        hex::encode(hash.finalize()).eq_ignore_ascii_case(expected),
        "SHA-256 mismatch, the download was discarded"
    );
    file.flush().await?;
    file.sync_all().await?;
    // An executable cannot be run while it is still open for writing.
    drop(file.into_std().await);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;

    // Catches a wrong architecture or a missing system library before anything is replaced.
    let mut command = Command::new(&path);
    command.arg("--version").env_clear();
    if rustix::process::getuid().is_root() {
        command.uid(65534).gid(65534);
    }
    let output = command.output().context("the new binary does not run")?;
    ensure!(
        output.status.success()
            && String::from_utf8_lossy(&output.stdout).trim()
                == format!("hublo {}", release.version()),
        "the new binary does not report version {}",
        release.version()
    );

    std::fs::copy(target, previous(target))?;
    path.persist(target)?;
    Ok(())
}

fn previous(target: &Path) -> std::path::PathBuf {
    target.with_extension("previous")
}

/// Socket activation would start the service again on the next request, so the socket stops too.
fn units(action: &str) -> anyhow::Result<()> {
    let status = Command::new("systemctl")
        .args([action, "hublo.socket", "hublo.service"])
        .status()?;
    ensure!(
        status.success(),
        "could not {action} hublo.socket and hublo.service"
    );
    Ok(())
}

/// Root-only, outside the data directory the service account controls.
const BACKUP_DIR: &str = "/var/lib/hublo-update";
const DATABASE_FILES: [&str; 2] = ["hublo.db", "hublo.db-wal"];

/// The data directory as the service sees it: `hublo.service` runs in /var/lib/hublo, and a
/// relative `data_dir` is resolved from there.
fn service_data_dir(data_dir: &Path) -> PathBuf {
    Path::new("/var/lib/hublo").join(data_dir)
}

/// Opens a file in the data directory for reading as root without following links the service
/// account could have planted, and only if that account owns it.
fn open_owned(path: &Path, owner: u32) -> std::io::Result<Option<File>> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.uid() != owner || metadata.nlink() != 1 {
        return Err(std::io::Error::other(format!(
            "{} is not a plain file owned by the service",
            path.display()
        )));
    }
    Ok(Some(file))
}

/// Copies the database (and its write-ahead log, if the service left one) while the service is
/// stopped, so the copy is consistent and nothing written before the cutover is lost.
fn back_up_database(data_dir: &Path, backup_dir: &Path) -> anyhow::Result<()> {
    let owner = std::fs::symlink_metadata(data_dir)?.uid();
    match std::fs::remove_dir_all(backup_dir) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    std::fs::DirBuilder::new().mode(0o700).create(backup_dir)?;
    for name in DATABASE_FILES {
        if let Some(mut source) = open_owned(&data_dir.join(name), owner)? {
            let mut target = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(backup_dir.join(name))?;
            std::io::copy(&mut source, &mut target)?;
            target.sync_all()?;
        }
    }
    Ok(())
}

/// Puts the copy back while the service is stopped, so the previous version gets the database
/// it knew. New files are created exclusively under random names and handed to the service
/// account through their open handles before they are renamed into place.
fn restore_database(data_dir: &Path, backup_dir: &Path) -> anyhow::Result<()> {
    let owner = std::fs::symlink_metadata(data_dir)?;
    let mut staged = Vec::new();
    for name in DATABASE_FILES {
        let mut source = match File::open(backup_dir.join(name)) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let mut target = tempfile::Builder::new()
            .prefix(".hublo-restore")
            .tempfile_in(data_dir)?;
        std::io::copy(&mut source, target.as_file_mut())?;
        std::os::unix::fs::fchown(target.as_file(), Some(owner.uid()), Some(owner.gid()))?;
        target
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))?;
        target.as_file().sync_all()?;
        staged.push((name, target));
    }
    if staged.is_empty() {
        return Ok(());
    }
    // The log and index of the database being replaced must not be applied to the copy.
    for suffix in ["-wal", "-shm"] {
        match std::fs::remove_file(data_dir.join(format!("hublo.db{suffix}"))) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    for (name, target) in staged {
        target.persist(data_dir.join(name))?;
    }
    Ok(())
}

async fn healthy(listen: SocketAddr, version: &str) -> bool {
    let mut address = listen;
    if address.ip().is_unspecified() {
        address.set_ip(if address.is_ipv4() {
            Ipv4Addr::LOCALHOST.into()
        } else {
            Ipv6Addr::LOCALHOST.into()
        });
    }
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return false;
    };
    let url = format!("http://{address}/api/health");
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(60) {
        if let Ok(response) = client.get(&url).send().await
            && let Ok(bytes) = response.bytes().await
            && let Ok(health) = serde_json::from_slice::<serde_json::Value>(&bytes)
            && health["version"] == version
        {
            return true;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    false
}

/// Runs as root from `hublo-update.service`.
pub async fn self_update(listen: SocketAddr, data_dir: &Path) -> anyhow::Result<()> {
    ensure!(
        rustix::process::getuid().is_root(),
        "--self-update must run as root"
    );
    let client = client()?;
    let Some(release) = latest(&client).await?.filter(Release::is_newer) else {
        println!("Hublo {CURRENT} is up to date");
        return Ok(());
    };
    let version = release.version();
    println!("Updating Hublo {CURRENT} to {version}");
    let target = Path::new(BINARY);
    install(&client, &release, target).await?;
    let data_dir = service_data_dir(data_dir);
    let backup_dir = Path::new(BACKUP_DIR);
    // The new binary is already in place but not running yet. Take the copy at the cutover,
    // with the old version stopped, so a rollback loses nothing it wrote.
    units("stop")?;
    let backed_up = match back_up_database(&data_dir, backup_dir) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("Could not back up the database: {error:#}");
            false
        }
    };
    if units("start").is_ok() && healthy(listen, version).await {
        println!("Hublo {version} is running");
        let _ = std::fs::remove_dir_all(backup_dir);
        return Ok(());
    }
    std::fs::rename(previous(target), target)?;
    units("stop")?;
    if backed_up && let Err(error) = restore_database(&data_dir, backup_dir) {
        eprintln!("Could not restore the database: {error:#}");
    }
    units("start")?;
    bail!("Hublo {version} did not start; restored {CURRENT}")
}

#[cfg(test)]
mod tests {
    use axum::{Router, routing::get};

    use super::*;

    fn release(version: &str, url: &str, digest: Option<String>) -> Release {
        Release {
            tag_name: format!("v{version}"),
            html_url: String::new(),
            body: None,
            published_at: None,
            assets: vec![Asset {
                name: format!("hublo-{}-linux", std::env::consts::ARCH),
                browser_download_url: url.into(),
                digest,
            }],
        }
    }

    #[test]
    fn only_higher_versions_are_newer() {
        assert!(release("99.0.0", "", None).is_newer());
        assert!(!release(CURRENT, "", None).is_newer());
        assert!(!release("0.0.9", "", None).is_newer());
        assert!(!release("99.0.0-rc1", "", None).is_newer());
        assert!(!release("99", "", None).is_newer());
        assert!(parse("0.10.0") > parse("0.9.9"));
    }

    #[tokio::test]
    async fn replaces_the_binary_only_after_verification() {
        const SCRIPT: &str = "#!/bin/sh\necho 'hublo 99.0.0'\n";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/hublo", listener.local_addr().unwrap());
        let app = Router::new().route("/hublo", get(|| async { SCRIPT }));
        tokio::spawn(async move { axum::serve(listener, app).await });
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("hublo");
        std::fs::write(&target, "old").unwrap();
        let client = reqwest::Client::new();
        let good = format!("sha256:{}", hex::encode(Sha256::digest(SCRIPT)));

        for bad in [
            release("99.0.0", &url, None),
            release("99.0.0", &url, Some(format!("sha256:{}", "0".repeat(64)))),
            release("98.0.0", &url, Some(good.clone())),
        ] {
            assert!(install(&client, &bad, &target).await.is_err());
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "old");
            assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        }

        install(&client, &release("99.0.0", &url, Some(good)), &target)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), SCRIPT);
        assert_eq!(std::fs::read_to_string(previous(&target)).unwrap(), "old");
    }

    #[test]
    fn backs_up_and_restores_the_database_without_its_index() {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path().join("data");
        let backup = directory.path().join("backup");
        std::fs::create_dir(&data).unwrap();
        std::fs::write(data.join("hublo.db"), "old").unwrap();
        std::fs::write(data.join("hublo.db-wal"), "old log").unwrap();
        back_up_database(&data, &backup).unwrap();

        std::fs::write(data.join("hublo.db"), "new").unwrap();
        std::fs::remove_file(data.join("hublo.db-wal")).unwrap();
        std::fs::write(data.join("hublo.db-shm"), "new index").unwrap();
        restore_database(&data, &backup).unwrap();
        assert_eq!(
            std::fs::read_to_string(data.join("hublo.db")).unwrap(),
            "old"
        );
        assert_eq!(
            std::fs::read_to_string(data.join("hublo.db-wal")).unwrap(),
            "old log"
        );
        assert!(!data.join("hublo.db-shm").exists());
        assert_eq!(std::fs::read_dir(&data).unwrap().count(), 2);
    }

    #[test]
    fn refuses_to_back_up_through_a_link() {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path().join("data");
        std::fs::create_dir(&data).unwrap();
        std::fs::write(directory.path().join("secret"), "secret").unwrap();
        std::os::unix::fs::symlink(directory.path().join("secret"), data.join("hublo.db")).unwrap();
        assert!(back_up_database(&data, &directory.path().join("backup")).is_err());
    }

    #[test]
    fn relative_data_dirs_follow_the_service() {
        assert_eq!(
            service_data_dir(Path::new("data")),
            Path::new("/var/lib/hublo/data")
        );
        assert_eq!(
            service_data_dir(Path::new("/srv/hublo")),
            Path::new("/srv/hublo")
        );
    }
}
