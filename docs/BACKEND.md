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

Set `HUBLO_CONFIG` along with `HUBLO_DEV=1` to use custom paths and a port. For a standalone demo, use `npm run dev:mock` or `npm run build:mock` in `web/`. Mock mode loads its fixtures and wallpapers separately and builds into `web/dist-mock`. The Rust release embeds only `web/dist`. To test mock onboarding, run `VITE_MOCK_SETUP=1 npm run dev:mock` and use the mock code `MOCK-DEMO-CODE-2345`.

The development server records recent tracing output in memory for `/api/system/logs`. Restart and shutdown requests return 202 and add a log entry. Device and network mounting still use host tools and the invoking user's permissions.

## Build and install

Build the frontend before compiling the release binary to embed the SPA. Cargo can also build without frontend assets for API-only use. The release manifest is re-evaluated when the frontend output changes.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --manifest-path server/Cargo.toml
sudo ./deploy/install.sh
```

The installer supports Fedora, Debian, and Ubuntu. It checks that an existing `hublo` account is a system user with the `hublo` primary group. Existing `/var/lib/hublo` and `/srv/hublo` must be real directories owned by `hublo:hublo` with group and world write permissions cleared. Use `--binary /path/to/hublo` to supply a built Linux binary. `sudo ./deploy/install.sh --uninstall` removes the service, binaries, and policy files. The configuration, service user, managed files, database, and firewall rules are preserved. Mounted shares can be unmounted through Hublo before removal or with the host's mount tools afterward.

On a normal LAN install, open `http://hublo.local`. The installer uses the existing Avahi daemon and a separate unprivileged `hublo-mdns.service` to publish the configured `mdns_name` as `<name>.local`. The publisher refreshes on address changes and logs name collisions without stopping Hublo. When the hostname already matches, Avahi's existing hostname advertisement is used. The installer opens the HTTP and mDNS ports in active firewalld or ufw and prints the IP fallback.

Systemd opens the configured listener (8420 by default) and port 80. The service accepts the inherited TCP sockets and runs as `hublo` with no ambient bind capability. If the extra port 80 listener fails to start, the installer keeps the configured listener and prints the URL with its port. Running the binary directly binds `listen`. Re-run the installer after changing `listen` to regenerate the installed socket configuration. Restart `hublo.service` and `hublo-mdns.service` after changing `mdns_name`.

On first boot with no account, Hublo generates a fresh random one-time code, writes it to `data_dir/setup-token` with mode 0600, and logs it. The installer also prints the code. Use `sudo cat /var/lib/hublo/setup-token` to recover the current code with the default configuration. Setup consumes the code and removes its file. The code is required even from loopback, including requests that arrive through local proxies.

For upgrades, rebuild the release and re-run the installer with the new files. The session-key migration revokes existing sessions. Open the desired address and sign in again. The browser stores the key for that address and port.

The system service reads `/etc/hublo/config.toml`, or the path named by `HUBLO_CONFIG`. Give the `hublo` user access to each configured location using ownership or ACLs. Keep Hublo's private data directory separate from exposed file roots. Files path confinement requires Linux `openat2` (kernel 5.6+) and procfs.

The built-in wallpaper manifest lives in `server/assets/wallpapers/`. Place the named images there before building the release. The API skips absent images. Image thumbnails and uploaded wallpaper previews are cached under the data directory. Install an FFmpeg build with WebP encoding to enable video thumbnails.

## Module layout

| Module | Responsibility |
|---|---|
| `main.rs`, `lib.rs`, `config.rs` | Configuration, router, startup, logging, background work, and SPA fallback |
| `db.rs`, `migrations/` | SQLite connection pool, WAL mode, and embedded migrations. Migrations must stay additive (new tables or nullable columns): an older binary starts on a newer database and ignores what it does not know. A self-update copies the database to `hublo.db.pre-update` first and puts it back if the new version fails its health check. |
| `auth.rs`, `security.rs`, `error.rs` | Setup code, Argon2 passwords, session keys, WebSocket revocation, host checks, security headers, and API errors |
| `routes/system.rs`, `services/usage.rs` | System details, usage samples, power actions, and logs |
| `routes/settings.rs`, `routes/apps.rs`, `services/media.rs` | Settings, media assets, application shortcuts, and cached HTTP health checks |
| `routes/files.rs`, `services/paths.rs` | Virtual locations, descriptor-based path resolution, uploads, Range reads, ZIP streaming, and trash |
| `routes/storage.rs`, `services/mounts.rs` | Block devices, network shares, and the Linux mount table |
| `routes/docker.rs`, `routes/terminal.rs` | Local Docker socket access and the service user's PTY |

## Service privileges

- System power operations use `systemctl` and a login1 polkit rule scoped to the `hublo` user. USB operations use `udisksctl`. The API rejects drives that host the root filesystem, boot filesystems, or swap.
- Network mounts use one root-owned sudo helper with a fixed `/mnt/hublo/net` root. The helper validates the operation, share ID, host, export path, and mountpoint. In SMB mode, it reads optional 0600 credentials as the `hublo` user and uses a short-lived root-only copy for `mount.cifs`. The database stores the share definition and username. The password is kept in the private credentials directory. Editing the destination of an SMB share requires re-entering a stored password if the share still uses credentials. A custom network root requires a corresponding custom helper and sudoers rule.
- Docker uses `/var/run/docker.sock`. Membership in the `docker` group is root-equivalent. The installer prints a warning before granting this access. When Docker is inaccessible, the Docker status endpoint reports its absence and operation endpoints return `docker_unavailable`.
- The web terminal runs the login shell as `hublo`. The service uses `NoNewPrivileges=no` to allow the sudo helper. Mount namespacing is left disabled so network mounts are visible to the host and the service. Filesystem write restrictions come from the service user's permissions so configured storage remains accessible.
- The installer grants journal access through `systemd-journal` where available. Reverse proxies need their peer IPs in `trusted_proxies` and their public domains in `allowed_hosts`. Preserve the original `Host` and WebSocket upgrade headers. Set `X-Forwarded-Proto` to the scheme and append the real connecting IP to `X-Forwarded-For` or overwrite that header. Hublo ignores forwarded headers from other peers.
- Login and setup each use a five-attempt-per-minute bucket, keyed by IPv4 address or IPv6 /64. A shared pool of two Argon2 verification slots caps expensive operations. Sessions store hashes of both independent credentials. Live usage, Docker logs, and terminals check the bound session for logout or expiry every second and close on password changes. Terminal teardown kills both the login shell's process group and the active foreground group.
- Raw file responses use a sandbox and attach formats outside the inline list. Text-like formats are served as plain text. Inline audio and video preserve their origin inside a script-disabled sandbox so standalone browser tabs can reload the media with the session cookie. Inline PDFs use a separate same-origin frame policy for the browser PDF viewer. App icon uploads accept PNG, WebP, and JPG. Existing icon URLs retain their sandboxed image response.
- ZIP downloads check configured byte, entry, and concurrency limits before streaming. Uploads enforce the full multipart size and a 30-second read idle timeout, stage files in their destination directories, and acquire the file-mutation lock for publication.
