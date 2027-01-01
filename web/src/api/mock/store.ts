import {
  ApiError,
  App,
  AppCreatePayload,
  AppStatus,
  AppUpdatePayload,
  BlockDevice,
  DiskHealthReport,
  Container,
  ImageUpdates,
  ContainerStats,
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
  Usage,
  UsageHistory,
  UsageHistoryRange,
  User,
  Wallpaper,
} from '../types';

type MockFileNode = {
  entry: FileEntry;
  content?: string;
  blobUrl?: string;
  thumbDataUrl?: string;
};

function makeSvgThumb(bg1: string, bg2: string, motif: 'sunset' | 'portrait' | 'mountain' | 'lake' | 'city'): string {
  let shapes = '';
  if (motif === 'sunset') {
    shapes = `
      <circle cx="140" cy="88" r="28" fill="#ffd28e" opacity="0.92"/>
      <path d="M0 120 Q70 95 140 112 T256 105 L256 180 L0 180 Z" fill="#18121f" opacity="0.9"/>
      <path d="M0 142 Q90 122 180 138 T256 132 L256 180 L0 180 Z" fill="#0d0a12"/>
    `;
  } else if (motif === 'portrait') {
    shapes = `
      <circle cx="128" cy="76" r="34" fill="#d4d8e2" opacity="0.88"/>
      <path d="M62 180 C66 132 190 132 194 180 Z" fill="#b4bac8" opacity="0.85"/>
    `;
  } else if (motif === 'mountain') {
    shapes = `
      <polygon points="10,180 95,62 175,180" fill="#23374d"/>
      <polygon points="95,62 122,102 88,96 76,110" fill="#e6f0fa" opacity="0.85"/>
      <polygon points="110,180 188,82 260,180" fill="#182738"/>
    `;
  } else if (motif === 'lake') {
    shapes = `
      <rect y="112" width="256" height="68" fill="#102536" opacity="0.8"/>
      <ellipse cx="128" cy="144" rx="84" ry="8" fill="#6fd4ff" opacity="0.22"/>
      <polygon points="20,112 96,46 172,112" fill="#1e3c3c"/>
    `;
  } else {
    shapes = `
      <rect x="26" y="74" width="32" height="106" rx="3" fill="#182234"/>
      <rect x="72" y="48" width="42" height="132" rx="3" fill="#1d2b44"/>
      <rect x="130" y="64" width="36" height="116" rx="3" fill="#162033"/>
      <rect x="180" y="38" width="46" height="142" rx="3" fill="#1f2f4d"/>
      <circle cx="88" cy="68" r="3" fill="#ffd97d"/><circle cx="100" cy="84" r="3" fill="#ffd97d"/>
      <circle cx="196" cy="58" r="3" fill="#ffd97d"/><circle cx="212" cy="76" r="3" fill="#ffd97d"/>
    `;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="256" height="180" fill="url(#g)"/>${shapes}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function makeAvatarSvg(initials: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3c8ce7"/><stop offset="100%" stop-color="#00eaff"/></linearGradient></defs><rect width="128" height="128" rx="64" fill="url(#a)"/><text x="64" y="76" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-weight="700" font-size="44" fill="white">${initials}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const nowIso = () => new Date().toISOString();

class MockDatabase {
  needsSetup = import.meta.env.VITE_MOCK_SETUP === '1';
  loggedIn = !this.needsSetup;
  sessionKey: string = this.loggedIn ? this.issueSession() : '';
  sharePasswords = new Map<string, string>();

  issueSession(): string {
    this.loggedIn = true;
    this.sessionKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    return this.sessionKey;
  }

  user: User = {
    username: 'emre',
    displayName: 'Emre',
    avatarUrl: makeAvatarSvg('EM'),
  };

  password = 'password123';

  systemInfo: SystemInfo = {
    deviceName: "Emre's Hublo",
    hostname: 'hublo-home',
    os: 'Fedora Linux 44',
    kernel: '6.14.2-200.fc44.x86_64',
    hubloVersion: '0.2.0',
    cpuModel: 'AMD Ryzen 7 7840HS',
    cpuThreads: 16,
    memoryTotal: 32 * 1024 ** 3,
    localIps: ['192.168.1.24'],
    uptimeSecs: 41 * 86400 + 6 * 3600 + 22 * 60,
  };

  settings: Settings = {
    language: navigator.language.toLowerCase().startsWith('tr') ? 'tr' : 'en',
    wallpaper: 'forest',
    widgets: ['cpu', 'memory', 'storage', 'network'],
    fontScale: 1,
    highContrast: false,
    temperatureUnit: 'c',
    appIconSize: 'medium',
    appSpacing: 'normal',
  };

  wallpapers: Wallpaper[] = [
    {
      id: 'forest',
      name: 'Forest',
      url: '/mock-wallpapers/forest.jpg',
      thumbUrl: '/mock-wallpapers/forest.jpg',
      accent: '#5fbf3a',
      builtin: true,
    },
    {
      id: 'dunes',
      name: 'Dunes',
      url: '/mock-wallpapers/dunes.jpg',
      thumbUrl: '/mock-wallpapers/dunes.jpg',
      accent: '#e8692c',
      builtin: true,
    },
    {
      id: 'fjord',
      name: 'Fjord',
      url: '/mock-wallpapers/fjord.jpg',
      thumbUrl: '/mock-wallpapers/fjord.jpg',
      accent: '#4f9cf5',
      builtin: true,
    },
    {
      id: 'aurora',
      name: 'Aurora',
      url: '/mock-wallpapers/aurora.jpg',
      thumbUrl: '/mock-wallpapers/aurora.jpg',
      accent: '#9b6cf0',
      builtin: true,
    },
    {
      id: 'sakura',
      name: 'Sakura',
      url: '/mock-wallpapers/sakura.jpg',
      thumbUrl: '/mock-wallpapers/sakura.jpg',
      accent: '#ec5f9b',
      builtin: true,
    },
    {
      id: 'lagoon',
      name: 'Lagoon',
      url: '/mock-wallpapers/lagoon.jpg',
      thumbUrl: '/mock-wallpapers/lagoon.jpg',
      accent: '#1fb5bd',
      builtin: true,
    },
    {
      id: 'autumn',
      name: 'Autumn',
      url: '/mock-wallpapers/autumn.jpg',
      thumbUrl: '/mock-wallpapers/autumn.jpg',
      accent: '#e09a1f',
      builtin: true,
    },
    {
      id: 'canyon',
      name: 'Canyon',
      url: '/mock-wallpapers/canyon.jpg',
      thumbUrl: '/mock-wallpapers/canyon.jpg',
      accent: '#e5484d',
      builtin: true,
    },
  ];

  apps: App[] = [
    {
      id: 'app-jellyfin',
      name: 'Jellyfin',
      url: 'http://192.168.1.24:8096',
      icon: { kind: 'dashboard', value: 'jellyfin' },
      category: 'Media',
      description: 'Personal media server for movies, TV and music',
      sortOrder: 0,
      healthCheck: true,
      healthUrl: null,
      containerId: 'jellyfin',
      createdAt: '2026-10-12T08:00:00Z',
    },
    {
      id: 'app-immich',
      name: 'Immich',
      url: 'http://192.168.1.24:2283',
      icon: { kind: 'dashboard', value: 'immich' },
      category: 'Photos',
      description: 'High-performance self-hosted photo & video backup',
      sortOrder: 1,
      healthCheck: true,
      healthUrl: null,
      containerId: 'immich-server',
      createdAt: '2026-10-12T08:05:00Z',
    },
    {
      id: 'app-home-assistant',
      name: 'Home Assistant',
      url: 'http://192.168.1.24:8123',
      icon: { kind: 'dashboard', value: 'home-assistant' },
      category: 'Automation',
      description: 'Open-source smart home automation hub',
      sortOrder: 2,
      healthCheck: true,
      healthUrl: null,
      containerId: 'home-assistant',
      createdAt: '2026-10-14T11:20:00Z',
    },
    {
      id: 'app-nextcloud',
      name: 'Nextcloud',
      url: 'http://192.168.1.24:8080',
      icon: { kind: 'dashboard', value: 'nextcloud' },
      category: 'Productivity',
      description: 'Private cloud storage, calendar and contacts',
      sortOrder: 3,
      healthCheck: true,
      healthUrl: null,
      containerId: 'nextcloud',
      createdAt: '2026-10-15T09:10:00Z',
    },
    {
      id: 'app-pihole',
      name: 'Pi-hole',
      url: 'http://192.168.1.24:8053/admin',
      icon: { kind: 'dashboard', value: 'pi-hole' },
      category: 'Network',
      description: 'Network-wide ad & tracker DNS sinkhole',
      sortOrder: 4,
      healthCheck: true,
      healthUrl: null,
      containerId: 'pihole',
      createdAt: '2026-10-18T14:30:00Z',
    },
    {
      id: 'app-vaultwarden',
      name: 'Vaultwarden',
      url: 'http://192.168.1.24:8222',
      icon: { kind: 'dashboard', value: 'vaultwarden' },
      category: 'Security',
      description: 'Lightweight Bitwarden-compatible password vault',
      sortOrder: 5,
      healthCheck: true,
      healthUrl: null,
      containerId: 'vaultwarden',
      createdAt: '2026-10-20T16:40:00Z',
    },
    {
      id: 'app-plex',
      name: 'Plex',
      url: 'http://192.168.1.24:32400/web',
      icon: { kind: 'dashboard', value: 'plex' },
      category: 'Media',
      description: 'Streaming library for personal media',
      sortOrder: 6,
      healthCheck: true,
      healthUrl: null,
      containerId: null,
      createdAt: '2026-10-22T18:15:00Z',
    },
    {
      id: 'app-grafana',
      name: 'Grafana',
      url: 'http://192.168.1.24:3000',
      icon: { kind: 'dashboard', value: 'grafana' },
      category: 'Monitoring',
      description: 'Dashboards and observability metrics',
      sortOrder: 7,
      healthCheck: true,
      healthUrl: null,
      containerId: 'grafana',
      createdAt: '2026-11-01T10:00:00Z',
    },
    {
      id: 'app-syncthing',
      name: 'Syncthing',
      url: 'http://192.168.1.24:8384',
      icon: { kind: 'dashboard', value: 'syncthing' },
      category: 'Files',
      description: 'Continuous peer-to-peer file synchronization',
      sortOrder: 8,
      healthCheck: true,
      healthUrl: null,
      containerId: 'syncthing',
      createdAt: '2026-11-04T12:10:00Z',
    },
    {
      id: 'app-paperless',
      name: 'Paperless',
      url: 'http://192.168.1.24:8010',
      icon: { kind: 'dashboard', value: 'paperless-ngx' },
      category: 'Productivity',
      description: 'Document management & OCR archive',
      sortOrder: 9,
      healthCheck: true,
      healthUrl: null,
      containerId: null,
      createdAt: '2026-11-09T09:50:00Z',
    },
  ];

  appStatuses: Record<string, AppStatus> = {
    'app-jellyfin': { id: 'app-jellyfin', status: 'up', latencyMs: 12, httpStatus: 200, checkedAt: nowIso() },
    'app-immich': { id: 'app-immich', status: 'up', latencyMs: 18, httpStatus: 200, checkedAt: nowIso() },
    'app-home-assistant': { id: 'app-home-assistant', status: 'up', latencyMs: 9, httpStatus: 200, checkedAt: nowIso() },
    'app-nextcloud': { id: 'app-nextcloud', status: 'up', latencyMs: 34, httpStatus: 200, checkedAt: nowIso() },
    'app-pihole': { id: 'app-pihole', status: 'up', latencyMs: 6, httpStatus: 200, checkedAt: nowIso() },
    'app-vaultwarden': { id: 'app-vaultwarden', status: 'up', latencyMs: 11, httpStatus: 200, checkedAt: nowIso() },
    'app-plex': { id: 'app-plex', status: 'down', latencyMs: null, httpStatus: null, checkedAt: nowIso() },
    'app-grafana': { id: 'app-grafana', status: 'up', latencyMs: 15, httpStatus: 200, checkedAt: nowIso() },
    'app-syncthing': { id: 'app-syncthing', status: 'up', latencyMs: 8, httpStatus: 200, checkedAt: nowIso() },
    'app-paperless': { id: 'app-paperless', status: 'unknown', latencyMs: null, httpStatus: null, checkedAt: null },
  };

  dockerStatus: DockerStatus = {
    available: true,
    version: '27.4.1',
    error: null,
  };

  /** Containers whose registry image moved on; the mock "pulls" them after a short delay. */
  outdated = new Set(['jellyfin', 'immich-server', 'media-stack-qbittorrent-1']);
  updateJobs = new Map<string, { step: 'pulling' | 'recreating'; startedAt: number }>();
  updatesCheckedAt: string | null = '2026-12-09T05:00:00Z';

  getImageUpdates(): ImageUpdates {
    const now = Date.now();
    for (const [name, job] of this.updateJobs) {
      const elapsed = now - job.startedAt;
      if (elapsed > 3500) {
        this.updateJobs.delete(name);
        this.outdated.delete(name);
      } else {
        job.step = elapsed > 2000 ? 'recreating' : 'pulling';
      }
    }
    return {
      checkedAt: this.updatesCheckedAt,
      checking: false,
      items: this.containers.map((c) => {
        const job = this.updateJobs.get(c.name);
        return {
          name: c.name,
          status: this.outdated.has(c.name) ? 'available' : 'current',
          job: job ? { state: 'running', step: job.step, error: null } : null,
        };
      }),
    };
  }

  containers: Container[] = [
    {
      id: 'c1a9f001',
      name: 'jellyfin',
      image: 'jellyfin/jellyfin:10.10',
      state: 'running',
      status: 'Up 14 days',
      ports: [{ private: 8096, public: 8096, protocol: 'tcp' }],
      createdAt: '2026-10-12T08:00:00Z',
    },
    {
      id: 'c1a9f002',
      name: 'immich-server',
      image: 'ghcr.io/immich-app/immich-server:v1.124',
      composeProject: 'immich',
      state: 'running',
      status: 'Up 14 days',
      ports: [{ private: 2283, public: 2283, protocol: 'tcp' }],
      createdAt: '2026-10-12T08:05:00Z',
    },
    {
      id: 'c1a9f003',
      name: 'home-assistant',
      image: 'ghcr.io/home-assistant/home-assistant:stable',
      state: 'running',
      status: 'Up 41 days',
      ports: [{ private: 8123, public: 8123, protocol: 'tcp' }],
      createdAt: '2026-10-14T11:20:00Z',
    },
    {
      id: 'c1a9f004',
      name: 'nextcloud',
      image: 'nextcloud:30-apache',
      state: 'running',
      status: 'Up 9 days',
      ports: [{ private: 80, public: 8080, protocol: 'tcp' }],
      createdAt: '2026-10-15T09:10:00Z',
    },
    {
      id: 'c1a9f005',
      name: 'pihole',
      image: 'pihole/pihole:2025.03',
      state: 'running',
      status: 'Up 41 days',
      ports: [
        { private: 53, public: 53, protocol: 'udp' },
        { private: 80, public: 8053, protocol: 'tcp' },
      ],
      createdAt: '2026-10-18T14:30:00Z',
    },
    {
      id: 'c1a9f006',
      name: 'vaultwarden',
      image: 'vaultwarden/server:1.33',
      state: 'running',
      status: 'Up 28 days',
      ports: [{ private: 80, public: 8222, protocol: 'tcp' }],
      createdAt: '2026-10-20T16:40:00Z',
    },
    {
      id: 'c1a9f007',
      name: 'grafana',
      image: 'grafana/grafana:11.5',
      state: 'running',
      status: 'Up 6 days',
      ports: [{ private: 3000, public: 3000, protocol: 'tcp' }],
      createdAt: '2026-11-01T10:00:00Z',
    },
    {
      id: 'c1a9f008',
      name: 'syncthing',
      image: 'lscr.io/linuxserver/syncthing:latest',
      state: 'exited',
      status: 'Exited (0) 3 hours ago',
      ports: [{ private: 8384, public: 8384, protocol: 'tcp' }],
      createdAt: '2026-11-04T12:10:00Z',
    },
    {
      id: 'c1a9f009',
      name: 'media-stack-qbittorrent-1',
      image: 'lscr.io/linuxserver/qbittorrent:latest',
      composeProject: 'media-stack',
      state: 'running',
      status: 'Up 57 seconds (health: starting)',
      ports: [
        { private: 6881, public: 6881, protocol: 'tcp' },
        { private: 6881, public: 6881, protocol: 'udp' },
        { private: 8080, public: 8080, protocol: 'tcp' },
        { private: 8999, public: 8999, protocol: 'tcp' },
        { private: 9000, public: null, protocol: 'tcp' },
      ],
      createdAt: '2026-11-06T09:00:00Z',
    },
  ];

  getDiskHealth(): DiskHealthReport {
    const base = {
      stale: false,
      error: null,
      checkedAt: new Date().toISOString(),
      reallocatedSectors: null,
      pendingSectors: null,
      percentageUsed: null,
    };
    return {
      available: true,
      reason: null,
      status: 'warning',
      checkedAt: new Date().toISOString(),
      disks: [
        {
          ...base, id: 'nvme0n1', devPath: '/dev/nvme0n1', model: 'Samsung SSD 980 PRO 1TB', size: 1000204886016,
          kind: 'nvme', status: 'ok', findings: [], temperatureC: 41, powerOnHours: 5230, percentageUsed: 6,
        },
        {
          ...base, id: 'sda', devPath: '/dev/sda', model: 'WDC WD40EFRX-68N32N0', size: 4000787030016,
          kind: 'hdd', status: 'warning', temperatureC: 38, powerOnHours: 31820, reallocatedSectors: 8, pendingSectors: 0,
          findings: [{ code: 'reallocated_sectors', severity: 'warning', value: 8 }],
        },
        {
          ...base, id: 'sdb', devPath: '/dev/sdb', model: 'Seagate Barracuda 2TB', size: 2000398934016,
          kind: 'hdd', status: 'ok', findings: [], temperatureC: 36, powerOnHours: 18000, reallocatedSectors: 0, pendingSectors: 0, stale: true,
        },
      ],
    };
  }

  blockDevices: BlockDevice[] = [
    {
      id: 'nvme0n1p2',
      devPath: '/dev/nvme0n1p2',
      label: 'Hublo System',
      model: 'Samsung 990 PRO 2TB',
      fsType: 'btrfs',
      size: 2 * 1024 ** 4,
      mountpoint: '/',
      removable: false,
      locationId: null,
    },
    {
      id: 'usb-sdb1',
      devPath: '/dev/sdb1',
      label: 'SanDisk Portable SSD',
      model: 'SanDisk Extreme Pro 2TB',
      fsType: 'ext4',
      size: 2 * 1024 ** 4,
      mountpoint: '/run/media/hublo/sandisk',
      removable: true,
      locationId: 'usb-sdb1',
    },
    {
      id: 'usb-sdc1',
      devPath: '/dev/sdc1',
      label: 'Archive Backup',
      model: 'WD Elements 4TB',
      fsType: 'exfat',
      size: 4 * 1024 ** 4,
      mountpoint: null,
      removable: true,
      locationId: null,
    },
  ];

  networkShares: NetworkShare[] = [
    {
      id: 'net-nas01',
      name: 'Synology DiskStation',
      kind: 'smb',
      host: '192.168.1.50',
      share: 'media',
      username: 'emre',
      mounted: true,
      locationId: 'net-nas01',
    },
    {
      id: 'net-nfs02',
      name: 'Proxmox Backups',
      kind: 'nfs',
      host: '192.168.1.60',
      share: '/export/backups',
      username: null,
      mounted: false,
      locationId: null,
    },
  ];

  favorites: string[] = [
    '/home/Downloads',
    '/home/Documents',
    '/home/Photos',
    '/home/Videos',
  ];

  files: Map<string, MockFileNode> = new Map();
  recents: string[] = [
    '/home/Documents/Codes.txt',
    '/home/Documents/sunset.mp4',
    '/home/Documents/Receipt.pdf',
    '/home/Photos/fjord-dawn.jpg',
  ];

  trash: (TrashItem & { nodeSnapshot: MockFileNode })[] = [
    {
      id: 'trash-1',
      name: 'old-docker-compose.yml',
      originalPath: '/home/Documents/old-docker-compose.yml',
      kind: 'file',
      size: 4320,
      deletedAt: '2026-12-07T14:18:00Z',
      nodeSnapshot: {
        entry: {
          name: 'old-docker-compose.yml',
          path: '/home/Documents/old-docker-compose.yml',
          kind: 'file',
          size: 4320,
          modified: '2026-12-06T12:00:00Z',
          mime: 'application/x-yaml',
          hasThumbnail: false,
          childCount: null,
        },
        content: 'services:\n  jellyfin:\n    image: jellyfin/jellyfin:latest\n    restart: unless-stopped\n',
      },
    },
    {
      id: 'trash-2',
      name: 'Draft Notes',
      originalPath: '/home/Documents/Draft Notes',
      kind: 'dir',
      size: 0,
      deletedAt: '2026-12-08T09:10:00Z',
      nodeSnapshot: {
        entry: {
          name: 'Draft Notes',
          path: '/home/Documents/Draft Notes',
          kind: 'dir',
          size: 0,
          modified: '2026-12-08T09:00:00Z',
          mime: null,
          hasThumbnail: false,
          childCount: 0,
        },
      },
    },
  ];

  private usageTick = 0;

  constructor() {
    this.seedFiles();
  }

  private addNode(node: MockFileNode) {
    this.files.set(node.entry.path, node);
  }

  private seedFiles() {
    const dir = (path: string, name: string, childCount = 0, modified = '2026-12-08T18:20:00Z') =>
      this.addNode({
        entry: {
          name,
          path,
          kind: 'dir',
          size: 0,
          modified,
          mime: null,
          hasThumbnail: false,
          childCount,
        },
      });

    const file = (
      path: string,
      name: string,
      size: number,
      mime: string | null,
      opts?: { hasThumbnail?: boolean; thumbDataUrl?: string; content?: string; modified?: string },
    ) =>
      this.addNode({
        entry: {
          name,
          path,
          kind: 'file',
          size,
          modified: opts?.modified ?? '2026-12-08T15:40:00Z',
          mime,
          hasThumbnail: opts?.hasThumbnail ?? false,
          childCount: null,
        },
        content: opts?.content,
        thumbDataUrl: opts?.thumbDataUrl,
      });

    // Root locations
    dir('/home', 'Home', 6);
    dir('/home/Documents', 'Documents', 22);
    dir('/home/Downloads', 'Downloads', 4);
    dir('/home/Photos', 'Photos', 5);
    dir('/home/Videos', 'Videos', 3);
    dir('/home/Music', 'Music', 3);
    dir('/home/Backups', 'Backups', 2);
    dir('/home/Apps', 'Apps', 4);
    dir('/home/.config', '.config', 1);

    // Rich Documents folder (22 items matching reference density)
    file('/home/Documents/sunset.mp4', 'sunset.mp4', 15_800_000, 'video/mp4', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#4a2f56', '#f29559', 'sunset'),
      modified: '2026-12-08T19:15:00Z',
    });
    file('/home/Documents/Codes.txt', 'Codes.txt', 12_288, 'text/plain', {
      content: `# Hublo Server Notes\n\nLAN IP: 192.168.1.24\nJellyfin: http://192.168.1.24:8096\nImmich:   http://192.168.1.24:2283\n\n# Backup cron\n0 3 * * * /usr/local/bin/restic-backup.sh\n\n# Notes\n- Check SMART status monthly\n- Verify WireGuard peer keys\n`,
      modified: '2026-12-08T16:02:00Z',
    });
    file('/home/Documents/portrait.png', 'portrait.png', 553_000, 'image/png', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#2b2f3a', '#555d6e', 'portrait'),
      modified: '2026-12-07T21:10:00Z',
    });

    const docFolders = [
      "Yosemite Trip '25",
      'Utilities',
      'Travel',
      'Research',
      'Projects',
      'Presentations',
      'Personal',
      'Music',
      'Financials',
      'Decor Ideas',
      'Budgets',
      'Backups',
    ];
    for (const f of docFolders) {
      dir(`/home/Documents/${f}`, f, Math.floor(Math.random() * 8) + 1);
    }

    file('/home/Documents/Burning Love.mp3', 'Burning Love.mp3', 6_200_000, 'audio/mpeg');
    file('/home/Documents/Archive-2026.zip', 'Archive-2026.zip', 524_000_000, 'application/zip');
    file('/home/Documents/Letter.docx', 'Letter.docx', 64_000, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    file('/home/Documents/Expenses.docx', 'Expenses.docx', 267_000, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    file('/home/Documents/Pitch Deck.pptx', 'Pitch Deck.pptx', 3_600_000, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    file('/home/Documents/Receipt.pdf', 'Receipt.pdf', 1_200_000, 'application/pdf');
    file('/home/Documents/Hamlet.epub', 'Hamlet.epub', 7_800_000, 'application/epub+zip');

    // Nested sample files
    file('/home/Documents/Projects/hublo-compose.yml', 'hublo-compose.yml', 1_840, 'application/x-yaml', {
      content: `name: homelab\nservices:\n  jellyfin:\n    image: jellyfin/jellyfin:10.10\n    ports:\n      - "8096:8096"\n  vaultwarden:\n    image: vaultwarden/server:1.33\n    ports:\n      - "8222:80"\n`,
    });
    file('/home/Documents/Projects/README.md', 'README.md', 920, 'text/markdown', {
      content: `# Homelab Stack\n\nManaged with **Hublo** on Fedora Linux 44.\n\n## Services\n- Jellyfin\n- Immich\n- Home Assistant\n- Nextcloud\n`,
    });

    // Photos
    file('/home/Photos/fjord-dawn.jpg', 'fjord-dawn.jpg', 4_250_000, 'image/jpeg', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#2c5364', '#0f2027', 'lake'),
    });
    file('/home/Photos/alpine-peak.jpg', 'alpine-peak.jpg', 3_810_000, 'image/jpeg', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#355c7d', '#6c5b7b', 'mountain'),
    });
    file('/home/Photos/night-skyline.png', 'night-skyline.png', 2_950_000, 'image/png', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#0f172a', '#312e81', 'city'),
    });
    file('/home/Photos/golden-hour.webp', 'golden-hour.webp', 1_940_000, 'image/webp', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#652c3f', '#f4a261', 'sunset'),
    });

    // Videos
    file('/home/Videos/drone-coast.mp4', 'drone-coast.mp4', 412_000_000, 'video/mp4', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#1c4e63', '#0e2836', 'lake'),
    });
    file('/home/Videos/timelapse-stars.mkv', 'timelapse-stars.mkv', 892_000_000, 'video/x-matroska', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#111827', '#3b2f63', 'mountain'),
    });

    // Music
    file('/home/Music/Midnight Drive.flac', 'Midnight Drive.flac', 38_400_000, 'audio/flac');
    file('/home/Music/Ambient Focus.mp3', 'Ambient Focus.mp3', 9_120_000, 'audio/mpeg');

    // Downloads
    file('/home/Downloads/fedora-server-44.iso', 'fedora-server-44.iso', 2_480_000_000, 'application/octet-stream');
    file('/home/Downloads/router-config.json', 'router-config.json', 8_420, 'application/json', {
      content: JSON.stringify({ lan: '192.168.1.0/24', dns: ['192.168.1.24'], dhcp: true }, null, 2),
    });

    // Backups
    file('/home/Backups/immich-db-2026-12-08.sql.gz', 'immich-db-2026-12-08.sql.gz', 184_000_000, 'application/gzip');
    file('/home/Backups/vaultwarden-2026-12-01.tar.zst', 'vaultwarden-2026-12-01.tar.zst', 12_500_000, 'application/zstd');

    // Apps data
    dir('/home/Apps/jellyfin', 'jellyfin', 2);
    dir('/home/Apps/immich', 'immich', 3);
    dir('/home/Apps/nextcloud', 'nextcloud', 4);
    file('/home/Apps/jellyfin/config.xml', 'config.xml', 2_140, 'application/xml', {
      content: `<ServerConfiguration>\n  <IsStartupWizardCompleted>true</IsStartupWizardCompleted>\n  <EnableMetrics>true</EnableMetrics>\n</ServerConfiguration>\n`,
    });

    // External drive & Network share
    dir('/usb-sdb1', 'SanDisk Portable SSD', 3);
    dir('/usb-sdb1/Camera RAW', 'Camera RAW', 2);
    file('/usb-sdb1/README.txt', 'README.txt', 420, 'text/plain', {
      content: 'SanDisk Portable SSD 2 TB — External media and raw footage.\n',
    });
    file('/usb-sdb1/Project-Render.mp4', 'Project-Render.mp4', 1_240_000_000, 'video/mp4', {
      hasThumbnail: true,
      thumbDataUrl: makeSvgThumb('#3b1f47', '#d97757', 'sunset'),
    });

    dir('/net-nas01', 'Synology DiskStation', 3);
    dir('/net-nas01/Movies', 'Movies', 12);
    dir('/net-nas01/Series', 'Series', 8);
    file('/net-nas01/catalog.json', 'catalog.json', 14_200, 'application/json', {
      content: JSON.stringify({ library: 'Synology Media', updated: '2026-12-08', items: 412 }, null, 2),
    });
  }

  getLocations(): Location[] {
    const locs: Location[] = [
      {
        id: 'home',
        name: 'Home',
        kind: 'home',
        path: '/home',
        total: 12 * 1024 ** 4,
        used: Math.round(4.47 * 1024 ** 4),
        ejectable: false,
      },
    ];
    for (const dev of this.blockDevices) {
      if (dev.locationId && dev.mountpoint) {
        locs.push({
          id: dev.locationId,
          name: dev.label || dev.devPath,
          kind: 'external',
          path: `/${dev.locationId}`,
          total: dev.size,
          used: Math.round(dev.size * 0.42),
          ejectable: dev.removable,
        });
      }
    }
    for (const share of this.networkShares) {
      if (share.mounted && share.locationId) {
        locs.push({
          id: share.locationId,
          name: share.name,
          kind: 'network',
          path: `/${share.locationId}`,
          total: 8 * 1024 ** 4,
          used: Math.round(3.1 * 1024 ** 4),
          ejectable: false,
        });
      }
    }
    return locs;
  }

  getUsage(): Usage {
    this.usageTick += 1;
    const wave = Math.sin(this.usageTick * 0.45);
    const wave2 = Math.cos(this.usageTick * 0.3);
    const cpuPct = Math.max(6, Math.min(94, Math.round((28 + wave * 14 + (Math.random() - 0.5) * 6) * 10) / 10));
    const memTotal = this.systemInfo.memoryTotal;
    const memUsed = Math.round(memTotal * (0.41 + wave2 * 0.04));
    const storageTotal = 12 * 1024 ** 4;
    const storageUsed = Math.round(4.47 * 1024 ** 4);
    const rx = Math.round(1_850_000 + Math.abs(wave) * 4_200_000 + Math.random() * 450_000);
    const tx = Math.round(620_000 + Math.abs(wave2) * 1_500_000 + Math.random() * 200_000);

    return {
      ts: nowIso(),
      cpu: {
        percent: cpuPct,
        threads: this.systemInfo.cpuThreads,
        temperatureC: Math.round(48 + cpuPct * 0.28),
      },
      memory: {
        used: memUsed,
        total: memTotal,
        swap: { used: 312 * 1024 ** 2, total: 8 * 1024 ** 3 },
        zram: {
          used: Math.round((2.6 + wave2 * 0.2) * 1024 ** 3),
          total: 16 * 1024 ** 3,
          ramUsed: Math.round((0.72 + wave2 * 0.05) * 1024 ** 3),
        },
      },
      storage: {
        used: storageUsed,
        total: storageTotal,
        disks: [
          { mountpoint: '/', device: '/dev/nvme0n1p2', filesystem: 'ext4', used: Math.round(storageUsed * 0.07), total: 1024 ** 4 },
          { mountpoint: '/mnt/data', device: '/dev/sda1', filesystem: 'btrfs', used: Math.round(storageUsed * 0.93), total: storageTotal - 1024 ** 4 },
        ],
      },
      network: {
        rxBytesPerSec: rx,
        txBytesPerSec: tx,
        interfaces: [
          {
            name: 'enp3s0',
            rxBytesPerSec: rx,
            txBytesPerSec: tx,
            rxTotalBytes: 48.2 * 1024 ** 3 + this.usageTick * rx,
            txTotalBytes: 12.7 * 1024 ** 3 + this.usageTick * tx,
            addresses: ['192.168.1.42'],
            mac: '3c:7c:3f:1a:9b:02',
          },
          {
            name: 'tailscale0',
            rxBytesPerSec: 0,
            txBytesPerSec: 0,
            rxTotalBytes: 310 * 1024 ** 2,
            txTotalBytes: 1.4 * 1024 ** 3,
            addresses: ['100.101.102.103'],
            mac: null,
          },
        ],
      },
      gpu: {
        name: 'AMD Radeon 780M',
        percent: Math.max(2, Math.min(85, Math.round(12 + Math.abs(wave) * 18))),
        memoryUsed: Math.round((418 + wave * 45) * 1024 ** 2),
        memoryTotal: 4 * 1024 ** 3,
      },
    };
  }

  getUsageHistory(range: UsageHistoryRange): UsageHistory {
    const [hours, bucketSecs] = { '1h': [1, 60], '24h': [24, 300], '7d': [168, 3600] }[range];
    const end = Math.floor(Date.now() / 60_000) * 60;
    const start = end - 3600 * hours;
    const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
    const points: UsageHistory['points'] = [];
    for (let ts = Math.floor(start / bucketSecs) * bucketSecs; ts < end; ts += bucketSecs) {
      const daily = (Math.sin(ts / 13_751) + 1) / 2;
      const activity = (Math.sin(ts / (bucketSecs * 2.9)) + 1) / 2;
      const bursts = activity ** 6;
      points.push({
        ts: iso(Math.max(ts, start)),
        cpuPercent: 12 + daily * 17 + activity * 14 + bursts * 25,
        memoryUsed: Math.round(this.systemInfo.memoryTotal * (0.35 + daily * 0.09 + activity * 0.03)),
        rxBytesPerSec: Math.round(1_200_000 + daily * 2_000_000 + bursts * 7_800_000),
        txBytesPerSec: Math.round(300_000 + daily * 550_000 + (1 - activity) ** 4 * 2_400_000),
        gpuPercent: 4 + daily * 6 + activity * 8 + bursts * 29,
      });
    }
    return { available: true, start: iso(start), end: iso(end), bucketSecs, points };
  }

  getContainerStats(): ContainerStats[] {
    const running = this.containers.filter((c) => c.state === 'running');
    const baseCpu: Record<string, number> = {
      jellyfin: 14.2,
      'immich-server': 8.6,
      'home-assistant': 3.4,
      nextcloud: 2.8,
      pihole: 0.7,
      vaultwarden: 0.4,
      grafana: 1.9,
      syncthing: 1.2,
    };
    const baseMem: Record<string, number> = {
      jellyfin: 1.85 * 1024 ** 3,
      'immich-server': 2.4 * 1024 ** 3,
      'home-assistant': 740 * 1024 ** 2,
      nextcloud: 610 * 1024 ** 2,
      pihole: 145 * 1024 ** 2,
      vaultwarden: 86 * 1024 ** 2,
      grafana: 290 * 1024 ** 2,
      syncthing: 220 * 1024 ** 2,
    };
    return running.map((c) => {
      const jitter = (Math.random() - 0.5) * 1.4;
      return {
        id: c.id,
        name: c.name,
        cpuPercent: Math.max(0.1, Math.round(((baseCpu[c.name] ?? 1.5) + jitter) * 10) / 10),
        memoryUsed: Math.round((baseMem[c.name] ?? 180 * 1024 ** 2) * (0.97 + Math.random() * 0.06)),
        memoryLimit: 8 * 1024 ** 3,
      };
    });
  }

  listDir(path: string, showHidden = false): FileListResponse {
    const normalized = path.replace(/\/+$/, '') || '/home';
    const rootNode = this.files.get(normalized);
    if (!rootNode || rootNode.entry.kind !== 'dir') {
      throw new ApiError(404, 'not_found', `Directory not found: ${normalized}`);
    }
    const prefix = normalized + '/';
    const entries: FileEntry[] = [];
    for (const [p, node] of this.files.entries()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;
      if (!showHidden && node.entry.name.startsWith('.')) continue;
      entries.push({ ...node.entry });
    }
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    return { path: normalized, entries };
  }

  mkdir(fullPath: string): FileEntry {
    const clean = fullPath.replace(/\/+$/, '');
    if (this.files.has(clean)) {
      throw new ApiError(409, 'conflict', 'Already exists');
    }
    const name = clean.split('/').pop() || 'New Folder';
    const entry: FileEntry = {
      name,
      path: clean,
      kind: 'dir',
      size: 0,
      modified: nowIso(),
      mime: null,
      hasThumbnail: false,
      childCount: 0,
    };
    this.files.set(clean, { entry });
    return entry;
  }

  rename(path: string, newName: string): FileEntry {
    const node = this.files.get(path);
    if (!node) throw new ApiError(404, 'not_found', 'Not found');
    const parent = path.slice(0, path.lastIndexOf('/'));
    const nextPath = `${parent}/${newName}`;
    if (this.files.has(nextPath) && nextPath !== path) {
      throw new ApiError(409, 'conflict', 'Target already exists');
    }
    const updated: MockFileNode = {
      ...node,
      entry: { ...node.entry, name: newName, path: nextPath, modified: nowIso() },
    };
    this.files.delete(path);
    this.files.set(nextPath, updated);

    // Update children if directory
    if (node.entry.kind === 'dir') {
      const oldPrefix = path + '/';
      const toMove: [string, MockFileNode][] = [];
      for (const [k, v] of this.files.entries()) {
        if (k.startsWith(oldPrefix)) {
          toMove.push([k, v]);
        }
      }
      for (const [k, v] of toMove) {
        const np = nextPath + k.slice(path.length);
        this.files.delete(k);
        this.files.set(np, { ...v, entry: { ...v.entry, path: np } });
      }
      this.favorites = this.favorites.map((f) => (f === path ? nextPath : f));
    }
    return updated.entry;
  }

  moveOrCopy(paths: string[], destination: string, mode: 'move' | 'copy') {
    const dest = destination.replace(/\/+$/, '');
    for (const src of paths) {
      const node = this.files.get(src);
      if (!node) continue;
      let targetName = node.entry.name;
      let targetPath = `${dest}/${targetName}`;
      let idx = 1;
      while (this.files.has(targetPath)) {
        const dot = node.entry.name.lastIndexOf('.');
        if (dot > 0 && node.entry.kind === 'file') {
          targetName = `${node.entry.name.slice(0, dot)} (${idx})${node.entry.name.slice(dot)}`;
        } else {
          targetName = `${node.entry.name} (${idx})`;
        }
        targetPath = `${dest}/${targetName}`;
        idx += 1;
      }

      const cloneNode = (n: MockFileNode, newP: string, newN: string): MockFileNode => ({
        ...n,
        entry: { ...n.entry, path: newP, name: newN, modified: nowIso() },
      });

      this.files.set(targetPath, cloneNode(node, targetPath, targetName));

      if (node.entry.kind === 'dir') {
        const oldPrefix = src + '/';
        const children = [...this.files.entries()].filter(([k]) => k.startsWith(oldPrefix));
        for (const [k, v] of children) {
          const np = targetPath + k.slice(src.length);
          this.files.set(np, cloneNode(v, np, v.entry.name));
          if (mode === 'move') this.files.delete(k);
        }
      }

      if (mode === 'move') {
        this.files.delete(src);
      }
    }
  }

  trashPaths(paths: string[]) {
    for (const p of paths) {
      const node = this.files.get(p);
      if (!node) continue;
      const item: TrashItem & { nodeSnapshot: MockFileNode } = {
        id: `trash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: node.entry.name,
        originalPath: p,
        kind: node.entry.kind,
        size: node.entry.size,
        deletedAt: nowIso(),
        nodeSnapshot: node,
      };
      this.trash.unshift(item);
      this.files.delete(p);
      if (node.entry.kind === 'dir') {
        const prefix = p + '/';
        for (const k of [...this.files.keys()]) {
          if (k.startsWith(prefix)) this.files.delete(k);
        }
      }
    }
  }

  restoreTrash(ids: string[]) {
    const idSet = new Set(ids);
    const remaining: typeof this.trash = [];
    for (const item of this.trash) {
      if (idSet.has(item.id)) {
        this.files.set(item.originalPath, item.nodeSnapshot);
      } else {
        remaining.push(item);
      }
    }
    this.trash = remaining;
  }

  deleteTrash(ids?: string[]) {
    if (!ids || ids.length === 0) {
      this.trash = [];
      return;
    }
    const idSet = new Set(ids);
    this.trash = this.trash.filter((t) => !idSet.has(t.id));
  }

  uploadFiles(dirPath: string, fileList: File[]): FileEntry[] {
    const base = dirPath.replace(/\/+$/, '');
    const created: FileEntry[] = [];
    for (const f of fileList) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const segments = rel.split('/').filter(Boolean);
      let current = base;
      for (let i = 0; i < segments.length - 1; i++) {
        current = `${current}/${segments[i]}`;
        if (!this.files.has(current)) {
          this.mkdir(current);
        }
      }
      const rawName = segments[segments.length - 1] || f.name;
      let name = rawName;
      let targetPath = `${current}/${name}`;
      let idx = 1;
      while (this.files.has(targetPath)) {
        const dot = rawName.lastIndexOf('.');
        name = dot > 0 ? `${rawName.slice(0, dot)} (${idx})${rawName.slice(dot)}` : `${rawName} (${idx})`;
        targetPath = `${current}/${name}`;
        idx += 1;
      }
      const isImg = f.type.startsWith('image/');
      const blobUrl = URL.createObjectURL(f);
      const entry: FileEntry = {
        name,
        path: targetPath,
        kind: 'file',
        size: f.size,
        modified: nowIso(),
        mime: f.type || 'application/octet-stream',
        hasThumbnail: isImg,
        childCount: null,
      };
      this.files.set(targetPath, {
        entry,
        blobUrl,
        thumbDataUrl: isImg ? blobUrl : undefined,
      });
      this.recents = [targetPath, ...this.recents.filter((r) => r !== targetPath)].slice(0, 50);
      created.push(entry);
    }
    return created;
  }

  searchFiles(q: string, rootPath = '/home', limit = 200, showHidden = false): FileEntry[] {
    const lower = q.trim().toLowerCase();
    if (!lower) return [];
    const prefix = rootPath.replace(/\/+$/, '') + '/';
    const results: FileEntry[] = [];
    for (const [p, node] of this.files.entries()) {
      if (!p.startsWith(prefix)) continue;
      if (!showHidden && p.includes('/.', prefix.length - 1)) continue;
      if (node.entry.name.toLowerCase().includes(lower)) {
        results.push({ ...node.entry });
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  getRecents(): FileEntry[] {
    const out: FileEntry[] = [];
    for (const p of this.recents) {
      const node = this.files.get(p);
      if (node) out.push({ ...node.entry });
    }
    return out;
  }

  createApp(payload: AppCreatePayload): App {
    const app: App = {
      ...payload,
      id: `app-${Date.now()}`,
      sortOrder: this.apps.length,
      createdAt: nowIso(),
    };
    this.apps.push(app);
    this.appStatuses[app.id] = {
      id: app.id,
      status: app.healthCheck ? 'up' : 'unknown',
      latencyMs: app.healthCheck ? 14 : null,
      httpStatus: app.healthCheck ? 200 : null,
      checkedAt: app.healthCheck ? nowIso() : null,
    };
    return app;
  }

  updateApp(id: string, payload: AppUpdatePayload): App {
    const idx = this.apps.findIndex((a) => a.id === id);
    if (idx < 0) throw new ApiError(404, 'not_found', 'App not found');
    const updated = { ...this.apps[idx], ...payload };
    this.apps[idx] = updated;
    return updated;
  }

  deleteApp(id: string) {
    this.apps = this.apps.filter((a) => a.id !== id);
    delete this.appStatuses[id];
  }

  reorderApps(ids: string[]) {
    const order = new Map(ids.map((id, i) => [id, i]));
    this.apps.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
    this.apps = this.apps.map((a, i) => ({ ...a, sortOrder: i }));
  }

  createShare(payload: NetworkShareCreatePayload): NetworkShare {
    const id = `net-${Date.now().toString(36)}`;
    const share: NetworkShare = {
      id,
      name: payload.name,
      kind: payload.kind,
      host: payload.host,
      share: payload.share,
      username: payload.username ?? null,
      mounted: true,
      locationId: id,
    };
    this.networkShares.push(share);
    if (payload.kind === 'smb' && payload.username && payload.password) this.sharePasswords.set(id, payload.password);
    this.files.set(`/${id}`, {
      entry: {
        name: share.name,
        path: `/${id}`,
        kind: 'dir',
        size: 0,
        modified: nowIso(),
        mime: null,
        hasThumbnail: false,
        childCount: 0,
      },
    });
    return share;
  }

  setup(payload: SetupPayload): User {
    this.settings.language = payload.language;
    this.user = {
      username: payload.username,
      displayName: payload.displayName,
      avatarUrl: makeAvatarSvg(payload.displayName.slice(0, 2).toUpperCase()),
    };
    this.password = payload.password;
    this.systemInfo.deviceName = payload.deviceName;
    this.needsSetup = false;
    return this.user;
  }
}

export const mockDb = new MockDatabase();
