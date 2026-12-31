// Exercise the Pages + R2 split against the actual converted catalog on two local origins.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

assert.ok(existsSync('public/cdn/catalog.json'), 'Run pnpm run assets:sync:slice or assets:sync:all first.');
await mkdir('scratch', { recursive: true });
const outDir = await mkdtemp('scratch/pages-');
const servers = [];
let browser;
async function serve(directory) {
  const server = await preview({
    configFile: false,
    build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0, cors: true },
  });
  servers.push(server);
  return 'http://127.0.0.1:' + server.httpServer.address().port;
}

try {
  const cdn = (await serve('public')) + '/cdn/';
  process.env.VITE_CDN_BASE_URL = cdn;
  await build({ build: { outDir } });
  assert.ok(!existsSync(join(outDir, 'cdn')), 'Pages unexpectedly contains the local asset cache');
  if (existsSync('public/places/ocean-line-full.webp')) {
    for (const name of ['ocean-line-full','fireworks','crescent-shore'])
      assert.ok(existsSync(join(outDir, 'places', name+'.webp')), name);
  }
  const site = await serve(outDir);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  const errors = [];
  const files = new Set();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => errors.push(request.url()));
  page.on('response', (response) => {
    const url = response.url();
    if (response.status() >= 400 || url.startsWith(site + '/cdn/')) errors.push(url);
    if (url.startsWith(cdn)) files.add(url.slice(cdn.length));
  });
  await page.goto(site + '/?room=space.atrium-loft&view=destination.earth-from-space');
  await page.waitForFunction(() => {
    const telemetry = window.__LOCUS_WEB__?.engine.getTelemetry();
    return telemetry && !telemetry.loading && telemetry.drawCalls > 0;
  });
  await page.click('[data-action="info"]');
  await page.locator('a[href*="#demo-room-notices"]').waitFor();
  await page.locator('a[href*="heasarc.gsfc.nasa.gov"]').waitFor();
  assert.ok(files.has('catalog.json') && files.has('attributions.json'));
  assert.ok([...files].some(path => path.endsWith('.webp')), 'Cross-origin image');
  const room = await page.evaluate(() => window.__LOCUS_WEB__.engine.catalog.rooms.find(
    r => r.id === 'space.atrium-loft'));
  if (room.gzipParts?.length) {
    for (const part of room.gzipParts) assert.ok(files.has(part.url), part.url);
    assert.ok(!files.has(room.sceneUrl), 'Avoid duplicate transfer of the GLB');
  }
  const fieldView = await page.evaluate(() => window.__LOCUS_WEB__.engine.catalog.views.find(
    v => v.flexibleMotion?.gzipParts?.length));
  if (fieldView) {
    const field = fieldView.flexibleMotion;
    const enterField = async () => {
      files.clear();
      await page.goto(site + '/?room=' + room.id + '&view=' + fieldView.id + '&hour=12&motion=0');
      await page.waitForFunction(id => {
        const t = window.__LOCUS_WEB__?.engine.getTelemetry();
        return t?.viewId === id && !t.loading && t.drawCalls > 0;
      }, fieldView.id);
    };
    await enterField();
    for (const part of field.gzipParts) assert.ok(files.has(part.url), part.url);
    for (const url of field.urls) assert.ok(!files.has(url), 'Avoid duplicate field transfer');
    // A partial cache entry must switch back to the original, ordered
    // files, preserving the Room and the active View.
    await page.route(cdn + field.gzipParts[0].url, route => route.fulfill({
      body: Buffer.from([31,139]), contentType: 'application/octet-stream',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }), { times: 1 });
    await enterField();
    for (const url of field.urls) assert.ok(files.has(url), url);
    console.log('PASS: full motion field, packed delivery and incomplete stream fallback');
  }
  if (room.gzipParts?.length) {
    // A browser lacking gzip streams must still be able to open the Room.
    await page.addInitScript(() => Object.defineProperty(window,'DecompressionStream',{value:undefined}));
    await page.goto(site + '/?room=space.atrium-loft&view=destination.earth-from-space');
    await page.waitForFunction(() => {
      const telemetry = window.__LOCUS_WEB__?.engine.getTelemetry();
      return telemetry?.roomId === 'space.atrium-loft' && !telemetry.loading && telemetry.drawCalls > 0;
    });
  }
  assert.ok(files.has(room.sceneUrl), room.sceneUrl);
  assert.deepEqual(errors, []);
  console.log('PASS: standalone client, cross-origin models, textures and third-party credits');
} finally {
  await browser?.close();
  for (const server of servers) await server.close();
  await rm(outDir, { recursive: true, force: true });
}
