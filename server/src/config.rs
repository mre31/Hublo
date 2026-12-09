use std::{
    collections::HashSet,
    env,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};

use anyhow::{Context, ensure};
use serde::Deserialize;

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub listen: SocketAddr,
    pub allowed_hosts: Vec<String>,
    pub trusted_proxies: Vec<IpAddr>,
    pub mdns_name: String,
    pub data_dir: PathBuf,
    pub locations: Vec<LocationConfig>,
    pub files: FilesConfig,
    pub mounts: MountConfig,
    #[serde(skip)]
    pub dev: bool,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocationConfig {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
}

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FilesConfig {
    pub max_upload_bytes: u64,
    pub max_zip_bytes: u64,
    pub max_zip_entries: usize,
    pub max_concurrent_zips: usize,
}

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MountConfig {
    pub network_root: PathBuf,
    pub mount_helper: PathBuf,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([0, 0, 0, 0], 8420)),
            allowed_hosts: Vec::new(),
            trusted_proxies: Vec::new(),
            mdns_name: "hublo".into(),
            data_dir: "/var/lib/hublo".into(),
            locations: vec![LocationConfig {
                id: "home".into(),
                name: "Home".into(),
                path: "/srv/hublo".into(),
            }],
            files: FilesConfig::default(),
            mounts: MountConfig::default(),
            dev: false,
        }
    }
}

impl Default for FilesConfig {
    fn default() -> Self {
        Self {
            max_upload_bytes: 10 * 1024 * 1024 * 1024,
            max_zip_bytes: 10 * 1024 * 1024 * 1024,
            max_zip_entries: 10_000,
            max_concurrent_zips: 2,
        }
    }
}

impl Default for MountConfig {
    fn default() -> Self {
        Self {
            network_root: "/mnt/hublo/net".into(),
            mount_helper: "/usr/lib/hublo/hublo-mount".into(),
        }
    }
}

impl Config {
    pub fn load() -> anyhow::Result<Self> {
        let dev = env::var("HUBLO_DEV").as_deref() == Ok("1");
        let path = match env::var_os("HUBLO_CONFIG") {
            Some(path) => PathBuf::from(path),
            None if dev => return Ok(Self::development("./dev-data".into())),
            None => "/etc/hublo/config.toml".into(),
        };
        let content =
            std::fs::read_to_string(&path).with_context(|| format!("read {}", path.display()))?;
        let mut config: Self = toml::from_str(&content).context("parse Hublo configuration")?;
        config.dev = dev;
        Ok(config)
    }

    pub fn development(data_dir: PathBuf) -> Self {
        Self {
            listen: SocketAddr::from(([127, 0, 0, 1], 8420)),
            locations: vec![LocationConfig {
                id: "home".into(),
                name: "Home".into(),
                path: data_dir.join("files"),
            }],
            data_dir,
            dev: true,
            ..Self::default()
        }
    }

    pub fn validate_mdns_name(&self) -> anyhow::Result<()> {
        let name = self.mdns_name.as_bytes();
        ensure!(
            (1..=63).contains(&name.len())
                && name
                    .iter()
                    .all(|ch| ch.is_ascii_alphanumeric() || *ch == b'-')
                && !name.starts_with(b"-")
                && !name.ends_with(b"-"),
            "mdns_name must be a single DNS label"
        );
        Ok(())
    }

    pub async fn prepare(&mut self) -> anyhow::Result<()> {
        self.validate_mdns_name()?;
        ensure!(
            self.files.max_concurrent_zips <= tokio::sync::Semaphore::MAX_PERMITS,
            "max_concurrent_zips is too large"
        );
        tokio::fs::create_dir_all(&self.data_dir).await?;
        self.data_dir = tokio::fs::canonicalize(&self.data_dir).await?;
        for dir in [
            "trash",
            "thumbs",
            "wallpapers",
            "app-icons",
            "avatars",
            "credentials",
        ] {
            let path = self.data_dir.join(dir);
            tokio::fs::create_dir_all(&path).await?;
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).await?;
        }
        let mut ids = HashSet::new();
        for location in &mut self.locations {
            ensure!(
                !location.id.is_empty()
                    && location
                        .id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                    && !location.id.starts_with("usb-")
                    && !location.id.starts_with("net-")
                    && ids.insert(&location.id),
                "invalid or duplicate location id {}",
                location.id
            );
            if self.dev {
                tokio::fs::create_dir_all(&location.path).await?;
            }
            location.path = tokio::fs::canonicalize(&location.path)
                .await
                .with_context(|| format!("resolve location {}", location.path.display()))?;
            ensure!(location.path.is_dir(), "location is not a directory");
            ensure!(
                !location.path.starts_with(&self.data_dir)
                    || (self.dev && location.path == self.data_dir.join("files")),
                "location cannot expose Hublo's private data directory"
            );
            ensure!(
                !self.data_dir.starts_with(&location.path),
                "location cannot expose Hublo's private data directory"
            );
        }
        Ok(())
    }
}
