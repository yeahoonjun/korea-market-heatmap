// The Worker, live page, offline snapshot and installation manifest share one mark.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker from '../../worker/src/index.js';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));
const manifest = JSON.parse(read('web/manifest.webmanifest'));
const live = read('web/index.html').toString();
const snapshot = read('dist/index.html').toString();
const sw = read('web/sw.js').toString();
const base = 'https://assets.test/web/';
globalThis.caches = { default: {
  async match(key) { if (!new URL(key.url).search) return new Response('outdated artwork'); },
  async put() {},
} };
globalThis.fetch = async url => {
  assert.ok(url.startsWith(base));
  const asset = new URL(url);
  assert.ok(asset.searchParams.has('icons'));
  return new Response(read(asset.pathname.slice(1)));
};

const maskable = manifest.icons.find(icon => icon.purpose === 'maskable');
assert.ok(maskable && !manifest.icons.some(icon => !icon.purpose && icon.src === maskable.src));
for (const { src, type, sizes } of [
  ...manifest.icons,
  { src: '/manifest.webmanifest', type: 'application/manifest+json' },
  { src: '/apple-touch-icon.png', type: 'image/png', sizes: '180x180' },
  { src: '/favicon.ico', type: 'image/x-icon' },
]) {
  const response = await worker.fetch(new Request('https://panse.pages.dev' + src),
    { ASSET_BASE: base }, { waitUntil() {} });
  assert.equal(response.status, 200, src);
  assert.equal(response.headers.get('content-type'), type, src);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(bytes, read('src/pwa' + src), src);
  assert.ok(sw.includes("'" + src + "'"), 'missing precache entry for ' + src);
  if (type === 'image/png') {
    assert.equal(bytes.readUInt32BE(0), 0x89504e47);
    assert.equal([bytes.readUInt32BE(16), bytes.readUInt32BE(20)].join('x'), sizes, src);
    if (src === maskable.src || src === '/apple-touch-icon.png') assert.equal(bytes[25], 2, 'opaque RGB');
  } else if (type === 'image/x-icon') {
    assert.deepEqual([...bytes.subarray(0, 6)], [0, 0, 1, 0, 3, 0]);
    for (const [i, size] of [16, 32, 48].entries()) {
      const entry = 6 + 16 * i;
      const png = bytes.readUInt32LE(entry + 12);
      assert.equal(bytes[entry], size);
      assert.equal(bytes[entry + 1], size);
      assert.equal(bytes.readUInt32BE(png), 0x89504e47);
      assert.equal(bytes.readUInt32BE(png + 16), size);
      assert.equal(bytes.readUInt32BE(png + 20), size);
    }
  }
}
const revision = createHash('sha256').update(read('src/pwa/icon.svg')).digest('hex').slice(0, 10);
for (const name of ['favicon.ico', 'icon.svg']) assert.ok(live.includes('href="/' + name + '?v=' + revision + '"'));
assert.ok(live.includes('src="/icon.svg?v=' + revision + '"'));
const embedded = 'data:image/svg+xml;base64,' + read('src/pwa/icon.svg').toString('base64');
assert.ok(snapshot.includes('href="' + embedded + '"') && snapshot.includes('src="' + embedded + '"'));
assert.doesNotMatch(snapshot, /(?:href|src)="\/(?:favicon\.ico|icon\.svg)"/);
console.log('PASS  Worker icons, ICO sizes, app manifest, service worker and offline snapshot');
