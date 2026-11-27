import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key)
};
globalThis.document = { documentElement: {} };
globalThis.window = {};
const { formFieldCorrect, matchSpeakingPoints } = await import('../js/exercises.js');
const { get, addXP, today, completeLesson, reset } = await import('../js/store.js');
const { snapshot, syncNow, syncStatus } = await import('../js/sync.js');
const topic = JSON.parse(await readFile(new URL('../content/a1/02-zahlen.json', import.meta.url)));
const fields = topic.test.parts.find(p => p.id === 'schreiben').items[0].fields;
const correct = (label, text) => formFieldCorrect(fields.find(f => f.label === label), text);

test('the café exam scores requests, negation and a later correction separately', async () => {
  const cafe = JSON.parse(await readFile(new URL('../content/a1/05-cafe.json', import.meta.url)));
  const card = cafe.test.parts.find(p => p.id === 'sprechen').items.find(ex => ex.type === 'speakCard');
  const matches = text => matchSpeakingPoints(card.points, text);
  assert.deepEqual(matches('Einen Kaffee mit Milch. Was kostet ein Stück Kuchen? Die Rechnung, bitte. Ich zahle mit Karte.'), [true, true, true, true]);
  assert.deepEqual(matches('Keinen Kaffee mit Milch. Was kostet ein Stück Kuchen? Keine Rechnung, bitte. Ich zahle nicht mit Karte.'), [false, true, false, false]);
  assert.deepEqual(matches('Ich zahle nicht mit Karte. Entschuldigung! Ich zahle doch mit Karte.'), [false, false, false, true]);
});

test('the exam accepts formatting but requires the exact phone, age, postcode and house number', () => {
  assert.equal(correct('Alter', '23'), true);
  assert.equal(correct('Alter', '239'), false);
  assert.equal(correct('Alter', '-23'), false);
  assert.equal(correct('Telefonnummer', '0151-234 567'), true);
  assert.equal(correct('Telefonnummer', '0151 2345679'), false);
  assert.equal(correct('Telefonnummer', '234567 0151'), false);
  assert.equal(correct('PLZ, Wohnort', '10115, Berlin'), true);
  assert.equal(correct('PLZ, Wohnort', '101150 Berlin'), false);
  assert.equal(correct('Straße, Hausnummer', 'Gartenstrasse 8'), true);
  assert.equal(correct('Straße, Hausnummer', 'Gartenstraße 88'), false);
  assert.equal(formFieldCorrect({ label: 'Alter', accept: ['24', 'vierundzwanzig', '24 Jahre'], contains: ['24'] }, 'vierundzwanzig'), true);
});

test('a concurrent device write and local XP earned during upload each survive exactly once', async t => {
  reset();
  storage.set('brezel.sync', JSON.stringify({ id: 'test-device', code: 'local-only' }));
  const base = snapshot(get());
  storage.set('brezel.sync.base', JSON.stringify(base));
  let cloud = structuredClone(base), version = 1, writes = 0;
  const day = today();
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    if (request.method !== 'PUT') {
      assert.equal(request.headers['X-Firebase-ETag'], 'true');
      return Response.json({ data: JSON.stringify(cloud) }, { headers: { ETag: '"' + version + '"' } });
    }
    writes++;
    if (writes === 1) {
      cloud.lessons.other = { done: true, xp: 4, acc: 90, date: day };
      cloud.days[day] = 4;
      version++;
    }
    if (request.headers['If-Match'] !== '"' + version + '"') return new Response(null, { status: 412 });
    if (writes === 2) addXP(2);
    cloud = JSON.parse(JSON.parse(request.body).data);
    version++;
    return new Response(null, { status: 200 });
  });
  completeLesson('local', { xp: 7, acc: 100 });
  addXP(7);
  await syncNow();
  await syncNow();
  assert.equal(syncStatus().state, 'ok');
  assert.deepEqual(Object.keys(cloud.lessons).sort(), ['local', 'other']);
  assert.equal(cloud.days[day], 13);
  assert.equal(get().xp, 13);
});

test('an accepted upload with a lost response is acknowledged once after reconnecting', async t => {
  reset();
  storage.set('brezel.sync', JSON.stringify({ id: 'local-only' }));
  storage.set('brezel.sync.base', JSON.stringify(snapshot(get())));
  let doc = null, version = 0, loseResponse = true;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (_url, req) => {
    if (req.method !== 'PUT') return Response.json(doc, { headers: { ETag: '"' + version + '"' } });
    assert.equal(req.headers['If-Match'], '"' + version + '"');
    doc = JSON.parse(req.body);
    version++;
    if (loseResponse) { loseResponse = false; throw Error('connection dropped'); }
    return new Response(null, { status: 200 });
  });
  addXP(5);
  await syncNow();
  assert.equal(syncStatus().state, 'error');
  // За время обрыва другой телефон записал три очка, а этот заработал ещё одно.
  const other = JSON.parse(doc.data);
  other.days[today()] += 3;
  doc.data = JSON.stringify(other);
  version++;
  addXP(1);
  await syncNow();
  assert.equal(syncStatus().state, 'ok');
  assert.equal(JSON.parse(doc.data).days[today()], 9);
  assert.equal(get().xp, 9);
});
