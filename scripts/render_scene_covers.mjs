// Capture the same public presets the viewer opens. Run against the local
// dev server after syncing the reviewed catalog, before packaging the site.
import { chromium } from 'playwright';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173/');
assert(['localhost','127.0.0.1'].includes(origin.hostname));
const presets = JSON.parse(await readFile('src/core/scenes.json'));
const catalog = JSON.parse(await readFile('public/cdn/catalog.json'));
const installed = new Set([...catalog.rooms, ...catalog.views].map(place => place.id));
const selected = new Set(process.argv[3]?.split(',').filter(Boolean));
for (const id of selected) assert(presets.some(p => p.id === id), `Unknown scene ${id}`);
const dest='public/places';
await mkdir(dest,{recursive:true});
const browser=await chromium.launch({channel:'chrome',args:['--enable-webgl','--use-angle=metal','--ignore-gpu-blocklist','--mute-audio']});
try {
  const page=await browser.newPage({viewport:{width:1408,height:825}});
  page.on('pageerror',e=>{throw e});
  for (const preset of presets) {
    if (selected.size && !selected.has(preset.id)) continue;
    if (!installed.has('space.' + preset.room) || !installed.has('destination.' + preset.view)) {
      assert(!selected.size, `Scene dependencies not installed for ${preset.id}`);
      continue;
    }
    const q=new URLSearchParams(preset.params);
    // A card can show a later moment or the building from outside. It
    // must use the same Room, View and effects as the visitor enters.
    for (const [key,value] of new URLSearchParams(preset.coverParams)) {
      assert(['pos','pitch','yaw','fov','hour','progress'].includes(key), 'Invalid cover parameter '+key);
      q.set(key,value);
    }
    q.set('room','space.'+preset.room);
    q.set('view','destination.'+preset.view);
    q.set('sound','0');
    q.set('cycle','0');
    if (q.has('sky') && q.has('progress')) q.set('play','0');
    // Render the full-size arrival photo at its actual desktop resolution.
    if (preset.id==='ocean-line') await page.setViewportSize({width:2256,height:1320});
    else await page.setViewportSize({width:1408,height:825});
    await page.goto(origin+'?'+q,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>{
      const t=window.__LOCUS_WEB__?.engine.getTelemetry();
      return t && t.drawCalls && !t.loading;
    },null,{timeout:45000});
    await page.waitForTimeout(1050);
    const [state,cover]=await page.evaluate(()=>{
      const e=window.__LOCUS_WEB__.engine;
      return [e.getState(),e.captureCover()];
    });
    assert.equal(state.roomId,q.get('room'));
    assert.equal(state.viewId,q.get('view'));
    assert.equal(state.vista,q.get('vista')==='1');
    assert.equal(state.vista,false,'Featured scenes should always start inside an active Room');
    if (q.has('progress')) assert.equal(state.air.progress,Number(q.get('progress')));
    if (q.has('pos')) assert.deepEqual(state.position,q.get('pos').split(',').map(Number));
    if (q.has('seat')) assert.equal(state.seatId,q.get('seat'));
    if (q.has('sky')) assert.equal(state.air.sky,q.get('sky'));
    for (const [key,value] of q) {
      if (key.startsWith('control.')) assert.equal(state.interactiveStates[key.slice(8)],value,key);
    }
    assert(cover.startsWith('data:image/webp;base64,'));
    const buffer=Buffer.from(cover.split(',')[1],'base64');
    assert(buffer.length>550);
    await writeFile(dest+'/'+preset.id+'.webp',buffer);
    if (preset.id==='ocean-line') {
      // A full-bleed cover for the opening state. No HUD or added imagery.
      const image=await page.evaluate(()=>{
        const e=window.__LOCUS_WEB__.engine;
        e.captureCover();
        return e.renderer.domElement.toDataURL('image/webp',.91);
      });
      await writeFile(dest+'/ocean-line-full.webp',Buffer.from(image.split(',')[1],'base64'));
    }
    console.log(preset.id,buffer.length);
  }
} finally { await browser.close(); }
