# Hublo

A web desktop for your home server. Hublo runs directly on the host as a systemd service and gives you files, app shortcuts, Docker containers, storage, a terminal and live usage in one browser window. It ships as a single Rust binary with the web UI built in, and speaks English and Turkish.

![Hublo desktop (demo data)](docs/screenshot.jpg)

| Files | Settings |
|---|---|
| ![Hublo file browser (demo data)](docs/files.jpg) | ![Hublo settings (demo data)](docs/settings.jpg) |

## Features

- **Desktop** with wallpapers, CPU, memory, storage and network widgets, your app grid with category filters, and a Ctrl+K command palette
- **Apps**: shortcuts with icons, categories, health checks and drag-and-drop ordering
- **Docker**: start, stop and restart containers, follow logs, see per-container usage, and update containers whose image has a newer version
- **Files**: upload, preview, search, favorites, trash and thumbnails
- **Storage**: mount and eject USB drives, connect SMB and NFS shares, and see disk health from SMART data with warnings for failing drives (needs `smartmontools`)
- **Terminal** in the browser
- **Live Usage** for CPU, memory, storage, GPU and containers
- **Settings** for account, appearance, language, accessibility and system logs

Hublo is an early release (0.2) built for a single user.

## Requirements

- Linux with systemd: Fedora, Debian or Ubuntu (kernel 5.6 or newer)
- To build: a recent stable [Rust](https://rustup.rs) toolchain and [Node.js](https://nodejs.org) 20 or newer
- Optional: Docker for container management, FFmpeg for video thumbnails

## Install

```sh
git clone https://github.com/mre31/Hublo.git
cd Hublo
npm --prefix web ci
npm --prefix web run build
cargo build --release --manifest-path server/Cargo.toml
sudo ./deploy/install.sh
```

The installer adds the system packages it needs, creates a `hublo` user, opens the firewall ports and starts the service. Open `http://hublo.local` (or the IP address it prints) and enter the one-time setup code to create your account.

**Updates**: Settings → Updates checks GitHub for a newer release and installs it with one click. The server itself stays unprivileged; it can only start `hublo-update.service`, which runs as root, downloads the binary from this repository's latest release, verifies its SHA-256 digest, replaces `/usr/local/bin/hublo` and restarts Hublo (the old binary is restored if the new one does not start). The update replaces the binary only. When release notes mention changes under `deploy/`, or if you installed Hublo before 0.2.0, pull and run the installer again. You can also install a downloaded release binary with `sudo ./deploy/install.sh --binary PATH`.

**Releasing**: set the version in `server/Cargo.toml`, merge, then push a matching `vX.Y.Z` tag. GitHub Actions builds x86_64 and aarch64 binaries and publishes the release.

To remove Hublo, run `sudo ./deploy/install.sh --uninstall`; your configuration and data are kept.

Configuration lives in `/etc/hublo/config.toml`. See [docs/BACKEND.md](docs/BACKEND.md) for details.

## Security

- Hublo is meant for a trusted local network and serves plain HTTP. Do not expose it to the internet directly; use a VPN or a reverse proxy with TLS.
- The service does not run as root. However, if Docker is installed, the installer adds the `hublo` user to the `docker` group, which is **equivalent to root**.
- The web terminal runs commands as the `hublo` user.

## Development

Try the UI with sample data, no backend needed:

```sh
cd web
npm ci
npm run dev:mock
```

To work on the full stack, run the API and the frontend in two terminals:

```sh
HUBLO_DEV=1 cargo run --manifest-path server/Cargo.toml
```

```sh
npm --prefix web run dev
```

Checks:

```sh
cargo clippy --manifest-path server/Cargo.toml -- -D warnings
cargo test --manifest-path server/Cargo.toml
npm --prefix web run lint
```

## Project layout

| Path | Contents |
|---|---|
| `server/` | Rust backend (axum, SQLite) |
| `web/` | React, TypeScript and Vite frontend |
| `deploy/` | Installer, systemd units, polkit and sudoers rules |
| `docs/` | [Scope](docs/SCOPE.md), [API](docs/API.md), [design](docs/DESIGN.md) and [backend](docs/BACKEND.md) notes (some in Turkish) |

## License

[MIT](LICENSE)
