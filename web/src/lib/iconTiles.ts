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
