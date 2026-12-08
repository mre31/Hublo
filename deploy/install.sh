#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: %s [--binary PATH | --uninstall]\n' "$0"
}

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
binary="$deploy_dir/../server/target/release/hublo"
uninstall=false
case "${1-}" in
    --help|-h) usage; exit 0 ;;
    --binary) [[ $# -eq 2 ]] || { usage >&2; exit 2; }; binary=$2 ;;
    --uninstall) [[ $# -eq 1 ]] || { usage >&2; exit 2; }; uninstall=true ;;
    "") [[ $# -eq 0 ]] || { usage >&2; exit 2; } ;;
    *) usage >&2; exit 2 ;;
esac

if [[ $EUID -ne 0 ]]; then
    printf 'Run this script with sudo.\n' >&2
    exit 1
fi

if $uninstall; then
    if [[ -f /etc/systemd/system/hublo.service ]]; then
        systemctl disable --now hublo.service
    fi
    rm -f -- /etc/systemd/system/hublo.service /usr/local/bin/hublo /usr/lib/hublo/hublo-mount \
        /etc/sudoers.d/hublo /etc/polkit-1/rules.d/50-hublo.rules
    systemctl daemon-reload
    printf 'Hublo service and installed files removed. Configuration and data were preserved.\n'
    exit 0
fi

if [[ ! -f $binary || ! -x $binary ]]; then
    printf 'Hublo binary not found at %s. Build it with cargo build --release --manifest-path server/Cargo.toml.\n' "$binary" >&2
    exit 1
fi

. /etc/os-release
case "$ID" in
    fedora)
        dnf install -y udisks2 cifs-utils nfs-utils sudo util-linux polkit
        dnf install -y ffmpeg-free || printf 'Optional ffmpeg package is unavailable.\n' >&2
        ;;
    debian|ubuntu)
        apt-get update
        apt-get install -y udisks2 cifs-utils nfs-common sudo util-linux polkitd
        apt-get install -y ffmpeg || printf 'Optional ffmpeg package is unavailable.\n' >&2
        ;;
    *)
        printf 'Unsupported distribution: %s\n' "$ID" >&2
        exit 1
        ;;
esac

if ! getent group hublo >/dev/null; then
    groupadd --system hublo
fi
if ! id hublo >/dev/null 2>&1; then
    useradd --system --gid hublo --home-dir /var/lib/hublo --shell /bin/bash --no-create-home hublo
fi
if getent group docker >/dev/null; then
    usermod -aG docker hublo
    printf 'Warning: Docker group membership is root-equivalent.\n' >&2
elif command -v docker >/dev/null; then
    printf 'Warning: Docker is installed without a docker group. Hublo may be unable to access its socket.\n' >&2
fi
if getent group systemd-journal >/dev/null; then
    usermod -aG systemd-journal hublo
fi

install -d -m 0755 /etc/hublo /usr/local/bin /usr/lib/hublo /etc/polkit-1/rules.d /etc/sudoers.d
install -d -o root -g root -m 0755 /mnt/hublo /mnt/hublo/net
for directory in /var/lib/hublo /srv/hublo; do
    if [[ ! -d $directory ]]; then
        install -d -o hublo -g hublo -m 0750 "$directory"
    fi
done
if [[ ! -e /etc/hublo/config.toml ]]; then
    install -m 0644 -o root -g root -- "$deploy_dir/config.toml" /etc/hublo/config.toml
fi

sudoers=$(mktemp)
trap 'rm -f -- "$sudoers"' EXIT
install -m 0440 -o root -g root -- "$deploy_dir/hublo.sudoers" "$sudoers"
visudo -cf "$sudoers"
install -m 0440 -o root -g root -- "$sudoers" /etc/sudoers.d/hublo
install -m 0755 -o root -g root -- "$binary" /usr/local/bin/hublo
install -m 0755 -o root -g root -- "$deploy_dir/hublo-mount" /usr/lib/hublo/hublo-mount
install -m 0644 -o root -g root -- "$deploy_dir/50-hublo.rules" /etc/polkit-1/rules.d/50-hublo.rules
install -m 0644 -o root -g root -- "$deploy_dir/hublo.service" /etc/systemd/system/hublo.service

systemctl daemon-reload
systemctl enable hublo.service
systemctl restart hublo.service
address=$(hostname -I | awk '{print $1}')
address=${address:-localhost}
[[ $address != *:* ]] || address="[$address]"
printf 'Hublo is running at http://%s:8420 with the default listen configuration.\n' "$address"
