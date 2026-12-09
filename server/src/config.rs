use std::{
    collections::HashSet,
    env,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};

use anyhow::{Context, ensure};
use serde::Deserialize;
use std::str::FromStr;

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub listen: SocketAddr,
    pub allowed_hosts: Vec<String>,
    pub trusted_proxies: Vec<IpNet>,
    pub mdns_name: String,
    pub data_dir: PathBuf,
    pub locations: Vec<LocationConfig>,
    pub files: FilesConfig,
    pub mounts: MountConfig,
    pub smart: SmartConfig,
    #[serde(skip)]
    pub dev: bool,
}

/// An IP address or a CIDR block such as `10.0.0.0/8`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IpNet {
    addr: IpAddr,
    prefix: u8,
}

impl IpNet {
    pub fn contains(&self, ip: IpAddr) -> bool {
        let (network, ip) = (self.addr.to_canonical(), ip.to_canonical());
        let (network, ip, bits) = match (network, ip) {
            (IpAddr::V4(a), IpAddr::V4(b)) => {
                (u128::from(u32::from(a)), u128::from(u32::from(b)), 32)
            }
            (IpAddr::V6(a), IpAddr::V6(b)) => (u128::from(a), u128::from(b), 128),
            _ => return false,
        };
        let prefix = u32::from(self.prefix).min(bits);
        if prefix == 0 {
            return true;
        }
        let shift = bits - prefix;
        network >> shift == ip >> shift
    }
}

impl FromStr for IpNet {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let (address, prefix) = match value.split_once('/') {
            Some((address, prefix)) => (address, Some(prefix)),
            None => (value, None),
        };
        let addr: IpAddr = address
            .parse()
            .map_err(|_| format!("invalid IP address or CIDR block: {value}"))?;
        let max = if addr.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            None => max,
            Some(prefix) => prefix
                .parse::<u8>()
                .ok()
                .filter(|prefix| *prefix <= max)
                .ok_or_else(|| format!("invalid prefix length in {value}"))?,
        };
        Ok(Self { addr, prefix })
    }
}

impl<'de> Deserialize<'de> for IpNet {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map_err(serde::de::Error::custom)
    }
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

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SmartConfig {
    pub helper: PathBuf,
}

impl Default for SmartConfig {
    fn default() -> Self {
        Self {
            helper: "/usr/lib/hublo/hublo-smart".into(),
        }
    }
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
            smart: SmartConfig::default(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusted_proxy_blocks_match_addresses() {
        let ip = |value: &str| value.parse::<IpAddr>().unwrap();
        let net = |value: &str| value.parse::<IpNet>().unwrap();
        assert!(net("10.0.0.0/8").contains(ip("10.20.30.40")));
        assert!(!net("10.0.0.0/8").contains(ip("11.0.0.1")));
        assert!(net("192.0.2.7").contains(ip("192.0.2.7")));
        assert!(!net("192.0.2.7").contains(ip("192.0.2.8")));
        assert!(net("fd00::/8").contains(ip("fd12::1")));
        assert!(!net("fd00::/8").contains(ip("10.0.0.1")));
        assert!(net("127.0.0.1").contains(ip("::ffff:127.0.0.1")));
        assert!("10.0.0.0/33".parse::<IpNet>().is_err());
        assert!("nonsense".parse::<IpNet>().is_err());
    }
}
