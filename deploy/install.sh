#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: %s [--binary PATH | --uninstall [--purge]]\n' "$0"
}

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
binary="$deploy_dir/../server/target/release/hublo"
uninstall=false
purge=false
if [[ ${1-} == --uninstall && ${2-} == --purge ]]; then
    purge=true
    set -- --uninstall
fi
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
    for unit in hublo.socket hublo.service hublo-mdns.service; do
        if [[ -f /etc/systemd/system/$unit ]]; then
            systemctl disable --now "$unit"
        fi
    done
    rm -f -- /etc/systemd/system/hublo.service /etc/systemd/system/hublo.socket \
        /etc/systemd/system/hublo.socket.d/50-hublo-install.conf \
        /etc/systemd/system/hublo-mdns.service /usr/local/bin/hublo \
        /etc/systemd/system/hublo-update.service /usr/local/bin/hublo.previous \
        /usr/lib/hublo/hublo-mount /usr/lib/hublo/hublo-smart /usr/lib/hublo/hublo-mdns \
        /etc/sudoers.d/hublo /etc/polkit-1/rules.d/50-hublo.rules \
        /etc/polkit-1/localauthority/50-local.d/50-hublo.pkla
    systemctl daemon-reload

    # Undo what the installer added besides files. Data and configuration are always kept.
    listen_port=$(sed -n 's/^[[:space:]]*listen[[:space:]]*=[[:space:]]*"[^"]*:\([0-9]*\)".*/\1/p' /etc/hublo/config.toml 2>/dev/null | head -n1)
    listen_port=${listen_port:-8420}
    if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
        mapfile -t zones < <(firewall-cmd --get-zones | tr ' ' '\n')
        for zone in "${zones[@]}"; do
            for scope in runtime permanent; do
                firewall_options=(--zone="$zone")
                [[ $scope != permanent ]] || firewall_options+=(--permanent)
                firewall-cmd "${firewall_options[@]}" --query-port="$listen_port/tcp" >/dev/null 2>&1 &&
                    firewall-cmd "${firewall_options[@]}" --remove-port="$listen_port/tcp" >/dev/null || true
            done
        done
    fi
    if command -v ufw >/dev/null && LC_ALL=C ufw status | grep -Fx 'Status: active' >/dev/null; then
        ufw delete allow "$listen_port/tcp" >/dev/null 2>&1 || true
    fi
    if id hublo >/dev/null 2>&1; then
        for group in docker systemd-journal; do
            gpasswd -d hublo "$group" >/dev/null 2>&1 || true
        done
    fi
    if [[ -d /mnt/hublo/net ]]; then
        for mountpoint in /mnt/hublo/net/*; do
            [[ -d $mountpoint ]] || continue
            ! mountpoint -q -- "$mountpoint" || umount -- "$mountpoint" || true
            rmdir -- "$mountpoint" 2>/dev/null || true
        done
        rm -f -- /mnt/hublo/net/.lock
    fi
    rmdir /mnt/hublo/net /mnt/hublo 2>/dev/null || true
    if $purge; then
        # Files owned by the account stay in place, now owned by a bare numeric ID.
        userdel hublo 2>/dev/null || true
        getent group hublo >/dev/null && groupdel hublo 2>/dev/null || true
        printf 'Removed the hublo account. Configuration and data were preserved.\n'
    fi
    printf 'Hublo service, firewall rule and installed files removed. Configuration and data were preserved.\n'
    exit 0
fi

if [[ ! -f $binary || ! -x $binary ]]; then
    printf 'Hublo binary not found at %s. Build it with cargo build --release --manifest-path server/Cargo.toml.\n' "$binary" >&2
    exit 1
fi

# Copy the binary to a root-owned staging file before looking at it, so that it cannot change
# between the checks and the install.
staging=$(mktemp -d)
trap 'rm -rf -- "$staging"' EXIT
[[ -f $binary && ! -L $binary ]] || { printf '%s must be a regular file, not a link.\n' "$binary" >&2; exit 1; }
read -r bin_owner bin_mode < <(stat -c '%u %a' -- "$binary")
if [[ $bin_owner != 0 && $bin_owner != "${SUDO_UID:-0}" ]] || (( (8#$bin_mode & 8#022) != 0 )); then
    printf '%s must be owned by root or the invoking user and not be group or world writable.\n' "$binary" >&2
    exit 1
fi
cp -- "$binary" "$staging/hublo"
[[ $(head -c 4 -- "$staging/hublo" | od -An -tx1 | tr -d ' \n') == 7f454c46 ]] || {
    printf '%s is not an executable program (ELF).\n' "$binary" >&2
    exit 1
}
binary=$staging/hublo

. /etc/os-release
case "$ID" in
    fedora)
        dnf install -y udisks2 cifs-utils nfs-utils sudo util-linux polkit avahi iproute python3-dbus
        dnf install -y nss-mdns || printf 'Optional nss-mdns package is unavailable.\n' >&2
        dnf install -y ffmpeg-free || printf 'Optional ffmpeg package is unavailable.\n' >&2
        dnf install -y smartmontools || printf 'Optional smartmontools package is unavailable.\n' >&2
        ;;
    debian|ubuntu)
        apt-get update
        apt-get install -y udisks2 cifs-utils nfs-common sudo util-linux polkitd avahi-daemon iproute2 python3-dbus
        apt-get install -y libnss-mdns || printf 'Optional libnss-mdns package is unavailable.\n' >&2
        apt-get install -y ffmpeg || printf 'Optional ffmpeg package is unavailable.\n' >&2
        apt-get install -y smartmontools || printf 'Optional smartmontools package is unavailable.\n' >&2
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
uid=$(id -u hublo)
gid=$(id -g hublo)
expected_gid=$(getent group hublo | cut -d: -f3)
system_uid_max=$(awk '
    $1 == "SYS_UID_MAX" { maximum=$2 }
    $1 == "UID_MIN" { user_minimum=$2 }
    END { print maximum ? maximum : (user_minimum ? user_minimum - 1 : 999) }
' /etc/login.defs)
if [[ $uid -eq 0 || $uid -gt $system_uid_max || $gid != "$expected_gid" ]]; then
    printf 'Existing hublo account must be a non-root system user with the hublo primary group.\n' >&2
    exit 1
fi

for directory in /var/lib/hublo /srv/hublo; do
    if [[ -L $directory ]]; then
        printf '%s must be a real directory, never a symlink.\n' "$directory" >&2
        exit 1
    fi
    if [[ -e $directory ]]; then
        if [[ ! -d $directory ]]; then
            printf '%s must be a directory.\n' "$directory" >&2
            exit 1
        fi
        read -r owner group mode < <(stat -c '%u %g %a' -- "$directory")
        if [[ $owner != "$uid" || $group != "$gid" ]] || (( (8#$mode & 0022) != 0 )); then
            printf '%s must be owned by hublo:hublo and have no group or world write access.\n' "$directory" >&2
            exit 1
        fi
    else
        install -d -o hublo -g hublo -m 0750 "$directory"
    fi
done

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
if [[ ! -e /etc/hublo/config.toml ]]; then
    install -m 0644 -o root -g root -- "$deploy_dir/config.toml" /etc/hublo/config.toml
fi

sudoers=$staging/sudoers
install -m 0440 -o root -g root -- "$deploy_dir/hublo.sudoers" "$sudoers"
visudo -cf "$sudoers"
install -m 0440 -o root -g root -- "$sudoers" /etc/sudoers.d/hublo
install -m 0755 -o root -g root -- "$binary" /usr/local/bin/hublo
install -m 0755 -o root -g root -- "$deploy_dir/hublo-mount" /usr/lib/hublo/hublo-mount
install -m 0755 -o root -g root -- "$deploy_dir/hublo-smart" /usr/lib/hublo/hublo-smart
install -m 0644 -o root -g root -- "$deploy_dir/50-hublo.rules" /etc/polkit-1/rules.d/50-hublo.rules
if [[ $(pkaction --version) == *' 0.105'* ]]; then
    install -d -m 0755 /etc/polkit-1/localauthority/50-local.d
    install -m 0644 -o root -g root -- "$deploy_dir/50-hublo.pkla" /etc/polkit-1/localauthority/50-local.d/50-hublo.pkla
fi
install -m 0644 -o root -g root -- "$deploy_dir/hublo.service" /etc/systemd/system/hublo.service
install -m 0644 -o root -g root -- "$deploy_dir/hublo-update.service" /etc/systemd/system/hublo-update.service

install -m 0644 -o root -g root -- "$deploy_dir/hublo-mdns.service" /etc/systemd/system/hublo-mdns.service
install -m 0755 -o root -g root -- "$deploy_dir/hublo-mdns" /usr/lib/hublo/hublo-mdns

settings=$(cd /var/lib/hublo && runuser -u hublo -- env HUBLO_CONFIG=/etc/hublo/config.toml /usr/local/bin/hublo --print-install-config)
mapfile -t settings <<< "$settings"
listen=${settings[0]}
mdns_name=${settings[1]}
data_dir=${settings[2]}
[[ $data_dir == /* ]] || data_dir="/var/lib/hublo/$data_dir"
listen_port=${listen##*:}
listen_ip=${listen%:*}
base_stream=$listen
http_stream="${listen_ip}:80"
if [[ $listen == '0.0.0.0:8420' ]]; then
    base_stream=8420
    http_stream=80
fi

systemctl daemon-reload
if [[ -f /etc/systemd/system/hublo.socket ]]; then
    systemctl stop hublo.socket
fi
systemctl stop hublo.service
systemctl disable hublo.service
install -m 0644 -o root -g root -- "$deploy_dir/hublo.socket" /etc/systemd/system/hublo.socket
install -d -m 0755 /etc/systemd/system/hublo.socket.d
dropin=/etc/systemd/system/hublo.socket.d/50-hublo-install.conf
configure_socket() {
    printf '[Socket]\nListenStream=\nListenStream=%s\n' "$base_stream" > "$dropin"
    if [[ $1 == with-http && $listen_port != 80 ]]; then
        printf 'ListenStream=%s\n' "$http_stream" >> "$dropin"
    fi
    systemctl daemon-reload
}

# An unconfigured server issues a fresh code on start. Discard a previous run's file first.
runuser -u hublo -- rm -f -- "$data_dir/setup-token"
configure_socket with-http
web_port=80
if ! systemctl start hublo.socket; then
    if [[ $listen_port == 80 ]]; then
        printf 'Hublo could not bind the configured port 80. Choose another listen port in /etc/hublo/config.toml.\n' >&2
        exit 1
    fi
    printf 'Warning: Hublo could not bind port 80. Trying the configured listener on port %s only.\n' "$listen_port" >&2
    systemctl stop hublo.socket
    configure_socket without-http
    systemctl start hublo.socket
    web_port=$listen_port
fi
systemctl enable hublo.socket
systemctl start hublo.service

if ! systemctl enable --now avahi-daemon.service; then
    printf 'Warning: Avahi could not start. Use Hublo’s IP address until mDNS is available.\n' >&2
fi
systemctl enable hublo-mdns.service
systemctl restart hublo-mdns.service

if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    mapfile -t zones < <(firewall-cmd --get-active-zones | awk '/^[^[:space:]]/ && $1 != "docker" {print $1}')
    if (( ${#zones[@]} == 0 )); then
        zones=("$(firewall-cmd --get-default-zone)")
    fi
    for zone in "${zones[@]}"; do
        for scope in runtime permanent; do
            firewall_options=(--zone="$zone")
            [[ $scope != permanent ]] || firewall_options+=(--permanent)
            firewall-cmd "${firewall_options[@]}" --add-service=mdns ||
                printf 'Warning: Could not open mDNS in firewalld zone %s.\n' "$zone" >&2
            firewall-cmd "${firewall_options[@]}" --add-port="$listen_port/tcp" ||
                printf 'Warning: Could not open %s/tcp in firewalld zone %s.\n' "$listen_port" "$zone" >&2
            if [[ $web_port == 80 && $listen_port != 80 ]]; then
                firewall-cmd "${firewall_options[@]}" --add-service=http ||
                    printf 'Warning: Could not open HTTP in firewalld zone %s.\n' "$zone" >&2
            fi
        done
    done
fi
if command -v ufw >/dev/null && LC_ALL=C ufw status | grep -Fx 'Status: active' >/dev/null; then
    for rule in "$listen_port/tcp" 5353/udp; do
        ufw allow "$rule" || printf 'Warning: Could not open %s in ufw.\n' "$rule" >&2
    done
    if [[ $web_port == 80 && $listen_port != 80 ]]; then
        ufw allow 80/tcp || printf 'Warning: Could not open HTTP in ufw.\n' >&2
    fi
fi

case "$listen_ip" in
    '0.0.0.0'|'[::]')
        if [[ $listen_ip == '[::]' ]]; then
            address=$(ip -6 route get 2001:db8::1 2>/dev/null |
                awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
        else
            address=$(ip -4 route get 192.0.2.1 2>/dev/null |
                awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
        fi
        if [[ -z $address ]]; then
            address=$(hostname -I | awk '{print $1}')
        fi
        address=${address:-localhost}
        [[ $address != *:* ]] || address="[$address]"
        ;;
    *) address=$listen_ip ;;
esac
url_port=
[[ $web_port == 80 ]] || url_port=":$web_port"
for ((attempt=0; attempt<20; attempt++)); do
    code=$(runuser -u hublo -- head -c 32 -- "$data_dir/setup-token" 2>/dev/null || true)
    if [[ $code =~ ^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$ ]]; then
        break
    fi
    sleep 0.25
done
if ! systemctl is-active --quiet hublo.service; then
    printf 'Hublo failed to start. See journalctl -u hublo.service for details.\n' >&2
    exit 1
fi
printf 'Hublo is running at http://%s.local%s\n' "$mdns_name" "$url_port"
printf 'IP fallback: http://%s:%s\n' "$address" "$listen_port"
if [[ $code =~ ^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$ ]]; then
    printf 'One-time setup code: %s\n' "$code"
fi
