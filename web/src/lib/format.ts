export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const val = bytes / Math.pow(k, i);
  const d = i === 0 ? 0 : val >= 100 ? 0 : val >= 10 ? Math.min(decimals, 1) : Math.max(decimals, 1);
  return `${val.toFixed(d)} ${units[i]}`;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const val = bytes / Math.pow(k, i);
  const d = i === 0 ? 0 : val >= 100 ? 0 : val >= 10 ? 1 : 2;
  return `${parseFloat(val.toFixed(d))} ${units[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatUptime(secs: number, lang: 'tr' | 'en'): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);

  if (lang === 'tr') {
    if (days > 0) return `${days} gün`;
    if (hours > 0) return `${hours} sa ${mins} dk`;
    return `${Math.max(1, mins)} dk`;
  }
  if (days > 0) return `${days} ${days === 1 ? 'day' : 'days'}`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

export function formatTemp(c: number | null, unit: 'c' | 'f'): string {
  if (c === null || !Number.isFinite(c)) return '—';
  if (unit === 'f') {
    return `${Math.round((c * 9) / 5 + 32)}°F`;
  }
  return `${Math.round(c)}°C`;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

/** Intl.DateTimeFormat is expensive to construct; reuse one per locale + options. */
export function dateTimeFormat(lang: 'tr' | 'en', opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${lang}|${JSON.stringify(opts)}`;
  let f = dtfCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-US', opts);
    dtfCache.set(key, f);
  }
  return f;
}

const DATE_OPTS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

export function formatDate(iso: string, lang: 'tr' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return dateTimeFormat(lang, DATE_OPTS).format(d);
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [95, 191, 58];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function shiftColor(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const nr = clamp(r + amount);
  const ng = clamp(g + amount);
  const nb = clamp(b + amount);
  return `#${((1 << 24) + (nr << 16) + (ng << 8) + nb).toString(16).slice(1)}`;
}

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return '';
  return filename.slice(idx + 1).toLowerCase();
}

export function isPreviewableImage(name: string, mime: string | null): boolean {
  return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tiff', 'tif', 'ico'].includes(getExtension(name))
    || Boolean(mime && ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/tiff', 'image/x-icon', 'image/vnd.microsoft.icon'].includes(mime));
}

export function isPreviewableVideo(name: string, mime: string | null): boolean {
  if (mime?.startsWith('video/')) return true;
  return ['mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(getExtension(name));
}

export function isPreviewableAudio(name: string, mime: string | null): boolean {
  if (mime?.startsWith('audio/')) return true;
  return ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(getExtension(name));
}

export function isPreviewablePdf(name: string, mime: string | null): boolean {
  return mime === 'application/pdf' || getExtension(name) === 'pdf';
}

// Text files whose name says what they are instead of an extension.
const TEXT_NAMES =
  /^(?:(?:docker|container|make|caddy|gem|jenkins|vagrant)file(?:\..+)?|\.env(?:\..+)?|\.(?:git|docker|npm|eslint|prettier)ignore|\.gitattributes|\.gitmodules|\.editorconfig|\.npmrc|\.(?:bash|zsh)rc|\.(?:bash_|z)?profile|license|readme|changelog|authors)$/i;

export function isPreviewableText(name: string, mime: string | null): boolean {
  // A .ts or .mts recording: reading it as text would load the whole video into memory.
  if (mime?.startsWith('video/')) return false;
  if (mime?.startsWith('text/') || mime?.endsWith('+xml')) return true;
  if (mime && ['application/json', 'application/xml', 'application/javascript', 'application/x-yaml'].includes(mime)) {
    return true;
  }
  if (TEXT_NAMES.test(name)) return true;
  return [
    'txt', 'md', 'json', 'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env',
    'sh', 'bash', 'zsh', 'ts', 'mts', 'cts', 'tsx', 'js', 'jsx', 'css', 'html', 'xml', 'svg',
    'rs', 'py', 'go', 'c', 'cpp', 'h', 'java', 'sql', 'csv', 'log', 'dockerfile',
  ].includes(getExtension(name));
}

export function getWallpaperFallbackGradient(id: string): string {
  switch (id) {
    case 'forest':
      return 'radial-gradient(ellipse at 25% 18%, #2e4a2b 0%, #162417 42%, #0c120d 100%)';
    case 'dunes':
      return 'radial-gradient(ellipse at 72% 22%, #a85b34 0%, #4d2a23 40%, #14131c 100%)';
    case 'fjord':
      return 'radial-gradient(ellipse at 50% 25%, #2f627e 0%, #1a2c3d 48%, #0b1118 100%)';
    case 'aurora':
      return 'radial-gradient(ellipse at 35% 20%, #1d7a6e 0%, #2b275c 48%, #0b0c18 100%)';
    case 'sakura':
      return 'radial-gradient(ellipse at 30% 20%, #8a3a5e 0%, #3a2433 45%, #111017 100%)';
    case 'lagoon':
      return 'radial-gradient(ellipse at 50% 60%, #1b7f86 0%, #13324a 48%, #081019 100%)';
    case 'autumn':
      return 'radial-gradient(ellipse at 40% 45%, #8a5a17 0%, #2f2a1a 46%, #0e0f0c 100%)';
    case 'canyon':
      return 'radial-gradient(ellipse at 35% 30%, #8a2f2a 0%, #3a1c2a 46%, #110c16 100%)';
    default:
      return 'radial-gradient(ellipse at 50% 25%, #2a3c4f 0%, #151a24 52%, #090b10 100%)';
  }
}

export function dashboardIconUrl(slug: string, ext: 'svg' | 'png' = 'svg'): string {
  const clean = slug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
  return `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/${ext}/${clean}.${ext}`;
}

/** Turkish genitive for a proper noun: "Emre" → "Emre'nin", "Ayşe" → "Ayşe'nin", "Ali" → "Ali'nin", "Murat" → "Murat'ın". */
export function turkishGenitive(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  const lower = trimmed.toLocaleLowerCase('tr');
  const vowels = 'aeıioöuü';
  const lastVowel = [...lower].reverse().find((ch) => vowels.includes(ch)) ?? 'e';
  const harmony: Record<string, string> = { a: 'ı', ı: 'ı', e: 'i', i: 'i', o: 'u', u: 'u', ö: 'ü', ü: 'ü' };
  const endsWithVowel = vowels.includes(lower[lower.length - 1]);
  return `${trimmed}'${endsWithVowel ? 'n' : ''}${harmony[lastVowel]}n`;
}

export type GreetingKey = 'greeting.morning' | 'greeting.afternoon' | 'greeting.evening' | 'greeting.night';

export function greetingKey(date = new Date()): GreetingKey {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'greeting.morning';
  if (hour >= 12 && hour < 18) return 'greeting.afternoon';
  if (hour >= 18 && hour < 23) return 'greeting.evening';
  return 'greeting.night';
}
