// Пересобрать каталог после изменений в материалах курса: node scripts/offline-packs.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { collectPhrases } from './phrases.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = async file => JSON.parse(await readFile(new URL('../' + file, import.meta.url), 'utf8'));
const course = await json('content/course.json');
const images = await json('img/index.json');
const audio = await json('audio/manifest.json');
const ready = course.levels.flatMap(l => l.topics).filter(t => t.ready);
const data = new Map();
for (const t of ready) data.set(t.id, await json('content/' + t.file));
data.set('reading', await json('content/reading.json'));

const shared = new Set();
const imagePath = (group, key) => `img/${group}/${key}.${group === 'anim' ? 'mp4' : 'webp'}`;
for (const group of ['avatars', 'mascot', 'moves']) {
  for (const key of images[group]) shared.add(imagePath(group, key));
}
// Разминка и варианты ответа используют слова из разных тем.
for (const topic of data.values()) for (const w of topic.words || []) {
  for (const text of [w.de, w.art && w.art + ' ' + w.de]) if (audio[text]) shared.add('audio/' + audio[text]);
  for (const group of ['words', 'anim']) if (images[group].includes(w.img)) shared.add(imagePath(group, w.img));
}

const packs = {};
for (const [id, topic] of data) {
  const files = new Set();
  const phrases = await collectPhrases(root, id);
  for (const text of phrases.keys()) {
    if (!audio[text]) throw Error(`Missing recording in ${id}: ${text}`);
    files.add('audio/' + audio[text]);
  }
  function visit(item) {
    if (!item || typeof item !== 'object') return;
    if (item.poster) files.add(item.poster);
    for (const val of [item.img, item.art, item.scene, item.comic?.art]) {
      for (const group of ['words', 'anim', 'scenes']) if (images[group].includes(val)) files.add(imagePath(group, val));
    }
    if (item.comic) for (const key of images.comic) files.add(imagePath('comic', key));
    Object.values(item).forEach(visit);
  }
  visit(topic);
  packs[id] = [...files].filter(f => !shared.has(f)).sort();
}
const assets = {};
for (const file of [...new Set([...shared, ...Object.values(packs).flat()])].sort()) {
  const bytes = await readFile(new URL('../' + file, import.meta.url));
  assets[file] = [bytes.length, file.startsWith('audio/') ? '' : createHash('sha256').update(bytes).digest('hex').slice(0, 12)];
}
await writeFile(new URL('../content/offline.json', import.meta.url), JSON.stringify({ assets, shared: [...shared].sort(), packs }) + '\n');
