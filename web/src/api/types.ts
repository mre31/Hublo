export type ApiErrorCode =
  | 'wrong_password'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid_input'
  | 'conflict'
  | 'already_setup'
  | 'docker_unavailable'
  | 'unsupported'
  | 'internal'
  | string;

export type ApiErrorPayload = {
  error: {
    code: ApiErrorCode;
    message: string;
  };
};

export class ApiError extends Error {
  status: number;
  code: ApiErrorCode;

  constructor(status: number, code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export type User = {
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

export type SystemInfo = {
  deviceName: string;
  hostname: string;
  os: string;
  kernel: string;
  hubloVersion: string;
  cpuModel: string;
  cpuThreads: number;
  memoryTotal: number;
  localIps: string[];
  uptimeSecs: number;
};

export type DiskUsage = {
  mountpoint: string;
  device: string;
  filesystem: string;
  used: number;
  total: number;
};

export type NetworkInterface = {
  name: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  rxTotalBytes: number;
  txTotalBytes: number;
  addresses: string[];
  mac: string | null;
};

export type Usage = {
  ts: string;
  cpu: {
    percent: number;
    threads: number;
    temperatureC: number | null;
  };
  memory: {
    used: number;
    total: number;
    /** Swap files and partitions on a disk; null when none is active. */
    swap: null | { used: number; total: number };
    /** Compressed swap in RAM. `used` is the size before compression, `ramUsed` after. */
    zram: null | { used: number; total: number; ramUsed: number | null };
  };
  storage: {
    used: number;
    total: number;
    disks: DiskUsage[];
  };
  network: {
    rxBytesPerSec: number;
    txBytesPerSec: number;
    interfaces: NetworkInterface[];
  };
  gpu: null | {
    name: string;
    percent: number;
    memoryUsed: number | null;
    memoryTotal: number | null;
  };
};

export type UsageHistoryRange = '1h' | '24h' | '7d';

export type UsageHistoryPoint = {
  ts: string;
  cpuPercent: number;
  memoryUsed: number;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  gpuPercent: number | null;
};

export type UsageHistory = {
  available: boolean;
  start: string;
  end: string;
  bucketSecs: number;
  points: UsageHistoryPoint[];
};

export type WidgetId =
  | 'cpu'
  | 'memory'
  | 'storage'
  | 'network'
  | 'clock'
  | 'apps-status';

export type UpdateInfo = {
  currentVersion: string;
  latest: { version: string; url: string; notes: string; publishedAt: string | null } | null;
  available: boolean;
  installable: boolean;
  state: 'idle' | 'running' | 'failed';
};

export type Settings = {
  language: 'tr' | 'en';
  wallpaper: string;
  widgets: WidgetId[];
  fontScale: 1 | 1.125 | 1.25;
  highContrast: boolean;
  temperatureUnit: 'c' | 'f';
  appIconSize: 'small' | 'medium' | 'large';
  appSpacing: 'tight' | 'normal' | 'wide';
};

export type Wallpaper = {
  id: string;
  name: string;
  url: string;
  thumbUrl: string;
  accent: string;
  builtin: boolean;
};

export type AppIcon =
  | { kind: 'url'; value: string }
  | { kind: 'upload'; value: string }
  | { kind: 'dashboard'; value: string }
  | { kind: 'letter'; value: string };

export type App = {
  id: string;
  name: string;
  url: string;
  icon: AppIcon;
  category: string | null;
  description: string | null;
  sortOrder: number;
  healthCheck: boolean;
  healthUrl: string | null;
  containerId: string | null;
  createdAt: string;
};

export type AppCreatePayload = Omit<App, 'id' | 'sortOrder' | 'createdAt'>;
export type AppUpdatePayload = Partial<AppCreatePayload>;

export type AppStatus = {
  id: string;
  status: 'up' | 'down' | 'unknown';
  latencyMs: number | null;
  httpStatus: number | null;
  checkedAt: string | null;
};

export type ContainerPort = {
  private: number;
  public: number | null;
  protocol: 'tcp' | 'udp';
};

export type Container = {
  id: string;
  name: string;
  image: string;
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead';
  status: string;
  ports: ContainerPort[];
  createdAt: string;
  composeProject?: string | null;
};

export type ContainerStats = {
  id: string;
  name: string;
  cpuPercent: number;
  memoryUsed: number;
  memoryLimit: number;
};

export type ImageUpdateJob =
  | { state: 'running'; step: 'queued' | 'pulling' | 'recreating'; error: null }
  | { state: 'failed'; step: null; error: string };

export type ImageUpdateItem = {
  name: string;
  /** 'unknown' covers local builds, digest-pinned images and registries that did not answer. */
  status: 'available' | 'current' | 'unknown';
  job: ImageUpdateJob | null;
};

export type ImageUpdates = {
  checkedAt: string | null;
  checking: boolean;
  items: ImageUpdateItem[];
};

export type DockerStatus = {
  available: boolean;
  version: string | null;
  error: string | null;
};

export type Location = {
  id: string;
  name: string;
  kind: 'home' | 'external' | 'network';
  path: string;
  total: number | null;
  used: number | null;
  ejectable: boolean;
};

export type FileEntry = {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size: number;
  modified: string;
  /** Changes whenever the file does, even if size and time stay the same. The mock omits it. */
  version?: string;
  mime: string | null;
  hasThumbnail: boolean;
  childCount: number | null;
};

export type FileListResponse = {
  path: string;
  entries: FileEntry[];
};

export type TrashItem = {
  id: string;
  name: string;
  originalPath: string;
  kind: 'dir' | 'file';
  size: number;
  deletedAt: string;
};

export type HealthStatus = 'unknown' | 'ok' | 'warning' | 'critical';

export type DiskFinding = {
  code: string;
  severity: HealthStatus;
  value: number | null;
};

export type DiskHealth = {
  id: string;
  devPath: string;
  model: string | null;
  size: number;
  kind: 'hdd' | 'ssd' | 'nvme' | 'unknown';
  status: HealthStatus;
  findings: DiskFinding[];
  temperatureC: number | null;
  powerOnHours: number | null;
  percentageUsed: number | null;
  reallocatedSectors: number | null;
  pendingSectors: number | null;
  checkedAt: string | null;
  /** Shown from an earlier reading because the drive is asleep. */
  stale: boolean;
  error: 'standby' | 'unsupported' | 'failed' | null;
};

export type DiskHealthReport = {
  available: boolean;
  reason: 'not_installed' | 'helper_missing' | 'permission_denied' | 'failed' | null;
  status: HealthStatus;
  checkedAt: string | null;
  disks: DiskHealth[];
};

export type BlockDevice = {
  id: string;
  devPath: string;
  label: string | null;
  model: string | null;
  fsType: string | null;
  size: number;
  mountpoint: string | null;
  removable: boolean;
  locationId: string | null;
};

export type NetworkShare = {
  id: string;
  name: string;
  kind: 'smb' | 'nfs';
  host: string;
  share: string;
  username: string | null;
  mounted: boolean;
  locationId: string | null;
};

export type NetworkShareCreatePayload = {
  name: string;
  kind: 'smb' | 'nfs';
  host: string;
  share: string;
  username?: string | null;
  password?: string | null;
};

export type SetupPayload = {
  setupCode?: string;
  language: 'tr' | 'en';
  displayName: string;
  username: string;
  password: string;
  deviceName: string;
};
