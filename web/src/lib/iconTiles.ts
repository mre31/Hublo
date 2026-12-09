// Our own backgrounds behind the bare logos, picked so that each logo stays readable.
const WHITE = ['#ffffff', '#e4e7ec'];
const DARK = ['#242833', '#101217'];

const TILES: Record<string, string[]> = {
  jellyfin: ['#1a2036', '#080a12'],
  jellyseerr: ['#262352', '#100e27'],
  seerr: ['#262352', '#100e27'],
  plex: ['#33302a', '#141310'],
  qbittorrent: ['#8fc4f5', '#2f6fc4'],
  sonarr: ['#2f3a52', '#141a28'],
  radarr: ['#fff4cf', '#f6d977'],
  lidarr: ['#e6f7ec', '#bfe8cd'],
  prowlarr: ['#fff1e6', '#ffd5b5'],
  bazarr: WHITE,
  portainer: ['#d7f0ff', '#9fd4f7'],
  immich: WHITE,
  'home-assistant': WHITE,
  nextcloud: WHITE,
  vaultwarden: WHITE,
  'pi-hole': WHITE,
  'adguard-home': WHITE,
  'uptime-kuma': WHITE,
  syncthing: WHITE,
  grafana: DARK,
};

export function iconTileBackground(slug: string): string {
  const [from, to] = TILES[slug.trim().toLowerCase()] ?? DARK;
  return `linear-gradient(160deg, ${from}, ${to})`;
}

/**
 * Whether an image brings its own square background: a ring just inside its edges is then
 * opaque all the way round. Any other logo shape leaves a see-through gap somewhere on it.
 */
export function isFullTile(img: HTMLImageElement): boolean {
  const size = 40;
  const near = 4;
  const far = size - 1 - near;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, size, size);
  let pixels: Uint8ClampedArray;
  try {
    pixels = ctx.getImageData(0, 0, size, size).data;
  } catch {
    // Another site's image without CORS cannot be read; treat it as a logo.
    return false;
  }
  const opaque = (x: number, y: number) => pixels[(y * size + x) * 4 + 3] > 200;
  for (let i = near; i <= far; i++) {
    if (!opaque(i, near) || !opaque(i, far) || !opaque(near, i) || !opaque(far, i)) return false;
  }
  return true;
}
