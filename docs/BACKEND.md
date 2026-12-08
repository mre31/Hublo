# Hublo backend

## Development

From the repository root, load the Rust toolchain if Cargo isn't already on your path.

```sh
. "$HOME/.cargo/env"
HUBLO_DEV=1 cargo run --manifest-path server/Cargo.toml
```

The API listens on `http://127.0.0.1:8420` and creates `./dev-data` relative to the command's working directory. Start the Vite frontend separately from `web/` with `npm run dev`. Its proxy handles the API, WebSockets, wallpaper images, and app icons. The API also serves `web/dist` from disk in debug builds when a frontend build is present.

```sh
cargo build --manifest-path server/Cargo.toml
cargo clippy --manifest-path server/Cargo.toml -- -D warnings
cargo test --manifest-path server/Cargo.toml
```

The development server records recent tracing output in memory for `/api/system/logs`. Restart and shutdown requests return 202 and add a log entry. Device and network mounting still use host tools and the invoking user's permissions.

## Build and install

Build the frontend before compiling the release binary to embed the SPA. Cargo can also build without frontend assets for API-only use. The release manifest is re-evaluated when the frontend output changes.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --manifest-path server/Cargo.toml
sudo ./deploy/install.sh
```

The installer uses the Fedora, Debian, or Ubuntu package manager, installs the service and its runtime dependencies, and starts Hublo. Use `--binary /path/to/hublo` to supply a built Linux binary. `sudo ./deploy/install.sh --uninstall` removes the service, binaries, and policy files. The configuration, service user, managed files, and database are preserved. Mounted shares can be unmounted through Hublo before removal or with the host's mount tools afterward.

The system service reads `/etc/hublo/config.toml`, or the path named by `HUBLO_CONFIG`. Give the `hublo` user access to each configured location using ownership or ACLs. Keep Hublo's private data directory separate from exposed file roots. Files path confinement requires Linux `openat2` (kernel 5.6+) and procfs.

The built-in wallpaper manifest lives in `server/assets/wallpapers/`. Place the named images there before building the release. The API skips absent images. Image thumbnails and uploaded wallpaper previews are cached under the data directory. Install an FFmpeg build with WebP encoding to enable video thumbnails.

## Module layout

| Module | Responsibility |
|---|---|
| `main.rs`, `lib.rs`, `config.rs` | Configuration, router, startup, logging, background work, and SPA fallback |
| `db.rs`, `migrations/` | SQLite connection pool, WAL mode, and embedded migrations |
| `auth.rs`, `error.rs` | Account, Argon2 passwords, hashed session tokens, CSRF, and API errors |
| `routes/system.rs`, `services/usage.rs` | System details, usage samples, power actions, and logs |
| `routes/settings.rs`, `routes/apps.rs`, `services/media.rs` | Settings, media assets, application shortcuts, and cached HTTP health checks |
| `routes/files.rs`, `services/paths.rs` | Virtual locations, descriptor-based path resolution, uploads, Range reads, ZIP streaming, and trash |
| `routes/storage.rs`, `services/mounts.rs` | Block devices, network shares, and the Linux mount table |
| `routes/docker.rs`, `routes/terminal.rs` | Local Docker socket access and the service user's PTY |

## Service privileges

- System power operations use `systemctl` and a login1 polkit rule scoped to the `hublo` user. USB operations use `udisksctl`. The API rejects drives that host the root filesystem, boot filesystems, or swap.
- Network mounts use one root-owned sudo helper with a fixed `/mnt/hublo/net` root. The helper validates the operation, share ID, host, export path, and mountpoint. In SMB mode, it reads optional 0600 credentials as the `hublo` user and uses a short-lived root-only copy for `mount.cifs`. The database stores the share definition and username. The password is kept in the private credentials directory. A custom network root requires a corresponding custom helper and sudoers rule.
- Docker uses `/var/run/docker.sock`. Membership in the `docker` group is root-equivalent. The installer prints a warning before granting this access. When Docker is inaccessible, the Docker status endpoint reports its absence and operation endpoints return `docker_unavailable`.
- The web terminal runs the login shell as `hublo`. The service uses `NoNewPrivileges=no` to allow the sudo helper. Mount namespacing is left disabled so network mounts are visible to the host and the service. Filesystem write restrictions come from the service user's permissions so configured storage remains accessible.
- The installer grants journal access through `systemd-journal` where available. If using an HTTPS reverse proxy, preserve the original Host header for WebSockets and forward `X-Forwarded-Proto: https` for secure session cookies. The login limiter uses the immediate peer IP, so connections through the same proxy share a limit.
