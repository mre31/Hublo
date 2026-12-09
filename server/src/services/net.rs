use std::net::IpAddr;

/// Docker bridges, veth pairs and similar never carry the address users type in a browser.
pub fn is_virtual_interface(name: &str) -> bool {
    [
        "docker", "br-", "veth", "virbr", "cni", "flannel", "podman", "lxc",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

/// IPv6 fe80::/10, useless to show without a zone id.
pub fn is_link_local(ip: &IpAddr) -> bool {
    matches!(ip, IpAddr::V6(v6) if v6.segments()[0] & 0xffc0 == 0xfe80)
}
