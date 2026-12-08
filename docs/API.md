# Hublo API Contract (v1)

This file is the single source of truth between `server/` (Rust) and `web/` (React).
Any change must be made here first.

## Conventions

- Base path: `/api`. JSON bodies, `camelCase` field names (serde `rename_all = "camelCase"`).
- Timestamps: ISO 8601 UTC strings (`"2026-12-09T10:00:00Z"`). Sizes: bytes as integers. Durations: seconds.
- Auth: HttpOnly, `SameSite=Lax` cookie `hublo_session`. Every endpoint except `/api/setup/*`, `/api/auth/login` and `GET /api/health` returns `401` without a valid session. WebSockets authenticate with the same cookie.
- State-changing requests (`POST/PUT/PATCH/DELETE`) must carry header `X-Hublo: 1` (simple CSRF guard). Server rejects with `403` otherwise.
- Errors: HTTP status + body
  ```ts
  type ApiError = { error: { code: string; message: string } }
  // codes: "unauthorized" | "forbidden" | "not_found" | "invalid_input" | "conflict"
  //        | "already_setup" | "docker_unavailable" | "unsupported" | "internal"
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
  memory: { used: number; total: number }
  storage: { used: number; total: number }        // sum of real (non-virtual) mounted filesystems, deduped by device
  network: { rxBytesPerSec: number; txBytesPerSec: number }
  gpu: null | { name: string; percent: number; memoryUsed: number | null; memoryTotal: number | null }
}

type Settings = {
  language: "tr" | "en"
  wallpaper: string                 // wallpaper id
  widgets: WidgetId[]               // ordered, max 4 shown on desktop
  fontScale: 1 | 1.125 | 1.25
  highContrast: boolean
  temperatureUnit: "c" | "f"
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
  hasThumbnail: boolean             // true for images/videos the server can thumbnail
  childCount: number | null         // dirs only, may be null if unreadable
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
| GET | `/api/setup/status` | | `{ needsSetup: boolean; wallpaper: Wallpaper \| null }` (public: lets login/onboarding show the active wallpaper) |
| POST | `/api/setup` | `{ language, displayName, username, password, deviceName }` | `User` (+ session cookie). `409 already_setup` if done. Password ≥ 8 chars. |

### Auth & account
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/auth/login` | `{ username, password }` | `User` + cookie; `401` on failure (rate limited: 5/min/IP) |
| POST | `/api/auth/logout` | | 204 |
| GET | `/api/auth/me` | | `User` |
| PATCH | `/api/account` | `{ displayName? }` | `User` |
| POST | `/api/account/password` | `{ current, new }` | 204; invalidates other sessions |
| POST | `/api/account/avatar` | multipart `file` (image ≤ 5 MB) | `User` |

### System
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/system/info` | | `SystemInfo` |
| PATCH | `/api/system/device` | `{ deviceName }` | `SystemInfo` |
| GET | `/api/system/usage` | | `Usage` |
| WS | `/api/system/usage/stream` | | server pushes `Usage` JSON every 2 s |
| POST | `/api/system/restart` | | 202 |
| POST | `/api/system/shutdown` | | 202 |
| GET | `/api/system/logs?lines=200` | | `{ lines: string[] }` (journal of hublo.service) |

### Settings & wallpapers
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/settings` | | `Settings` |
| PATCH | `/api/settings` | `Partial<Settings>` | `Settings` |
| GET | `/api/wallpapers` | | `Wallpaper[]` |
| POST | `/api/wallpapers` | multipart `file` (jpg/png/webp ≤ 20 MB) | `Wallpaper` (accent extracted server-side) |
| DELETE | `/api/wallpapers/:id` | | 204 (builtin → 403) |
| GET | `/wallpapers/:file` | | static image (no auth, so login screen can show it) |

Defaults: `language: "tr"`, first builtin wallpaper, `widgets: ["cpu","memory","storage","network"]`, `fontScale: 1`, `highContrast: false`, `temperatureUnit: "c"`.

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
| POST | `/api/apps/icons` | multipart `file` (png/svg/webp/jpg ≤ 2 MB) | `{ url: string }` |
| GET | `/app-icons/:file` | | static |

Health check: `GET` with 5 s timeout, invalid TLS certs accepted, redirects followed; status `< 500` = up.

### Docker
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/docker/status` | | `{ available: boolean; version: string \| null; error: string \| null }` |
| GET | `/api/docker/containers` | | `Container[]` (all, incl. stopped) |
| POST | `/api/docker/containers/:id/start` \| `/stop` \| `/restart` | | 204 |
| GET | `/api/docker/stats` | | `ContainerStats[]` (running only) |
| WS | `/api/docker/containers/:id/logs?tail=200` | | server pushes text frames, one log line each (stdout+stderr, timestamps) |

When Docker is unreachable, list endpoints return `503 docker_unavailable`.

### Files
| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/api/files/locations` | | `Location[]` |
| GET | `/api/files/list?path=&showHidden=false` | | `{ path: string; entries: FileEntry[] }` (dirs first, then name, natural sort) |
| GET | `/api/files/stat?path=` | | `FileEntry` |
| GET | `/api/files/raw?path=&download=0\|1` | | file bytes, correct `Content-Type`, **HTTP Range support**; `download=1` sets attachment disposition |
| GET | `/api/files/thumbnail?path=&size=256` | | `image/webp`; cached on disk under data dir; `404` if not thumbnailable |
| GET | `/api/files/zip?paths=a&paths=b` | | streamed zip download of dirs/files |
| POST | `/api/files/upload?path=<dir>` | multipart, one or more `file` parts; filename may include sub-paths (`a/b.txt`) for folder upload | `FileEntry[]`; name collision → `name (1).ext` |
| POST | `/api/files/mkdir` | `{ path }` (full virtual path of new dir) | `FileEntry` |
| POST | `/api/files/rename` | `{ path, newName }` | `FileEntry` |
| POST | `/api/files/move` | `{ paths: string[], destination: string }` | 204 |
| POST | `/api/files/copy` | `{ paths: string[], destination: string }` | 204 |
| POST | `/api/files/trash` | `{ paths: string[] }` | 204 (moves into `<dataDir>/trash`) |
| GET | `/api/files/trash` | | `TrashItem[]` |
| POST | `/api/files/trash/restore` | `{ ids: string[] }` | 204 |
| DELETE | `/api/files/trash` | `{ ids?: string[] }` (omit = empty all) | 204 |
| GET | `/api/files/search?q=&path=/home&limit=200` | | `FileEntry[]` (case-insensitive name match, recursive) |
| GET | `/api/files/recents` | | `FileEntry[]` (last 50 opened/uploaded via Hublo) |
| GET | `/api/files/favorites` | | `string[]` (virtual dir paths) |
| PUT | `/api/files/favorites` | `{ paths: string[] }` | 204 |
| PUT | `/api/files/content` | `{ path, content }` (text, ≤ 5 MB) | `FileEntry` |

Upload limit: configurable, default 10 GB per file, streamed to disk (never buffered fully in memory).

### Storage (external drives & network shares)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/storage/devices` | | `BlockDevice[]` (partitions with a filesystem; system/root disks marked non-removable and not mountable) |
| POST | `/api/storage/devices/:id/mount` | | `BlockDevice` (via udisks2) |
| POST | `/api/storage/devices/:id/unmount` | | `BlockDevice` |
| POST | `/api/storage/devices/:id/eject` | | 204 (unmount + power off) |
| GET | `/api/storage/shares` | | `NetworkShare[]` |
| POST | `/api/storage/shares` | `{ name, kind, host, share, username?, password? }` | `NetworkShare` (saved + mounted) |
| PATCH | `/api/storage/shares/:id` | partial of above | `NetworkShare` |
| POST | `/api/storage/shares/:id/mount` \| `/unmount` | | `NetworkShare` |
| DELETE | `/api/storage/shares/:id` | | 204 (unmounts first) |

Mounted devices and shares appear automatically in `/api/files/locations`.

### Terminal
| Method | Path | Notes |
|---|---|---|
| WS | `/api/terminal?cols=120&rows=32` | Spawns login shell of the service user in a PTY. Client → server: JSON text frames `{ "type": "input", "data": string }` or `{ "type": "resize", "cols": number, "rows": number }`. Server → client: **binary** frames with raw PTY output. Socket close kills the process. |

---

## Configuration (`/etc/hublo/config.toml`, env `HUBLO_CONFIG` overrides path)

```toml
listen = "0.0.0.0:8420"
data_dir = "/var/lib/hublo"            # db, thumbnails, trash, uploads (wallpapers, icons, avatar)

[[locations]]
id = "home"
name = "Home"
path = "/srv/hublo"

[files]
max_upload_bytes = 10737418240

[mounts]
network_root = "/mnt/hublo/net"
mount_helper = "/usr/lib/hublo/hublo-mount"
```

Development: `HUBLO_DEV=1` uses `./dev-data/` for `data_dir` and `./dev-data/files` as the `home` location, listens on `127.0.0.1:8420`, and serves the frontend from Vite (`web/` runs on 5173 with proxy `/api`, `/wallpapers`, `/app-icons` → 8420, ws enabled).
