# Hublo API Contract (v1)

This file is the single source of truth between `server/` (Rust) and `web/` (React).

## Conventions

- Base path: `/api`. JSON bodies, `camelCase` field names (serde `rename_all = "camelCase"`).
- Timestamps: ISO 8601 UTC strings (`"2026-12-09T10:00:00Z"`). Sizes: bytes as integers. Durations: seconds.
- API authentication uses the HttpOnly, `SameSite=Lax` cookie `hublo_session` and the `X-Hublo-Key` header. Setup and login issue a new key. `GET /api/auth/me` requires the key and echoes it. Store the key for the current browser origin and sign in again if it is missing or rejected.
- Public endpoints are `GET /api/health`, `GET /api/setup/status`, `POST /api/setup`, and `POST /api/auth/login`. Direct GET/HEAD URLs for raw files, thumbnails, and ZIPs need the session cookie plus the read-only media key as `?mk=<mediaKey>`, because the browser cannot attach headers to them and cookies are shared by every port on a host. Account avatar images accept the cookie alone. Direct URL requests leave session expiry unchanged.
- WebSockets require the session cookie, a matching HTTP(S) `Origin` with scheme, host, and port, and the offers `Sec-WebSocket-Protocol: hublo, hublo-key.<sessionKey>`. The server negotiates `hublo`. Logout closes sockets for the revoked session, expiry closes idle sockets, and a password change closes every existing socket. The session used to change the password can open new sockets.
- Every request must use an allowed `Host`. IP literals, `localhost`, `hublo.local`, the machine hostname, its `.local` form, the configured mDNS alias, and `allowed_hosts` are accepted independently of port. Vite development uses a localhost proxy that preserves the browser-visible host. Unknown hosts return `403 forbidden`.
- All responses include CSP, `X-Frame-Options`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`. The SPA permits scripts and frames from its own origin, inline styles, and external images. Framing is denied outside the same-origin inline PDF exception.
- State-changing requests (`POST/PUT/PATCH/DELETE`) must carry header `X-Hublo: 1` (simple CSRF guard). Server rejects with `403` otherwise.
- Errors: HTTP status + body
  ```ts
  type ApiError = { error: { code: string; message: string } }
  // codes: "unauthorized" | "forbidden" | "not_found" | "invalid_input" | "conflict"
  //        | "already_setup" | "rate_limited" | "auth_busy" | "zip_limit" | "zip_busy"
  //        | "share_password_required" | "wrong_password" | "upload_limit" | "upload_timeout"
  //        | "docker_unavailable" | "unsupported" | "internal"
  ```
- Successful mutations with nothing to return: `204 No Content`.

## Virtual file paths

Files are addressed by **virtual paths**: `/<locationId>/<relative path>`.
Example: `/home/Documents/Letter.docx`. `/` alone is not listable. The server resolves
the location to its real directory, canonicalizes, and rejects anything that escapes it
(`..`, symlinks pointing outside) with `403 forbidden`.

---

## Types

```ts
type User = { username: string; displayName: string; avatarUrl: string | null }
type AuthenticatedUser = User & { sessionKey: string; mediaKey: string }

type SystemInfo = {
  deviceName: string        // user-chosen, e.g. "Emre's Hublo"
  hostname: string
  os: string                // "Fedora Linux 44"
  kernel: string
  hubloVersion: string
  cpuModel: string
  cpuThreads: number
  memoryTotal: number
  localIps: string[]        // non-loopback IPv4 first
  uptimeSecs: number
}

type Usage = {
  ts: string
  cpu: { percent: number; threads: number; temperatureC: number | null }
  memory: {
    used: number; total: number
    swap: null | { used: number; total: number }  // files and partitions on disk; null if none is active
    zram: null | {                                // compressed swap in RAM; null if none is active
      used: number; total: number                 // before compression
      ramUsed: number | null                      // RAM the compressed pages take
    }
  }
  storage: {                                      // sum of real (non-virtual) mounted filesystems, deduped by device
    used: number; total: number
    disks: { mountpoint: string; device: string; filesystem: string; used: number; total: number }[]
  }
  network: {                                      // totals exclude loopback, Docker bridges and veth pairs
    rxBytesPerSec: number; txBytesPerSec: number
    interfaces: {
      name: string; rxBytesPerSec: number; txBytesPerSec: number
      rxTotalBytes: number; txTotalBytes: number   // since boot
      addresses: string[]; mac: string | null
    }[]
  }
  gpu: null | { name: string; percent: number; memoryUsed: number | null; memoryTotal: number | null }
}

type UsageHistory = {
  available: boolean        // false if history storage is unavailable
  start: string             // inclusive UTC range start
  end: string               // exclusive UTC range end, rounded down to the current minute
  bucketSecs: number        // 60 for 1h, 300 for 24h, 3600 for 7d
  points: {
    ts: string              // UTC bucket start, clipped to start at the left edge of the range
    cpuPercent: number
    memoryUsed: number      // bytes
    rxBytesPerSec: number
    txBytesPerSec: number
    gpuPercent: number | null
  }[]
}

type Settings = {
  language: "tr" | "en"
  wallpaper: string                 // wallpaper id
  widgets: WidgetId[]               // ordered, max 4 shown on desktop
  fontScale: 1 | 1.125 | 1.25
  highContrast: boolean
  temperatureUnit: "c" | "f"
  appIconSize: "small" | "medium" | "large"
  appSpacing: "tight" | "normal" | "wide"
}
type WidgetId = "cpu" | "memory" | "storage" | "network" | "clock" | "apps-status"

type Wallpaper = { id: string; name: string; url: string; thumbUrl: string; accent: string /* hex */; builtin: boolean }

type App = {
  id: string                        // uuid
  name: string
  url: string
  icon: AppIcon
  category: string | null
  description: string | null
  sortOrder: number
  healthCheck: boolean              // default true
  healthUrl: string | null          // null = use url
  containerId: string | null        // linked docker container name
  createdAt: string
}
type AppIcon =
  | { kind: "url"; value: string }          // absolute URL
  | { kind: "upload"; value: string }       // server-relative URL returned by icon upload
  | { kind: "dashboard"; value: string }    // dashboard-icons slug, e.g. "jellyfin"
  | { kind: "letter"; value: string }       // fallback: 1–2 letters, color derived from name

type AppStatus = { id: string; status: "up" | "down" | "unknown"; latencyMs: number | null; httpStatus: number | null; checkedAt: string | null }

type Container = {
  id: string; name: string; image: string
  state: "running" | "exited" | "paused" | "restarting" | "created" | "dead"
  status: string                    // docker human string, "Up 3 days"
  ports: { private: number; public: number | null; protocol: "tcp" | "udp" }[]
  createdAt: string
  composeProject: string | null     // docker compose project, when started by compose
}
type ContainerStats = { id: string; name: string; cpuPercent: number; memoryUsed: number; memoryLimit: number }

type Location = {
  id: string                        // "home", "usb-sdb1", "net-3f2a"
  name: string
  kind: "home" | "external" | "network"
  path: string                      // virtual path, "/home"
  total: number | null; used: number | null
  ejectable: boolean
}

type FileEntry = {
  name: string
  path: string                      // virtual
  kind: "dir" | "file"
  size: number                      // dirs: 0
  modified: string
  mime: string | null               // guessed from extension
  version: string                   // changes with the file, even if size and time stay the same
  hasThumbnail: boolean             // true for images/videos the server can thumbnail
  childCount: number | null         // dirs only; null in list/search/recent results (not counted there) or if unreadable
}

type TrashItem = { id: string; name: string; originalPath: string; kind: "dir" | "file"; size: number; deletedAt: string }

type BlockDevice = {
  id: string; devPath: string       // "/dev/sdb1"
  label: string | null; model: string | null
  fsType: string | null; size: number
  mountpoint: string | null; removable: boolean
  locationId: string | null         // set when mounted & exposed in Files
}

type NetworkShare = {
  id: string; name: string
  kind: "smb" | "nfs"
  host: string; share: string       // smb: share name; nfs: export path
  username: string | null           // password never returned
  mounted: boolean
  locationId: string | null
}
```

---

## Endpoints

### Health & setup
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/health` | | `{ ok: true, version: string }` |
| GET | `/api/setup/status` | | `{ needsSetup: boolean; setupCodeRequired: boolean; wallpaper: Wallpaper \| null }` (public: lets login/onboarding show the active wallpaper) |
| POST | `/api/setup` | `{ language, displayName, username, password, deviceName, setupCode }` | `AuthenticatedUser` + cookie. `403` for a missing or incorrect code and `409 already_setup` after setup. Password ≥ 8 chars. |

The one-time setup code is required while `setupCodeRequired` is true, including from loopback. Read it from the installer output or from `data_dir/setup-token` on the server. Setup and login each allow five attempts per minute per client bucket. IPv6 buckets use a /64 prefix. Requests over the limit get `429 rate_limited`.

### Auth & account
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/auth/login` | `{ username, password }` | `AuthenticatedUser` + cookie, `401` for invalid credentials or `503 auth_busy` while the Argon2 verification slots are full |
| POST | `/api/auth/logout` | | 204, revokes the session and its sockets |
| GET | `/api/auth/me` | | `AuthenticatedUser` |
| PATCH | `/api/account` | `{ displayName? }` | `User` |
| POST | `/api/account/password` | `{ current, new }` | 204, invalidates other sessions and closes existing sockets. `403 wrong_password` for an incorrect current password |
| POST | `/api/account/avatar` | multipart `file` (image ≤ 5 MB) | `User` |
| GET | `/api/account/avatar/:file` | | avatar image with cookie-only access |

### System
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/system/info` | | `SystemInfo` |
| PATCH | `/api/system/device` | `{ deviceName }` | `SystemInfo` |
| GET | `/api/system/usage` | | `Usage` |
| GET | `/api/system/usage/history?range=1h\|24h\|7d` | | `UsageHistory` (default `1h`, invalid range → `400 invalid_input`) |
| WS | `/api/system/usage/stream` | | server pushes `Usage` JSON every 2 s |
| POST | `/api/system/restart` | | 202 |
| POST | `/api/system/shutdown` | | 202 |
| GET | `/api/system/logs?lines=200` | | `{ lines: string[] }` (journal of hublo.service) |
| GET | `/api/system/update?force=false` | | `{ currentVersion, latest: { version, url, notes, publishedAt } \| null, available, installable, state: "idle" \| "running" \| "failed" }`; the GitHub lookup is cached for 1 h (30 s with `force`); 502 `update_check_failed` |
| POST | `/api/system/update` | | 202, starts `hublo-update.service`; 409 when up to date, 501 when the host cannot update itself |

History averages samples from the live collector within UTC-aligned buckets. The server
keeps minute averages for 48 hours and 15-minute rollups for 8 days, then serves at
most 289 points in ascending time order. Empty buckets are omitted and
`gpuPercent` is `null` in a bucket with no GPU readings. An empty history returns
`available: true` and `points: []` while the collector gathers data. If history
storage is unavailable, the endpoint returns `available: false` and `points: []`.

### Settings & wallpapers
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/settings` | | `Settings` |
| PATCH | `/api/settings` | `Partial<Settings>` | `Settings` |
| GET | `/api/wallpapers` | | `Wallpaper[]` |
| POST | `/api/wallpapers` | multipart `file` (jpg/png/webp ≤ 20 MB) | `Wallpaper` (accent extracted server-side) |
| DELETE | `/api/wallpapers/:id` | | 204 (builtin → 403) |
| GET | `/wallpapers/:file` | | static image (no auth, so login screen can show it) |

Defaults: `language: "tr"`, first builtin wallpaper, `widgets: ["cpu","memory","storage","network"]`, `fontScale: 1`, `highContrast: false`, `temperatureUnit: "c"`, `appIconSize: "medium"`, `appSpacing: "normal"`.

### Apps
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/apps` | | `App[]` sorted by `sortOrder` |
| POST | `/api/apps` | `Omit<App, "id"\|"sortOrder"\|"createdAt">` | `App` |
| PATCH | `/api/apps/:id` | `Partial<…same>` | `App` |
| DELETE | `/api/apps/:id` | | 204 |
| PUT | `/api/apps/order` | `{ ids: string[] }` | 204 |
| GET | `/api/apps/status` | | `AppStatus[]` (server checks every 30 s in background; cached) |
| POST | `/api/apps/:id/check` | | `AppStatus` (checks now) |
| POST | `/api/apps/icons` | multipart `file` (png/webp/jpg ≤ 2 MB) | `{ url: string }`, or `400` for SVG and other unsupported uploads |
| GET | `/app-icons/:file` | | static |

Health check: `GET` with 5 s timeout, invalid TLS certs accepted, redirects followed; status `< 500` = up.

### Docker
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/docker/status` | | `{ available: boolean; version: string \| null; error: string \| null }` |
| GET | `/api/docker/containers` | | `Container[]` (all, incl. stopped). `ports` lists a port published on both IPv4 and IPv6 once, published ports first |
| POST | `/api/docker/containers/:id/start` \| `/stop` \| `/restart` | | 204 |
| GET | `/api/docker/updates[?force=true]` | | `{ checkedAt: string \| null; checking: boolean; items: { name: string; status: "available" \| "current" \| "unknown"; job: null \| { state: "running"; step: "queued" \| "pulling" \| "recreating" } \| { state: "failed"; error: "pull_failed" \| "rolled_back" \| "recreate_failed" \| "not_updatable" \| "docker_unavailable" \| "inspect_failed" } }[] }`. Cached for 6 h (10 min after a failed check); `force=true` rechecks at most every 5 min. The Docker daemon asks the registry, so private registries use the daemon's credentials. `unknown` means a local build, an image pinned by digest or ID, or an unreachable registry. |
| POST | `/api/docker/containers/:id/update` | | `202`. Pulls the image again and, if it changed, recreates the container with the same settings (ports, binds, anonymous volumes, networks and aliases, labels incl. Compose labels, restart policy). Runs in the background, one container at a time; progress is in `/docker/updates`. The old container is restored if the new one fails to start. `409` while that container is already updating. |
| GET | `/api/docker/stats` | | `ContainerStats[]` (running only) |
| WS | `/api/docker/containers/:id/logs?tail=200` | | server pushes text frames, one log line each (stdout+stderr, timestamps) |

When Docker is unreachable, list endpoints return `503 docker_unavailable`.

### Files
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/api/files/locations` | | `Location[]` |
| GET | `/api/files/list?path=&showHidden=false` | | `{ path: string; entries: FileEntry[] }` (dirs first, then name, natural sort) |
| GET | `/api/files/stat?path=` | | `FileEntry` |
| GET | `/api/files/raw?path=&download=0\|1` | | file bytes with **HTTP Range support** and `ETag` (`304` on a matching `If-None-Match`), sandbox and attachment rules below |
| GET | `/api/files/thumbnail?path=&size=256` | | `image/webp`; cached on disk under data dir; `404` if not thumbnailable. Carries an `ETag`; with `&v=<FileEntry.version>` the browser may keep it for 7 days without asking |
| GET | `/api/files/zip?paths=a&paths=b[&check=1]` | | streamed ZIP download of directories and files, or `413 zip_limit` / `503 zip_busy`; `check=1` only runs the checks and answers 204 |
| POST | `/api/files/upload?path=<dir>` | multipart, one or more `file` parts; filename may include sub-paths (`a/b.txt`) for folder upload | `FileEntry[]`; name collision → `name (1).ext` |
| POST | `/api/files/mkdir` | `{ path }` (full virtual path of new dir) | `FileEntry` |
| POST | `/api/files/rename` | `{ path, newName }` | `FileEntry` |
| POST | `/api/files/move` | `{ paths: string[], destination: string }` | 204 |
| POST | `/api/files/copy` | `{ paths: string[], destination: string }` | 204 |
| POST | `/api/files/trash` | `{ paths: string[] }` | 204. Moves into `<dataDir>/trash`, or into `<location>/.hublo-trash` for items on another filesystem so that nothing is copied |
| GET | `/api/files/trash` | | `TrashItem[]` |
| POST | `/api/files/trash/restore` | `{ ids: string[] }` | 204 |
| DELETE | `/api/files/trash` | `{ ids?: string[] }` (omit = empty all) | 204 |
| GET | `/api/files/search?q=&path=/home&limit=200&showHidden=false` | | `FileEntry[]` (case-insensitive name match, recursive). Stops when the client disconnects |
| GET | `/api/files/recents` | | `FileEntry[]` (last 50 opened/uploaded via Hublo) |
| GET | `/api/files/favorites` | | `string[]` (virtual dir paths) |
| PUT | `/api/files/favorites` | `{ paths: string[] }` | 204 |
| PUT | `/api/files/content` | `{ path, content }` (text, ≤ 5 MB) | `FileEntry` |

Raw responses permit inline raster images, audio, video, plain text, and PDFs. Text and structured markup are served as `text/plain; charset=utf-8`. Markup such as HTML, SVG, and RSS, other formats outside the inline list, and any request with `download=1` get attachment disposition. The raw sandbox allows same-origin media reloads for inline audio and video tabs while keeping scripts disabled. Inline PDFs use `default-src 'none'; object-src 'self'; frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` so they can load in Hublo's preview iframe.

ZIP downloads check their uncompressed size and entry count before streaming. Formats that are compressed already (photos, video, music, archives) are stored without deflating them again. Defaults are 10 GiB, 10,000 entries, and two concurrent archives. An archive may include up to 256 selected top-level paths.

Uploads stage to disk and publish after reading the multipart request. The configured `max_upload_bytes` limits the whole request, including multipart overhead, and defaults to 10 GiB. There is a 256-file limit per request. Either limit returns `413 upload_limit`. A transfer stalled for 30 seconds returns `408 upload_timeout`.

### Storage (external drives & network shares)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/storage/health[?force=true]` | | `{ available: boolean; reason: "not_installed" \| "helper_missing" \| "permission_denied" \| "failed" \| null; status: "unknown" \| "ok" \| "warning" \| "critical"; checkedAt: string \| null; disks: DiskHealth[] }`. SMART status of every physical disk (`sd*`, `vd*`, `nvme*`, `mmcblk*`), read through `sudo /usr/lib/hublo/hublo-smart <device>`. `DiskHealth` = `{ id, devPath, model, size, kind: "hdd"\|"ssd"\|"nvme"\|"unknown", status, findings: { code, severity, value }[], temperatureC, powerOnHours, percentageUsed, reallocatedSectors, pendingSectors, checkedAt, stale, error: "standby"\|"unsupported"\|"failed"\|null }`. Sleeping drives are not woken: their last reading is returned with `stale: true`. Cached 10 min (1 min while unavailable); `force=true` rereads at most every 30 s. |
| GET | `/api/storage/devices` | | `BlockDevice[]` (partitions with a filesystem; system/root disks marked non-removable and not mountable) |
| POST | `/api/storage/devices/:id/mount` | | `BlockDevice` (via udisks2) |
| POST | `/api/storage/devices/:id/unmount` | | `BlockDevice` |
| POST | `/api/storage/devices/:id/eject` | | 204 (unmount + power off) |
| GET | `/api/storage/shares` | | `NetworkShare[]` |
| POST | `/api/storage/shares` | `{ name, kind, host, share, username?, password? }` | `NetworkShare` (saved + mounted) |
| PATCH | `/api/storage/shares/:id` | partial of above | `NetworkShare`, or `400 share_password_required` when changing the host/share of an SMB connection that uses a stored password |
| POST | `/api/storage/shares/:id/mount` \| `/unmount` | | `NetworkShare` |
| DELETE | `/api/storage/shares/:id` | | 204 (unmounts first) |

Mounted devices and shares appear automatically in `/api/files/locations`.

### Terminal
| Method | Path | Notes |
|---|---|---|
| WS | `/api/terminal?cols=120&rows=32` | Spawns login shell of the service user in a PTY. Client → server: JSON text frames `{ "type": "input", "data": string }` or `{ "type": "resize", "cols": number, "rows": number }`. Server → client: **binary** frames with raw PTY output. Socket close kills the shell process group and the active foreground process group. |

---

## Configuration (`/etc/hublo/config.toml`, env `HUBLO_CONFIG` overrides path)

```toml
listen = "0.0.0.0:8420"
data_dir = "/var/lib/hublo"
mdns_name = "hublo"                  # single DNS label, advertised as hublo.local
allowed_hosts = []                   # e.g. ["hub.example.net"]
trusted_proxies = []                 # peer IPs or CIDR blocks, e.g. ["127.0.0.1", "10.0.0.0/8"]

[[locations]]
id = "home"
name = "Home"
path = "/srv/hublo"

[files]
max_upload_bytes = 10737418240
max_zip_bytes = 10737418240
max_zip_entries = 10000
max_concurrent_zips = 2

[mounts]
network_root = "/mnt/hublo/net"
mount_helper = "/usr/lib/hublo/hublo-mount"

[smart]
helper = "/usr/lib/hublo/hublo-smart"
```

A reverse proxy must preserve the public `Host` header and forward WebSocket upgrade headers. Add proxy domains to `allowed_hosts`. Enable forwarded headers by listing the connecting proxy IP (or a CIDR block) in `trusted_proxies`. Hublo walks `X-Forwarded-For` from right to left past trusted addresses and uses the first untrusted address as the client. A trusted proxy must append the actual connecting address or replace the header. It must set or clear `X-Forwarded-Proto` to reflect the original scheme. The proxy's exact `https` value enables Secure cookies and requires HTTPS WebSocket origins.

With no explicit `HUBLO_CONFIG`, `HUBLO_DEV=1` uses `./dev-data/` for `data_dir` and `./dev-data/files` as the `home` location, listens on `127.0.0.1:8420`, and serves the frontend from Vite (`web/` runs on 5173 with proxy `/api`, `/wallpapers`, `/app-icons` → 8420, WebSockets enabled). Set `HUBLO_CONFIG` together with `HUBLO_DEV=1` to use a temporary configuration for local testing.
