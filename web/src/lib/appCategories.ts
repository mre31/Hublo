import { App } from '../api/types';
import { Language, translate, TranslationKey } from '../i18n';

const KNOWN = {
  media: ['jellyfin', 'jellyseerr', 'overseerr', 'seerr', 'plex', 'emby', 'immich', 'photoprism', 'navidrome', 'audiobookshelf', 'kavita', 'komga', 'tautulli'],
  downloads: ['qbittorrent', 'transmission', 'deluge', 'sabnzbd', 'nzbget', 'sonarr', 'radarr', 'lidarr', 'readarr', 'prowlarr', 'bazarr', 'jackett', 'flaresolverr'],
  management: ['portainer', 'dockge', 't3code', 'cockpit', 'coolify', 'proxmox', 'codeserver', 'gitea', 'forgejo'],
  network: ['pihole', 'adguardhome', 'nginxproxymanager', 'traefik', 'tailscale', 'wgeasy', 'unifi'],
  home: ['homeassistant', 'nodered', 'zigbee2mqtt', 'homebridge'],
  files: ['nextcloud', 'syncthing', 'filebrowser', 'paperlessngx', 'vaultwarden'],
  monitoring: ['grafana', 'uptimekuma', 'netdata', 'prometheus', 'glances', 'scrutiny'],
} as const;

type KnownId = keyof typeof KNOWN;
const KNOWN_IDS = Object.keys(KNOWN) as KnownId[];
const labelKey = (id: KnownId): TranslationKey => `category.${id}`;

const fold = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function suggestId(name: string, iconSlug = ''): KnownId | undefined {
  const candidates = [fold(name), fold(iconSlug)];
  return KNOWN_IDS.find((id) => (KNOWN[id] as readonly string[]).some((known) => candidates.includes(known)));
}

export function suggestCategory(name: string, iconSlug: string, lang: Language): string | null {
  const id = suggestId(name, iconSlug);
  return id ? translate(lang, labelKey(id)) : null;
}

export function categoryNames(lang: Language): string[] {
  return KNOWN_IDS.map((id) => translate(lang, labelKey(id)));
}

export type AppGroup = { key: string; label: string | null; apps: App[] };

/**
 * The category typed by the user wins; known apps without one get a suggestion.
 * Groups follow the order of their first app and uncategorised apps come last.
 */
export function groupApps(apps: App[], lang: Language): AppGroup[] {
  const groups = new Map<string, AppGroup>();
  const rest: App[] = [];
  for (const app of apps) {
    const typed = app.category?.trim();
    // Typing a built-in name in either language joins the suggested group.
    const id = typed
      ? KNOWN_IDS.find((k) =>
          (['tr', 'en'] as const).some(
            (l) => translate(l, labelKey(k)).toLocaleLowerCase(l) === typed.toLocaleLowerCase(l),
          ),
        )
      : suggestId(app.name, app.icon.kind === 'dashboard' ? app.icon.value : '');
    const label = id ? translate(lang, labelKey(id)) : typed;
    if (!label) {
      rest.push(app);
      continue;
    }
    const key = id ?? `custom:${label.toLocaleLowerCase(lang)}`;
    const group = groups.get(key);
    if (group) group.apps.push(app);
    else groups.set(key, { key, label, apps: [app] });
  }
  const result = [...groups.values()];
  if (rest.length > 0) {
    // Without any category there is nothing to separate, so no heading.
    result.push({ key: 'other', label: result.length > 0 ? translate(lang, 'category.other') : null, apps: rest });
  }
  return result;
}
