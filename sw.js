import { appRoot, assetKey, mediaCache } from './js/packs.js';

const VERSION = 'brezel-shell:' + appRoot.pathname + ':19';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  ...['main','ui','store','srs','speech','content','art','img','mascot','exercises','comic','intro',
    'player','screens','reading','readkit','mastery','placement','video','moves','i18n','config',
    'sync','syncui','uz','offline','packs'].map(name => 'js/' + name + '.js'),
  'content/course.json', 'content/reading.json', 'content/uz.json', 'content/offline.json',
  'audio/manifest.json', 'img/index.json', 'img/splash.webp',
  ...['favicon','apple-touch-icon','icon-192','icon-512','icon-maskable-512'].map(name => 'icons/' + name + '.png')
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await caches.open(VERSION);
    await shell.addAll(SHELL.map(file => new Request(new URL(file, appRoot), { cache: 'reload' })));
    const course = await (await shell.match(new URL('content/course.json', appRoot))).json();
    const topics = course.levels.flatMap(level => level.topics).filter(t => t.ready);
    await shell.addAll(topics.map(t => new Request(new URL('content/' + t.file, appRoot), { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

let assets;
function loadAssets() {
  return assets ||= caches.open(VERSION).then(cache => cache.match(new URL('content/offline.json', appRoot)))
    .then(r => r.json()).then(data => data.assets).catch(err => { assets = null; throw err; });
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    // На уже установленной v17 сохраняем скачанные ранее записи и изображения.
    if (names.includes('brezel-v17')) {
      const old = await caches.open('brezel-v17');
      if (await old.match(appRoot.href)) {
        const files = await loadAssets();
        const media = await caches.open(mediaCache);
        try {
          for (const request of await old.keys()) {
            if (!request.url.startsWith(appRoot.href)) continue;
            const file = request.url.slice(appRoot.href.length);
            if (files[file]) await media.put(assetKey(file, files[file][1]), await old.match(request));
          }
          await caches.delete('brezel-v17');
        } catch { /* Оставляем старый кэш для повторной попытки при обновлении. */ }
      }
    }
    for (const name of names) {
      if (name !== VERSION && name.startsWith('brezel-shell:' + appRoot.pathname + ':')) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function ranged(response, header) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return response;
  const blob = await response.blob();
  const start = match[1] ? Number(match[1]) : Math.max(0, blob.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
  if (start > end || start >= blob.size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  return new Response(blob.slice(start, end + 1), { status: 206, headers: {
    'Accept-Ranges': 'bytes', 'Content-Type': blob.type, 'Content-Length': String(end - start + 1),
    'Content-Range': `bytes ${start}-${end}/${blob.size}`
  } });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(appRoot.href)) return;
  const file = new URL(req.url).pathname.slice(appRoot.pathname.length);
  if (file.startsWith('video/') && file.endsWith('.mp4')) return;
  event.respondWith((async () => {
    const shell = await caches.open(VERSION);
    const core = await shell.match(req, { ignoreSearch: true });
    if (core) return core;
    const entry = (await loadAssets())[file];
    if (!entry || req.cache === 'reload') return fetch(req);
    const media = await caches.open(mediaCache);
    const key = assetKey(file, entry[1]);
    const stored = await media.match(key);
    if (stored) return req.headers.has('range') ? ranged(stored, req.headers.get('range')) : stored;
    const response = await fetch(req);
    if (response.status === 200) {
      try { await media.put(key, response.clone()); } catch { /* Файл можно проиграть и при заполненном кэше. */ }
    }
    return response;
  })());
});
