import type { Terminal } from '@xterm/xterm';
import {
  ApiError,
  ApiErrorPayload,
  App,
  AppCreatePayload,
  AppStatus,
  AppUpdatePayload,
  BlockDevice,
  DiskHealthReport,
  Container,
  ContainerStats,
  ImageUpdates,
  DockerStatus,
  FileEntry,
  FileListResponse,
  Location,
  NetworkShare,
  NetworkShareCreatePayload,
  Settings,
  SetupPayload,
  SystemInfo,
  TrashItem,
  UpdateInfo,
  Usage,
  UsageHistory,
  UsageHistoryRange,
  User,
  Wallpaper,
} from './types';
let mock: typeof import('./mock') | undefined;

const SESSION_STORAGE = import.meta.env.VITE_MOCK === '1' ? 'hublo.mock-session-key' : 'hublo.session-key';

// Read-only key for URLs which the browser loads itself (images, video, downloads).
const MEDIA_STORAGE = `${SESSION_STORAGE}.media`;

type Keys = { sessionKey: string; mediaKey: string };

function storeKeys({ sessionKey: key, mediaKey }: Keys) {
  localStorage.setItem(SESSION_STORAGE, key);
  localStorage.setItem(MEDIA_STORAGE, mediaKey);
}

function mediaParam() {
  return `&mk=${localStorage.getItem(MEDIA_STORAGE) ?? ''}`;
}

export async function initializeApi() {
  if (import.meta.env.VITE_MOCK === '1') {
    mock = await import('./mock');
    if (mock.initialSessionKey) localStorage.setItem(SESSION_STORAGE, mock.initialSessionKey);
  }
}

function sessionKey() {
  return localStorage.getItem(SESSION_STORAGE);
}

/** Without a stored key every authenticated call is a guaranteed 401. */
export function hasSessionKey() {
  return Boolean(sessionKey());
}

function clearSession(key: string | null, notify: boolean) {
  if (key !== sessionKey()) return;
  localStorage.removeItem(SESSION_STORAGE);
  localStorage.removeItem(MEDIA_STORAGE);
  if (notify) unauthorizedHandler?.();
}

async function authenticate(response: Promise<User & Keys>): Promise<User> {
  const { sessionKey: key, mediaKey, ...user } = await response;
  storeKeys({ sessionKey: key, mediaKey });
  return user;
}

export function demoInfo() {
  return mock?.demoInfo();
}

export function connectMockTerminal(term: Terminal) {
  return mock?.connectTerminal(term);
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  opts?: { skipAuthRedirect?: boolean; signal?: AbortSignal },
): Promise<T> {
  const key = sessionKey();
  if (mock) {
    try {
      return await mock.mockRequest<T>(method, path, body, key);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && path !== '/auth/login') {
        clearSession(key, !opts?.skipAuthRedirect);
      }
      throw err;
    }
  }

  const headers: Record<string, string> = {};
  if (key) headers['X-Hublo-Key'] = key;
  if (MUTATING.has(method.toUpperCase())) {
    headers['X-Hublo'] = '1';
  }

  let fetchBody: BodyInit | undefined;
  if (body instanceof FormData) {
    fetchBody = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    fetchBody = JSON.stringify(body);
  }

  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'include',
    headers,
    body: fetchBody,
    signal: opts?.signal,
  });

  if (res.status === 401 && path !== '/auth/login') {
    clearSession(key, !opts?.skipAuthRedirect);
  }

  if (res.status === 204 || res.status === 202) {
    return undefined as T;
  }

  if (!res.ok) {
    let code = 'internal';
    let message = res.statusText || 'Request failed';
    try {
      const data = (await res.json()) as Partial<ApiErrorPayload>;
      if (data.error) {
        code = data.error.code || code;
        message = data.error.message || message;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(res.status, code, message);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

// Matches MAX_UPLOAD_FILES on the server.
const UPLOAD_BATCH = 256;

export async function uploadFilesWithProgress(
  dirPath: string,
  files: File[],
  onProgress?: (percent: number) => void,
): Promise<FileEntry[]> {
  if (mock) {
    return mock.mockUploadFiles(dirPath, files, onProgress);
  }

  const total = files.reduce((sum, f) => sum + f.size, 0) || 1;
  const uploaded: FileEntry[] = [];
  let sent = 0;
  for (let start = 0; start < files.length; start += UPLOAD_BATCH) {
    const batch = files.slice(start, start + UPLOAD_BATCH);
    const size = batch.reduce((sum, f) => sum + f.size, 0);
    uploaded.push(
      ...(await uploadBatch(dirPath, batch, (fraction) => {
        onProgress?.(Math.round(((sent + fraction * size) / total) * 100));
      })),
    );
    sent += size;
  }
  return uploaded;
}

function uploadBatch(
  dirPath: string,
  files: File[],
  onProgress: (fraction: number) => void,
): Promise<FileEntry[]> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const f of files) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
      fd.append('file', f, rel || f.name);
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/files/upload?path=${encodeURIComponent(dirPath)}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Hublo', '1');
    const key = sessionKey();
    if (key) xhr.setRequestHeader('X-Hublo-Key', key);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded / ev.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status === 401) {
        clearSession(key, true);
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as FileEntry[]);
        } catch {
          resolve([]);
        }
      } else {
        let code = 'internal';
        let message = 'Upload failed';
        try {
          const parsed = JSON.parse(xhr.responseText) as Partial<ApiErrorPayload>;
          if (parsed.error) {
            code = parsed.error.code;
            message = parsed.error.message;
          }
        } catch {
          // ignore
        }
        reject(new ApiError(xhr.status, code, message));
      }
    };

    xhr.onerror = () => reject(new ApiError(0, 'internal', 'Network error during upload'));
    xhr.send(fd);
  });
}

export function getFileRawUrl(path: string, download = false): string {
  if (mock) {
    return mock.getMockFileRawUrl(path) || '#';
  }
  return `/api/files/raw?path=${encodeURIComponent(path)}&download=${download ? 1 : 0}${mediaParam()}`;
}

/** With a `version`, which must change with the file, the browser keeps the image without asking again. */
export function getFileThumbnailUrl(path: string, version?: string, size = 256): string | null {
  if (mock) {
    return mock.getMockThumbnailUrl(path);
  }
  return `/api/files/thumbnail?path=${encodeURIComponent(path)}&size=${size}${version ? `&v=${encodeURIComponent(version)}` : ''}${mediaParam()}`;
}

function zipPath(paths: string[]): string {
  return `/files/zip?${paths.map((p) => `paths=${encodeURIComponent(p)}`).join('&')}`;
}

export async function fetchFileText(path: string): Promise<{ text: string; editable: boolean }> {
  if (mock) {
    return { text: mock.getMockFileText(path), editable: true };
  }
  const key = sessionKey();
  const headers = new Headers();
  if (key) headers.set('X-Hublo-Key', key);
  const res = await fetch(getFileRawUrl(path, false), { credentials: 'include', headers });
  if (res.status === 401) clearSession(key, true);
  if (!res.ok) throw new ApiError(res.status, 'internal', 'Could not read file');
  const bytes = await res.arrayBuffer();
  // Saving writes UTF-8, so another encoding would be destroyed. Keep a BOM if there is one.
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), editable: true };
  } catch {
    return { text: new TextDecoder().decode(bytes), editable: false };
  }
}

export function triggerFileDownload(path: string, filename: string) {
  if (mock) {
    const text = mock.getMockFileText(path);
    const blob = new Blob([text], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const a = document.createElement('a');
  a.href = getFileRawUrl(path, true);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Rejects with the server's reason when the selection cannot be zipped. */
export async function triggerZipDownload(paths: string[]): Promise<void> {
  if (mock) {
    const manifest = `Hublo Mock ZIP Manifest\nFiles:\n${paths.join('\n')}\n`;
    const blob = new Blob([manifest], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hublo-files.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  await request<void>('GET', `${zipPath(paths)}&check=1`);
  // A link with `download` never replaces the app, even if the request fails after all.
  const a = document.createElement('a');
  a.href = `/api${zipPath(paths)}${mediaParam()}`;
  a.download = 'hublo-files.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function openSocket(apiPath: string): WebSocket | null {
  const key = sessionKey();
  if (!key) return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(`${proto}//${window.location.host}/api${apiPath}`, ['hublo', `hublo-key.${key}`]);
}

export function connectReconnectingWs(
  apiPath: string,
  handlers: {
    onOpen?: () => void;
    onClose?: () => void;
    onMessage: (ev: MessageEvent) => void;
    binaryType?: BinaryType;
    /** Treat a normal (1000) close from the server as the end of the stream. */
    endOnNormalClose?: boolean;
  },
): { close: () => void; send: (data: string) => void } {
  let closed = false;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const connect = () => {
    if (closed) return;
    ws = openSocket(apiPath);
    if (!ws) return;
    if (handlers.binaryType) ws.binaryType = handlers.binaryType;

    ws.onopen = () => {
      attempt = 0;
      handlers.onOpen?.();
    };
    ws.onmessage = handlers.onMessage;
    ws.onclose = (ev) => {
      handlers.onClose?.();
      if (handlers.endOnNormalClose && ev.code === 1000) closed = true;
      if (!closed) {
        const wait = Math.min(8000, 800 * Math.pow(1.6, attempt++));
        timer = setTimeout(connect, wait);
      }
    };
    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return {
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    },
    send: (data: string) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    },
  };
}

export function subscribeUsageStream(onUsage: (usage: Usage) => void): () => void {
  if (mock) return mock.subscribeUsage(onUsage);

  const conn = connectReconnectingWs('/system/usage/stream', {
    onMessage: (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Usage;
        onUsage(parsed);
      } catch {
        // ignore malformed frame
      }
    },
  });
  return () => conn.close();
}

export function subscribeContainerLogs(
  containerId: string,
  onLine: (line: string) => void,
  onStatus?: (connected: boolean) => void,
): () => void {
  if (mock) return mock.subscribeLogs(containerId, onLine, onStatus);

  const conn = connectReconnectingWs(`/docker/containers/${encodeURIComponent(containerId)}/logs?tail=200`, {
    onOpen: () => onStatus?.(true),
    onClose: () => onStatus?.(false),
    onMessage: (ev) => onLine(String(ev.data)),
    endOnNormalClose: true,
  });
  return () => conn.close();
}

export const api = {
  // Health & setup
  health: () => request<{ ok: true; version: string }>('GET', '/health', undefined, { skipAuthRedirect: true }),
  setupStatus: () => request<{ needsSetup: boolean; setupCodeRequired: boolean; wallpaper: Wallpaper | null }>('GET', '/setup/status', undefined, { skipAuthRedirect: true }),
  setup: (payload: SetupPayload) => authenticate(request('POST', '/setup', payload, { skipAuthRedirect: true })),

  // Auth & account
  login: (username: string, password: string) =>
    authenticate(request('POST', '/auth/login', { username, password }, { skipAuthRedirect: true })),
  logout: async () => {
    const key = sessionKey();
    await request<void>('POST', '/auth/logout');
    clearSession(key, false);
  },
  me: async () => {
    const { username, displayName, avatarUrl, mediaKey } = await request<User & Keys>(
      'GET', '/auth/me', undefined, { skipAuthRedirect: true },
    );
    if (mediaKey) localStorage.setItem(MEDIA_STORAGE, mediaKey);
    return { username, displayName, avatarUrl };
  },
  updateAccount: (payload: { displayName?: string }) => request<User>('PATCH', '/account', payload),
  changePassword: (current: string, nextPassword: string) =>
    request<void>('POST', '/account/password', { current, new: nextPassword }),
  uploadAvatar: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<User>('POST', '/account/avatar', fd);
  },

  // System
  systemInfo: () => request<SystemInfo>('GET', '/system/info'),
  updateDeviceName: (deviceName: string) => request<SystemInfo>('PATCH', '/system/device', { deviceName }),
  systemUsage: () => request<Usage>('GET', '/system/usage'),
  systemUsageHistory: (range: UsageHistoryRange) =>
    request<UsageHistory>('GET', `/system/usage/history?range=${range}`),
  restartSystem: () => request<void>('POST', '/system/restart'),
  shutdownSystem: () => request<void>('POST', '/system/shutdown'),
  systemLogs: (lines = 200) => request<{ lines: string[] }>('GET', `/system/logs?lines=${lines}`),

  updateInfo: (force = false) => request<UpdateInfo>('GET', `/system/update${force ? '?force=true' : ''}`),
  installUpdate: () => request<void>('POST', '/system/update'),

  // Settings & wallpapers
  settings: () => request<Settings>('GET', '/settings'),
  updateSettings: (patch: Partial<Settings>) => request<Settings>('PATCH', '/settings', patch),
  wallpapers: () => request<Wallpaper[]>('GET', '/wallpapers', undefined, { skipAuthRedirect: true }),
  uploadWallpaper: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<Wallpaper>('POST', '/wallpapers', fd);
  },
  deleteWallpaper: (id: string) => request<void>('DELETE', `/wallpapers/${encodeURIComponent(id)}`),

  // Apps
  apps: () => request<App[]>('GET', '/apps'),
  createApp: (payload: AppCreatePayload) => request<App>('POST', '/apps', payload),
  updateApp: (id: string, payload: AppUpdatePayload) =>
    request<App>('PATCH', `/apps/${encodeURIComponent(id)}`, payload),
  deleteApp: (id: string) => request<void>('DELETE', `/apps/${encodeURIComponent(id)}`),
  reorderApps: (ids: string[]) => request<void>('PUT', '/apps/order', { ids }),
  appsStatus: () => request<AppStatus[]>('GET', '/apps/status'),
  checkAppStatus: (id: string) => request<AppStatus>('POST', `/apps/${encodeURIComponent(id)}/check`),
  uploadAppIcon: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ url: string }>('POST', '/apps/icons', fd);
  },

  // Docker
  dockerStatus: () => request<DockerStatus>('GET', '/docker/status'),
  dockerContainers: () => request<Container[]>('GET', '/docker/containers'),
  dockerStats: () => request<ContainerStats[]>('GET', '/docker/stats'),
  dockerUpdates: (force = false) =>
    request<ImageUpdates>('GET', `/docker/updates${force ? '?force=true' : ''}`),
  dockerUpdateContainer: (id: string) =>
    request<void>('POST', `/docker/containers/${encodeURIComponent(id)}/update`),
  dockerContainerAction: (id: string, action: 'start' | 'stop' | 'restart') =>
    request<void>('POST', `/docker/containers/${encodeURIComponent(id)}/${action}`),

  // Files
  fileLocations: () => request<Location[]>('GET', '/files/locations'),
  fileList: (path: string, showHidden = false) =>
    request<FileListResponse>('GET', `/files/list?path=${encodeURIComponent(path)}&showHidden=${showHidden}`),
  fileStat: (path: string) => request<FileEntry>('GET', `/files/stat?path=${encodeURIComponent(path)}`),
  fileMkdir: (path: string) => request<FileEntry>('POST', '/files/mkdir', { path }),
  fileRename: (path: string, newName: string) => request<FileEntry>('POST', '/files/rename', { path, newName }),
  fileMove: (paths: string[], destination: string) =>
    request<void>('POST', '/files/move', { paths, destination }),
  fileCopy: (paths: string[], destination: string) =>
    request<void>('POST', '/files/copy', { paths, destination }),
  fileTrash: (paths: string[]) => request<void>('POST', '/files/trash', { paths }),
  fileTrashList: () => request<TrashItem[]>('GET', '/files/trash'),
  fileTrashRestore: (ids: string[]) => request<void>('POST', '/files/trash/restore', { ids }),
  fileTrashDelete: (ids?: string[]) =>
    request<void>('DELETE', '/files/trash', ids ? { ids } : {}),
  fileSearch: (
    q: string,
    path = '/home',
    { signal, limit = 200, showHidden = false }: { signal?: AbortSignal; limit?: number; showHidden?: boolean } = {},
  ) =>
    request<FileEntry[]>(
      'GET',
      `/files/search?q=${encodeURIComponent(q)}&path=${encodeURIComponent(path)}&limit=${limit}&showHidden=${showHidden}`,
      undefined,
      { signal },
    ),
  fileRecents: () => request<FileEntry[]>('GET', '/files/recents'),
  fileFavorites: () => request<string[]>('GET', '/files/favorites'),
  fileSetFavorites: (paths: string[]) => request<void>('PUT', '/files/favorites', { paths }),
  fileSaveContent: (path: string, content: string) =>
    request<FileEntry>('PUT', '/files/content', { path, content }),

  // Storage
  diskHealth: (force = false) =>
    request<DiskHealthReport>('GET', `/storage/health${force ? '?force=true' : ''}`),
  storageDevices: () => request<BlockDevice[]>('GET', '/storage/devices'),
  mountDevice: (id: string) => request<BlockDevice>('POST', `/storage/devices/${encodeURIComponent(id)}/mount`),
  unmountDevice: (id: string) => request<BlockDevice>('POST', `/storage/devices/${encodeURIComponent(id)}/unmount`),
  ejectDevice: (id: string) => request<void>('POST', `/storage/devices/${encodeURIComponent(id)}/eject`),
  storageShares: () => request<NetworkShare[]>('GET', '/storage/shares'),
  createShare: (payload: NetworkShareCreatePayload) => request<NetworkShare>('POST', '/storage/shares', payload),
  updateShare: (id: string, payload: Partial<NetworkShareCreatePayload>) =>
    request<NetworkShare>('PATCH', `/storage/shares/${encodeURIComponent(id)}`, payload),
  mountShare: (id: string) => request<NetworkShare>('POST', `/storage/shares/${encodeURIComponent(id)}/mount`),
  unmountShare: (id: string) => request<NetworkShare>('POST', `/storage/shares/${encodeURIComponent(id)}/unmount`),
  deleteShare: (id: string) => request<void>('DELETE', `/storage/shares/${encodeURIComponent(id)}`),
};
