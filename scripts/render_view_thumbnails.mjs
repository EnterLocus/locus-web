// Publish View-only photographs with the Web catalog. Operates only on a
// disposable CDN build. Pass a local preview to take photographs, or the
// reviewed release CDN directory to restore its exact WebPs for packaging.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [source, target] = process.argv.slice(2);
assert(source && target, 'Usage: node scripts/render_view_thumbnails.mjs <local-url|archived-cdn> <staged-cdn>');
const origin = /^https?:/.test(source) ? new URL(source) : null;
if (origin) assert(['127.0.0.1', 'localhost'].includes(origin.hostname));
else assert.notEqual(resolve(source), resolve(target));
const shots = [
  ['tropical-shallow-bay', 13.3, 144, -11, 61],
  ['chalk-dune-dawn', 6.48, -148, -4, 55],
];

async function capture(page, id, hour, yaw, pitch, fov) {
  const url = new URL(origin);
  url.search = new URLSearchParams({
    room:'space.moon-viewing-tea-deck', seat:'seat.moon-tea-table', view:id,
    vista:1, motion:0, sound:0, arc:'equinox', hour, yaw, pitch, fov,
  });
  await page.goto(url.href, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const t=window.__LOCUS_WEB__?.engine.getTelemetry();
    return t?.drawCalls && !t.loading && !document.querySelector('.is-arriving');
  });
  const result = await page.evaluate(async () => {
    const e=window.__LOCUS_WEB__.engine;
    await new Promise(done=>requestAnimationFrame(done));
    const state=e.getState();
    const canvas=document.createElement('canvas');
    canvas.width=640;
    canvas.height=360;
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingQuality='high';
    e.renderer.render(e.scene,e.camera);
    ctx.drawImage(e.renderer.domElement,0,0,canvas.width,canvas.height);
    return {state, image:canvas.toDataURL('image/webp',.92)};
  });
  assert.equal(result.state.viewId,id);
  assert(result.state.vista && !result.state.motionEnabled);
  assert(result.image.startsWith('data:image/webp;base64,'));
  return Buffer.from(result.image.split(',')[1],'base64');
}

const catalogPath=join(target,'catalog.json');
const matrixPath=join(target,'support-matrix.json');
let catalog=await readFile(catalogPath,'utf8');
const matrix=await readFile(matrixPath,'utf8');
const total=JSON.parse(matrix).totalAssetBytes;
const approved=origin ? [] : JSON.parse(await readFile(join(source,'catalog.json'))).views;
const browser=origin && await chromium.launch({channel:'chrome',args:['--ignore-gpu-blocklist','--mute-audio']});
const changes=[];
try {
  const page=await browser?.newPage({viewport:{width:2560,height:1440}});
  if (page) {
    const served=await page.request.get(new URL('cdn/catalog.json',origin).href);
    assert.equal((await served.text())===catalog,true,'Preview must match staged catalog');
  }
  const {views}=JSON.parse(catalog);
  for (const [slug,...pose] of shots) {
    const id='destination.'+slug;
    const view=views.find(v=>v.id===id);
    const old=view.thumbnailUrl;
    const prefix='assets/view-'+slug+'-thumb.';
    const valid=path=>path?.startsWith(prefix) && /^[0-9a-f]{10}\.webp$/.test(path.slice(prefix.length));
    assert(valid(old) && catalog.split(old).length===2,'Expected a dedicated thumbnail for '+id);
    const saved=approved.find(v=>v.id===id);
    if (!page) assert(valid(saved?.thumbnailUrl) && saved.downloadVersion===view.downloadVersion,id);
    const bytes=page ? await capture(page,id,...pose) : await readFile(join(source,saved.thumbnailUrl));
    const name=prefix+createHash('sha256').update(bytes).digest('hex').slice(0,10)+'.webp';
    if (!page) assert.equal(name,saved.thumbnailUrl);
    if (name!==old) changes.push({old,name,bytes});
  }
} finally { await browser?.close(); }

// Preserve all unrelated bytes, including Python's JSON float formatting.
let nextTotal=total;
for (const {old,name,bytes} of changes) {
  nextTotal+=bytes.length-(await readFile(join(target,old))).length;
  await writeFile(join(target,name),bytes);
  catalog=catalog.replace(old,name);
  console.log(name,bytes.length);
}
if (changes.length) {
  const updated=matrix.replace(/("totalAssetBytes":\s*)\d+/,(_,key)=>key+nextTotal);
  assert.equal(JSON.parse(updated).totalAssetBytes,nextTotal);
  await writeFile(catalogPath,catalog);
  await writeFile(matrixPath,updated);
  for (const {old} of changes) await unlink(join(target,old));
}
