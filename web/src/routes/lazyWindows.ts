import { lazy } from 'react';

// Each window is its own chunk: xterm, dnd-kit and the big panels stay out of the
// first load. They are fetched on dock hover and during idle time, so opening a
// window still feels instant.
const loaders = {
  files: () => import('../features/files/FilesWindow').then((m) => ({ default: m.FilesWindow })),
  settings: () => import('../features/settings/SettingsWindow').then((m) => ({ default: m.SettingsWindow })),
  apps: () => import('../features/apps/AppsWindow').then((m) => ({ default: m.AppsWindow })),
  terminal: () => import('../features/terminal/TerminalWindow').then((m) => ({ default: m.TerminalWindow })),
  'live-usage': () => import('../features/usage/LiveUsageDialog').then((m) => ({ default: m.LiveUsageDialog })),
};

export type WindowKey = keyof typeof loaders;

export const FilesWindow = lazy(loaders.files);
export const SettingsWindow = lazy(loaders.settings);
export const AppsWindow = lazy(loaders.apps);
export const TerminalWindow = lazy(loaders.terminal);
export const LiveUsageDialog = lazy(loaders['live-usage']);

const started = new Set<WindowKey>();

export function preloadWindow(key: string) {
  if (!(key in loaders) || started.has(key as WindowKey)) return;
  started.add(key as WindowKey);
  void loaders[key as WindowKey]().catch(() => started.delete(key as WindowKey));
}

/** Warm every window chunk once the desktop is idle. */
export function preloadAllWindowsWhenIdle() {
  const run = () => (Object.keys(loaders) as WindowKey[]).forEach(preloadWindow);
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  if (ric) ric(run, { timeout: 4000 });
  else setTimeout(run, 2000);
}
