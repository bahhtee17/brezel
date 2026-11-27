// Общие ключи для проигрывателя и service worker. Хеш сохраняет офлайн-загрузки между обновлениями.
export const appRoot = new URL('../', import.meta.url);
export const mediaCache = 'brezel-media:' + appRoot.pathname;
export function assetKey(file, revision) {
  const url = new URL(file, appRoot);
  if (revision) url.searchParams.set('v', revision);
  return url.href;
}

let catalogPromise;
function catalog() {
  if (!catalogPromise) catalogPromise = fetch(new URL('content/offline.json', appRoot)).then(r => {
    if (!r.ok) throw Error(String(r.status));
    return r.json();
  }).catch(err => { catalogPromise = null; throw err; });
  return catalogPromise;
}

export async function missingAssets(id) {
  const { shared, packs, assets } = await catalog();
  const cache = await caches.open(mediaCache);
  const stored = new Set((await cache.keys()).map(r => r.url));
  return [...shared, ...packs[id]].map(file => {
    const [bytes, revision] = assets[file];
    return { file, bytes, key: assetKey(file, revision) };
  }).filter(a => !stored.has(a.key));
}

const downloads = new Map();
export function downloadPack(id) {
  if (downloads.has(id)) return downloads.get(id);
  const task = (async () => {
    const cache = await caches.open(mediaCache);
    const queue = await missingAssets(id);
    let next = 0;
    async function download() {
      while (next < queue.length) {
        const asset = queue[next++];
        const response = await fetch(new URL(asset.file, appRoot), { cache: 'reload' });
        if (!response.ok || response.status === 206) throw Error(asset.file);
        await cache.put(asset.key, response);
      }
    }
    const results = await Promise.allSettled(Array.from({ length: Math.min(6, queue.length) }, download));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  })().finally(() => downloads.delete(id));
  downloads.set(id, task);
  return task;
}
