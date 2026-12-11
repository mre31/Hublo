//! Release lookup and the root-only installer behind `hublo --self-update`.
//!
//! The installer takes no input from the unprivileged service: the repository, the asset name
//! and the target path are fixed here, so triggering it can only install a newer official release.

use std::{
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    os::unix::{
        fs::{MetadataExt, PermissionsExt},
        process::CommandExt,
    },
    path::Path,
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

fn restart() -> anyhow::Result<()> {
    systemctl("restart")
}

fn systemctl(action: &str) -> anyhow::Result<()> {
    let status = Command::new("systemctl")
        .args([action, "hublo.service"])
        .status()?;
    ensure!(status.success(), "could not {action} hublo.service");
    Ok(())
}

/// Puts back the copy the service took before the update, so the previous version gets the
/// database it knew. Writes made by the failed version in the meantime are dropped with it.
/// Only a copy taken within the last hour counts: an older one belongs to an earlier update.
fn restore_database(data_dir: &Path, backup: &Path) -> anyhow::Result<()> {
    let Ok(metadata) = std::fs::symlink_metadata(backup) else {
        return Ok(());
    };
    ensure!(
        metadata.is_file(),
        "{} is not a regular file",
        backup.display()
    );
    let age = metadata.modified()?.elapsed().unwrap_or_default();
    if age > Duration::from_secs(60 * 60) {
        return Ok(());
    }
    let database = data_dir.join("hublo.db");
    let current = std::fs::metadata(&database)?;
    let staged = data_dir.join("hublo.db.restoring");
    std::fs::copy(backup, &staged)?;
    std::os::unix::fs::chown(&staged, Some(current.uid()), Some(current.gid()))?;
    std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o600))?;
    // The write-ahead log belongs to the database being replaced and must not be applied to
    // the restored copy.
    for suffix in ["-wal", "-shm"] {
        match std::fs::remove_file(data_dir.join(format!("hublo.db{suffix}"))) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    std::fs::rename(&staged, &database)?;
    std::fs::remove_file(backup)?;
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
    let backup = data_dir.join(crate::db::PRE_UPDATE);
    if restart().is_ok() && healthy(listen, version).await {
        println!("Hublo {version} is running");
        let _ = std::fs::remove_file(&backup);
        return Ok(());
    }
    std::fs::rename(previous(target), target)?;
    systemctl("stop")?;
    if let Err(error) = restore_database(data_dir, &backup) {
        eprintln!(
            "Could not restore the database from {}: {error:#}",
            backup.display()
        );
    }
    restart()?;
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
    fn restores_the_database_and_drops_its_log() {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path();
        let backup = data.join(crate::db::PRE_UPDATE);
        std::fs::write(data.join("hublo.db"), "new").unwrap();
        std::fs::write(data.join("hublo.db-wal"), "new log").unwrap();
        std::fs::write(&backup, "old").unwrap();

        restore_database(data, &backup).unwrap();
        assert_eq!(
            std::fs::read_to_string(data.join("hublo.db")).unwrap(),
            "old"
        );
        assert!(!data.join("hublo.db-wal").exists());
        assert!(!backup.exists());

        // Without a copy there is nothing to restore and the database is left alone.
        restore_database(data, &backup).unwrap();
        assert_eq!(
            std::fs::read_to_string(data.join("hublo.db")).unwrap(),
            "old"
        );
    }
}
