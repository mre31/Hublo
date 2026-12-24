import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false },
});
after(() => vite.close());

test('search sends the selected hidden-file visibility to the server', async (t) => {
  const { api } = await vite.ssrLoadModule('/src/api/client.ts');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  t.after(() => delete globalThis.localStorage);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]));

  const { signal } = new AbortController();
  await api.fileSearch('notes', '/home', { showHidden: true, signal });
  await api.fileSearch('notes', '/home');
  const flags = fetch.mock.calls.map(({ arguments: [url] }) =>
    new URL(url, 'http://localhost').searchParams.get('showHidden'),
  );
  assert.deepEqual(flags, ['true', 'false']);
  assert.equal(fetch.mock.calls[0].arguments[1].signal, signal);
});

test('mock search hides dot entries and their descendants unless enabled', async (t) => {
  if (!globalThis.navigator) {
    globalThis.navigator = { language: 'en' };
    t.after(() => delete globalThis.navigator);
  }
  const { mockDb } = await vite.ssrLoadModule('/src/api/mock/store.ts');
  mockDb.mkdir('/home/.notes');
  mockDb.mkdir('/home/.config/notes');
  mockDb.mkdir('/home/notes');
  const paths = (showHidden) =>
    mockDb.searchFiles('notes', '/home', 200, showHidden).map((entry) => entry.path).sort();
  assert.deepEqual(paths(false), ['/home/notes']);
  assert.deepEqual(paths(true), ['/home/.config/notes', '/home/.notes', '/home/notes']);
});
