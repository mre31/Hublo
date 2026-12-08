use std::{collections::HashSet, env, net::SocketAddr, path::PathBuf};

use anyhow::{Context, ensure};
use serde::Deserialize;

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Config {
    pub listen: SocketAddr,
    pub data_dir: PathBuf,
    pub locations: Vec<LocationConfig>,
    pub files: FilesConfig,
    pub mounts: MountConfig,
    #[serde(skip)]
    pub dev: bool,
}

#[derive(Clone, Deserialize)]
pub struct LocationConfig {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
}

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct FilesConfig {
    pub max_upload_bytes: u64,
}

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct MountConfig {
    pub network_root: PathBuf,
    pub mount_helper: PathBuf,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([0, 0, 0, 0], 8420)),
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
        if env::var("HUBLO_DEV").as_deref() == Ok("1") {
            return Ok(Self::development("./dev-data".into()));
        }

        let path = env::var_os("HUBLO_CONFIG")
            .map(PathBuf::from)
            .unwrap_or_else(|| "/etc/hublo/config.toml".into());
        let content =
            std::fs::read_to_string(&path).with_context(|| format!("read {}", path.display()))?;
        toml::from_str(&content).context("parse Hublo configuration")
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

    pub async fn prepare(&mut self) -> anyhow::Result<()> {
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
