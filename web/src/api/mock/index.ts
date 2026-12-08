import { ApiError } from '../types';
import { mockDb } from './store';

const delay = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

export async function mockRequest<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  await delay(40);
  const url = new URL(path, 'http://mock.local');
  const pathname = url.pathname;
  const sp = url.searchParams;

  // Health & setup (unauthenticated)
  if (method === 'GET' && pathname === '/health') {
    return { ok: true, version: mockDb.systemInfo.hubloVersion } as T;
  }
  if (method === 'GET' && pathname === '/setup/status') {
    return { needsSetup: mockDb.needsSetup, wallpaper: mockDb.wallpapers.find((w) => w.id === mockDb.settings.wallpaper) ?? mockDb.wallpapers[0] ?? null } as T;
  }
  if (method === 'POST' && pathname === '/setup') {
    if (!mockDb.needsSetup) {
      throw new ApiError(409, 'already_setup', 'Already configured');
    }
    const payload = body as Parameters<typeof mockDb.setup>[0];
    if (!payload.password || payload.password.length < 8) {
      throw new ApiError(400, 'invalid_input', 'Password must be at least 8 characters');
    }
    return mockDb.setup(payload) as T;
  }
  if (method === 'POST' && pathname === '/auth/login') {
    const { username, password } = body as { username: string; password: string };
    if (username.trim().toLowerCase() !== mockDb.user.username.toLowerCase() || password !== mockDb.password) {
      throw new ApiError(401, 'unauthorized', 'Invalid credentials');
    }
    mockDb.loggedIn = true;
    return { ...mockDb.user } as T;
  }
  if (method === 'GET' && pathname === '/wallpapers') {
    return [...mockDb.wallpapers] as T;
  }

  // Auth gate for everything else
  if (!mockDb.loggedIn) {
    throw new ApiError(401, 'unauthorized', 'Authentication required');
  }

  // Auth & account
  if (method === 'POST' && pathname === '/auth/logout') {
    mockDb.loggedIn = false;
    return undefined as T;
  }
  if (method === 'GET' && pathname === '/auth/me') {
    return { ...mockDb.user } as T;
  }
  if (method === 'PATCH' && pathname === '/account') {
    const { displayName } = body as { displayName?: string };
    if (displayName && displayName.trim()) {
      mockDb.user.displayName = displayName.trim();
    }
    return { ...mockDb.user } as T;
  }
  if (method === 'POST' && pathname === '/account/password') {
    const { current, new: nextPw } = body as { current: string; new: string };
    if (current !== mockDb.password) {
      throw new ApiError(400, 'invalid_input', 'Current password is incorrect');
    }
    if (!nextPw || nextPw.length < 8) {
      throw new ApiError(400, 'invalid_input', 'Password must be at least 8 characters');
    }
    mockDb.password = nextPw;
    return undefined as T;
  }
  if (method === 'POST' && pathname === '/account/avatar') {
    const fd = body as FormData;
    const file = fd.get('file') as File | null;
    if (file) {
      mockDb.user.avatarUrl = URL.createObjectURL(file);
    }
    return { ...mockDb.user } as T;
  }

  // System
  if (method === 'GET' && pathname === '/system/info') {
    return { ...mockDb.systemInfo } as T;
  }
  if (method === 'PATCH' && pathname === '/system/device') {
    const { deviceName } = body as { deviceName: string };
    if (deviceName?.trim()) {
      mockDb.systemInfo.deviceName = deviceName.trim();
    }
    return { ...mockDb.systemInfo } as T;
  }
  if (method === 'GET' && pathname === '/system/usage') {
    return mockDb.getUsage() as T;
  }
  if (method === 'POST' && (pathname === '/system/restart' || pathname === '/system/shutdown')) {
    return undefined as T;
  }
  if (method === 'GET' && pathname === '/system/logs') {
    const lines = [
      'Dec 09 01:12:04 hublo-home systemd[1]: Started Hublo Home Server UI.',
      'Dec 09 01:12:04 hublo-home hublo[1042]: INFO hublo::server: listening on 0.0.0.0:8420',
      'Dec 09 01:12:05 hublo-home hublo[1042]: INFO hublo::docker: connected to Docker 27.4.1 (8 containers)',
      'Dec 09 01:12:05 hublo-home hublo[1042]: INFO hublo::mounts: mounted location home -> /srv/hublo',
      'Dec 09 01:12:06 hublo-home hublo[1042]: INFO hublo::health: app health poller started (30s interval)',
      'Dec 09 01:24:11 hublo-home hublo[1042]: INFO hublo::files: thumbnail cache hit ratio 94.2%',
      'Dec 09 01:31:40 hublo-home hublo[1042]: WARN hublo::health: app "Plex" check failed (connection refused)',
      'Dec 09 01:35:02 hublo-home hublo[1042]: INFO hublo::ws: client subscribed to /api/system/usage/stream',
    ];
    return { lines } as T;
  }

  // Settings & Wallpapers
  if (method === 'GET' && pathname === '/settings') {
    return { ...mockDb.settings } as T;
  }
  if (method === 'PATCH' && pathname === '/settings') {
    mockDb.settings = { ...mockDb.settings, ...(body as Partial<typeof mockDb.settings>) };
    return { ...mockDb.settings } as T;
  }
  if (method === 'POST' && pathname === '/wallpapers') {
    const fd = body as FormData;
    const file = fd.get('file') as File | null;
    if (!file) throw new ApiError(400, 'invalid_input', 'No file');
    const urlObj = URL.createObjectURL(file);
    const wp = {
      id: `custom-${Date.now()}`,
      name: file.name.replace(/\.[^.]+$/, ''),
      url: urlObj,
      thumbUrl: urlObj,
      accent: '#8b6df7',
      builtin: false,
    };
    mockDb.wallpapers.push(wp);
    return wp as T;
  }
  if (method === 'DELETE' && pathname.startsWith('/wallpapers/')) {
    const id = pathname.slice('/wallpapers/'.length);
    const found = mockDb.wallpapers.find((w) => w.id === id);
    if (!found) throw new ApiError(404, 'not_found', 'Wallpaper not found');
    if (found.builtin) throw new ApiError(403, 'forbidden', 'Cannot delete built-in wallpaper');
    mockDb.wallpapers = mockDb.wallpapers.filter((w) => w.id !== id);
    if (mockDb.settings.wallpaper === id) {
      mockDb.settings.wallpaper = mockDb.wallpapers[0].id;
    }
    return undefined as T;
  }

  // Apps
  if (method === 'GET' && pathname === '/apps') {
    return [...mockDb.apps].sort((a, b) => a.sortOrder - b.sortOrder) as T;
  }
  if (method === 'POST' && pathname === '/apps') {
    return mockDb.createApp(body as Parameters<typeof mockDb.createApp>[0]) as T;
  }
  if (method === 'PUT' && pathname === '/apps/order') {
    const { ids } = body as { ids: string[] };
    mockDb.reorderApps(ids);
    return undefined as T;
  }
  if (method === 'GET' && pathname === '/apps/status') {
    return Object.values(mockDb.appStatuses) as T;
  }
  if (method === 'POST' && pathname === '/apps/icons') {
    const fd = body as FormData;
    const file = fd.get('file') as File | null;
    if (!file) throw new ApiError(400, 'invalid_input', 'No icon file');
    return { url: URL.createObjectURL(file) } as T;
  }
  if (method === 'POST' && pathname.startsWith('/apps/') && pathname.endsWith('/check')) {
    const id = pathname.slice('/apps/'.length, -'/check'.length);
    const next = {
      id,
      status: 'up' as const,
      latencyMs: Math.round(6 + Math.random() * 28),
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
    };
    mockDb.appStatuses[id] = next;
    return next as T;
  }
  if (method === 'PATCH' && pathname.startsWith('/apps/')) {
    const id = pathname.slice('/apps/'.length);
    return mockDb.updateApp(id, body as Parameters<typeof mockDb.updateApp>[1]) as T;
  }
  if (method === 'DELETE' && pathname.startsWith('/apps/')) {
    const id = pathname.slice('/apps/'.length);
    mockDb.deleteApp(id);
    return undefined as T;
  }

  // Docker
  if (method === 'GET' && pathname === '/docker/status') {
    return { ...mockDb.dockerStatus } as T;
  }
  if (method === 'GET' && pathname === '/docker/containers') {
    if (!mockDb.dockerStatus.available) {
      throw new ApiError(503, 'docker_unavailable', 'Docker daemon unavailable');
    }
    return mockDb.containers.map((c) => ({ ...c })) as T;
  }
  if (method === 'GET' && pathname === '/docker/stats') {
    if (!mockDb.dockerStatus.available) {
      throw new ApiError(503, 'docker_unavailable', 'Docker daemon unavailable');
    }
    return mockDb.getContainerStats() as T;
  }
  if (method === 'POST' && pathname.startsWith('/docker/containers/')) {
    const rest = pathname.slice('/docker/containers/'.length);
    const [id, action] = rest.split('/');
    const c = mockDb.containers.find((x) => x.id === id || x.name === id);
    if (!c) throw new ApiError(404, 'not_found', 'Container not found');
    if (action === 'start') {
      c.state = 'running';
      c.status = 'Up 1 second';
    } else if (action === 'stop') {
      c.state = 'exited';
      c.status = 'Exited (0) just now';
    } else if (action === 'restart') {
      c.state = 'running';
      c.status = 'Up 1 second';
    }
    return undefined as T;
  }

  // Files
  if (method === 'GET' && pathname === '/files/locations') {
    return mockDb.getLocations() as T;
  }
  if (method === 'GET' && pathname === '/files/list') {
    const p = sp.get('path') || '/home';
    const showHidden = sp.get('showHidden') === 'true';
    return mockDb.listDir(p, showHidden) as T;
  }
  if (method === 'GET' && pathname === '/files/stat') {
    const p = sp.get('path') || '';
    const node = mockDb.files.get(p);
    if (!node) throw new ApiError(404, 'not_found', 'File not found');
    return { ...node.entry } as T;
  }
  if (method === 'POST' && pathname === '/files/mkdir') {
    const { path: p } = body as { path: string };
    return mockDb.mkdir(p) as T;
  }
  if (method === 'POST' && pathname === '/files/rename') {
    const { path: p, newName } = body as { path: string; newName: string };
    return mockDb.rename(p, newName) as T;
  }
  if (method === 'POST' && pathname === '/files/move') {
    const { paths, destination } = body as { paths: string[]; destination: string };
    mockDb.moveOrCopy(paths, destination, 'move');
    return undefined as T;
  }
  if (method === 'POST' && pathname === '/files/copy') {
    const { paths, destination } = body as { paths: string[]; destination: string };
    mockDb.moveOrCopy(paths, destination, 'copy');
    return undefined as T;
  }
  if (method === 'POST' && pathname === '/files/trash') {
    const { paths } = body as { paths: string[] };
    mockDb.trashPaths(paths);
    return undefined as T;
  }
  if (method === 'GET' && pathname === '/files/trash') {
    return mockDb.trash.map(({ nodeSnapshot: _s, ...item }) => item) as T;
  }
  if (method === 'POST' && pathname === '/files/trash/restore') {
    const { ids } = body as { ids: string[] };
    mockDb.restoreTrash(ids);
    return undefined as T;
  }
  if (method === 'DELETE' && pathname === '/files/trash') {
    const ids = (body as { ids?: string[] } | undefined)?.ids;
    mockDb.deleteTrash(ids);
    return undefined as T;
  }
  if (method === 'GET' && pathname === '/files/search') {
    const q = sp.get('q') || '';
    const p = sp.get('path') || '/home';
    const limit = Number(sp.get('limit') || 200);
    return mockDb.searchFiles(q, p, limit) as T;
  }
  if (method === 'GET' && pathname === '/files/recents') {
    return mockDb.getRecents() as T;
  }
  if (method === 'GET' && pathname === '/files/favorites') {
    return [...mockDb.favorites] as T;
  }
  if (method === 'PUT' && pathname === '/files/favorites') {
    const { paths } = body as { paths: string[] };
    mockDb.favorites = [...paths];
    return undefined as T;
  }
  if (method === 'PUT' && pathname === '/files/content') {
    const { path: p, content } = body as { path: string; content: string };
    const node = mockDb.files.get(p);
    if (!node) throw new ApiError(404, 'not_found', 'File not found');
    node.content = content;
    node.entry.size = new Blob([content]).size;
    node.entry.modified = new Date().toISOString();
    return { ...node.entry } as T;
  }

  // Storage
  if (method === 'GET' && pathname === '/storage/devices') {
    return mockDb.blockDevices.map((d) => ({ ...d })) as T;
  }
  if (method === 'POST' && pathname.startsWith('/storage/devices/')) {
    const [id, action] = pathname.slice('/storage/devices/'.length).split('/');
    const dev = mockDb.blockDevices.find((d) => d.id === id);
    if (!dev) throw new ApiError(404, 'not_found', 'Device not found');
    if (action === 'mount') {
      dev.mountpoint = `/run/media/hublo/${dev.id}`;
      dev.locationId = dev.id;
      if (!mockDb.files.has(`/${dev.id}`)) {
        mockDb.files.set(`/${dev.id}`, {
          entry: {
            name: dev.label || dev.devPath,
            path: `/${dev.id}`,
            kind: 'dir',
            size: 0,
            modified: new Date().toISOString(),
            mime: null,
            hasThumbnail: false,
            childCount: 0,
          },
        });
      }
      return { ...dev } as T;
    }
    if (action === 'unmount') {
      dev.mountpoint = null;
      dev.locationId = null;
      return { ...dev } as T;
    }
    if (action === 'eject') {
      dev.mountpoint = null;
      dev.locationId = null;
      return undefined as T;
    }
  }
  if (method === 'GET' && pathname === '/storage/shares') {
    return mockDb.networkShares.map((s) => ({ ...s })) as T;
  }
  if (method === 'POST' && pathname === '/storage/shares') {
    return mockDb.createShare(body as Parameters<typeof mockDb.createShare>[0]) as T;
  }
  if (method === 'PATCH' && pathname.startsWith('/storage/shares/')) {
    const id = pathname.slice('/storage/shares/'.length);
    const share = mockDb.networkShares.find((s) => s.id === id);
    if (!share) throw new ApiError(404, 'not_found', 'Share not found');
    Object.assign(share, body);
    return { ...share } as T;
  }
  if (method === 'POST' && pathname.startsWith('/storage/shares/')) {
    const [id, action] = pathname.slice('/storage/shares/'.length).split('/');
    const share = mockDb.networkShares.find((s) => s.id === id);
    if (!share) throw new ApiError(404, 'not_found', 'Share not found');
    if (action === 'mount') {
      share.mounted = true;
      share.locationId = share.id;
    } else if (action === 'unmount') {
      share.mounted = false;
      share.locationId = null;
    }
    return { ...share } as T;
  }
  if (method === 'DELETE' && pathname.startsWith('/storage/shares/')) {
    const id = pathname.slice('/storage/shares/'.length);
    mockDb.networkShares = mockDb.networkShares.filter((s) => s.id !== id);
    return undefined as T;
  }

  throw new ApiError(404, 'not_found', `Mock route not implemented: ${method} ${pathname}`);
}

export function getMockThumbnailUrl(path: string): string | null {
  const node = mockDb.files.get(path);
  return node?.thumbDataUrl ?? null;
}

export function getMockFileText(path: string): string {
  const node = mockDb.files.get(path);
  return node?.content ?? `// Sample preview for ${path}\n`;
}

export function getMockFileRawUrl(path: string): string | null {
  const node = mockDb.files.get(path);
  return node?.blobUrl ?? node?.thumbDataUrl ?? null;
}

export async function mockUploadFiles(
  dirPath: string,
  files: File[],
  onProgress?: (percent: number) => void,
) {
  for (let pct = 15; pct <= 90; pct += 25) {
    onProgress?.(pct);
    await delay(110);
  }
  const res = mockDb.uploadFiles(dirPath, files);
  onProgress?.(100);
  return res;
}
