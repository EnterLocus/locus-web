// Real browser journey through the release catalog. Keep the same selectors
// in English and localized UI and never mutate the viewer from the test.
import { chromium } from 'playwright';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const local = process.argv[2] ? null : await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
const base = new URL(process.argv[2] || 'http://127.0.0.1:'+local.httpServer.address().port+'/');
const browser = await chromium.launch({channel:'chrome',args:['--ignore-gpu-blocklist','--use-angle=metal','--mute-audio']});
const page=await browser.newPage({locale:'en-US', viewport:{width:1312,height:832}});
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error') errors.push(m.text().slice(0,250));});
page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
const pick=q=>page.locator(q);
const click=q=>pick(q).click({timeout:13000});
const panel=name=>click('[data-panel="'+name+'"]');
const state=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
const ready=view=>page.waitForFunction(view=>{
  const t=window.__LOCUS_WEB__?.engine.getTelemetry();
  return t && t.drawCalls>0 && !t.loading && (!view || t.viewId==='destination.'+view);
},view,{timeout:60000});
const close=()=>click('#locus-drawer-panel .locus-close-btn');
const scene=id=>click('[data-scene-id="'+id+'"]');
const setTime=async(k,on)=>{
  await click('[data-hour-preset="'+k+'"]');
  await page.waitForFunction(v=>window.__LOCUS_WEB__.engine.getState().lightsOn===v,on,{timeout:3000});
};
try {
  const presets=JSON.parse(await readFile('src/core/scenes.json','utf8'));
  await page.goto(base.href,{waitUntil:'domcontentloaded'});
  await ready('ocean-line');
  assert.equal((await state()).seatId,'cab');
  assert.equal(await pick('.locus-seat-label').innerText(),'Seat');
  const at=(await state()).journey.time;
  await page.waitForTimeout(300);
  assert((await state()).journey.time>at,'Ride must move on entry');
  await panel('places');
  assert.deepEqual(await pick('[data-scene-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.sceneId)),presets.map(s=>s.id));
  assert.equal(presets.length,17);
  assert(!presets.some(p=>['alpine-scriptorium','coastal-loggia'].includes(p.id)));
  assert.equal(presets.at(-1).room,'horizon-atelier');
  assert.deepEqual(presets.slice(0,4).map(p=>p.id),['ocean-line','crescent-shore','atrium-clouds','fireworks']);
  assert.deepEqual(presets.slice(-3).map(p=>p.id),['starry-night','orbit','event-horizon']);
  for(const [setting,value] of [['sky','fireworks'],['weather','rain'],['weather','snow']]) {
    assert.equal(presets.filter(p=>new URLSearchParams(p.params).get(setting)===value).length,1,value);
  }
  // Exercise the same path as visitors, including two different Rooms that
  // share a landscape. A stale Room or effect must not survive the switch.
  for(const [i,p] of presets.entries()){
    if(i) await panel('places');
    await scene(p.id);
    await page.waitForFunction(({room,view})=>{
      const e=window.__LOCUS_WEB__.engine, s=e.getState();
      return !e.getTelemetry().loading && s.roomId==='space.'+room && s.viewId==='destination.'+view;
    },p,{timeout:45000});
    const s=await state(), q=new URLSearchParams(p.params);
    assert(!s.vista,p.id);
    if(q.has('seat'))assert.equal(s.seatId,q.get('seat'),p.id);
    assert.equal(s.air.sky,q.get('sky')??'original',p.id);
    assert.equal(s.air.weather,q.get('weather')??'clear',p.id);
    if(q.has('lights'))assert.equal(s.lightsOn,q.get('lights')==='1',p.id);
    if(s.sunHour!==null && !['solar','lunar','fireworks'].includes(s.air.sky)) {
      assert.equal(s.air.cycle,600,p.id);
    }
    if(p.id==='cloud-promenade') {
      const tiers=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getCurrentRoom().repeatableModules);
      assert.equal(tiers.reduce((n,t)=>n+t.poses.length,0),75);
    }
  }
  await page.goto(new URL('?scene=coastal-loggia',base).href);
  await ready('sunlit-bay');
  assert.equal((await state()).roomId,'space.mediterranean-loggia');
  await page.goto(new URL('?scene=alpine-scriptorium',base).href);
  await ready('alpine-ridge');
  assert.equal((await state()).roomId,'space.alpine-scriptorium');
  await panel('seats');
  // The reviewed Room's safe head volume is centred at the Atlas desk.
  // A rotated mesh's enclosing box used to put the wing chair in a wall.
  for(const [seat,x] of [['atlas',.115],['summit',5.926]]){
    await click('[data-seat-id="seat.'+seat+'"]');
    await page.waitForFunction(id=>window.__LOCUS_WEB__.engine.getState().seatId===id,'seat.'+seat);
    const pose=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getTelemetry().seatPose);
    assert(Math.abs(pose.x-x)<.001,seat+' X coordinate');
  }
  await page.keyboard.press('Escape');
  console.log('PASS all 17 Places cards and both archived bookmarks load Rooms, seats, Views and weather');
  await panel('places');
  await click('#tab-views');
  assert.equal(await pick('[data-view-id]').count(),21);
  await click('#tab-rooms');
  assert.equal(await pick('[data-room-id]').count(),20);
  await pick('[data-panel-search]').fill('cafe');
  await pick('[data-room-id="space.sunlit-cafe"]').waitFor();
  await close();
  await panel('places');
  const activeTab=async tab=>assert.equal(await pick('#tab-'+tab).getAttribute('aria-selected'),'true');
  await activeTab('rooms');
  assert.equal(await pick('[data-panel-search]').inputValue(),'');
  assert.equal(await pick('[data-room-id]').count(),20);
  await click('[data-room-id="space.horizon-atelier"]');
  await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().roomId==='space.horizon-atelier');
  await panel('seats');
  await close();
  await panel('places');
  await activeTab('rooms');
  await page.reload({waitUntil:'domcontentloaded'});
  await ready();
  await panel('places');
  await activeTab('rooms');
  await pick('#tab-rooms').press('ArrowRight');
  await close();
  await panel('places');
  await activeTab('views');
  await click('#tab-scenes');
  console.log('PASS Places remembers tab on selection, Seat, reload and key navigation');
  await scene('crescent-shore');
  await ready('sunlit-bay');
  const coast = await state();
  assert(!coast.vista && coast.roomId==='space.horizon-atelier' && coast.seatId==='terrace-lounge');
  await panel('places');
  await scene('fireworks');
  await ready('tropical-shallow-bay');
  const first=await state();
  assert(first.air.sky==='fireworks' && first.air.playing && !first.vista && first.roomId==='space.hilltop-villa');
  assert(first.air.progress>=.835 && first.air.progress<.93,'Start in the finale');
  await panel('sky');
  await click('[data-play]');
  const paused=(await state()).air;
  assert(!paused.playing);
  await page.waitForTimeout(270);
  assert.equal((await state()).air.progress,paused.progress);
  await click('[data-play]');
  await page.waitForTimeout(240);
  assert.notEqual((await state()).air.progress,paused.progress);
  await close();
  console.log('PASS train, full curated catalog, search, shore and fireworks playback');

  await page.goto(new URL('?room=space.horizon-atelier&view=destination.alpine-ridge&hour=13',base).href);
  await ready('alpine-ridge');
  await panel('atmosphere');
  assert.equal(await pick('[data-light-mode="auto"]').getAttribute('aria-pressed'),'true');
  assert.equal(await pick('[data-range="hour"]').count(),0);
  await close();
  await panel('sky');
  assert.equal(await pick('[data-range="hour"]').count(),1);
  await setTime('night',true);
  await setTime('day',false);
  await close();
  await panel('atmosphere');
  await click('[data-light-mode="off"]');
  await close();
  await panel('sky');
  await setTime('night',false);
  await click('[data-weather="rain"]');
  assert.equal((await state()).air.weather,'rain');
  await close();
  await panel('atmosphere');
  await click('[data-light-mode="auto"]');
  assert((await state()).lightsOn,'Auto must adopt night when explicitly enabled');
  await close();
  console.log('PASS one time control, dusk, dawn, manual and automatic lighting, rain');

  const name='Quiet <b>cove</b> ' + 'a'.repeat(39);
  await panel('places');
  for(const n of [1,2,3,4]) {
    await click('[data-new-scene]');
    await pick('[data-save-scene] input').fill(name+n);
    await pick('[data-save-scene] input').press('Enter');
    await pick('[data-remove]').nth(n-1).waitFor();
  }
  const saved='[data-scene-id^="saved-"]';
  assert.equal(await pick(saved+' b').count(),0);
  for(const [width,height] of [[690,375],[320,568],[390,844],[1400,860]]) {
    await page.setViewportSize({width,height});
    await pick(saved).last().scrollIntoViewIfNeeded();
    const rects=await pick(saved).evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().toJSON()));
    for(let i=0;i<rects.length;i++){
      const r=rects[i];
      assert(r.x>=0 && r.right<=width,'Scene outside viewport at '+width);
      for(const b of rects.slice(i+1)) assert(r.right+6<=b.left || r.bottom+6<=b.top,'Overlapping Scenes at '+width);
    }
  }
  await close();
  await panel('settings');
  await pick('[data-language]').selectOption('zh-Hans');
  await page.goto(base.href,{waitUntil:'domcontentloaded'});
  await ready('ocean-line');
  assert.equal(await page.locator('html').getAttribute('lang'),'zh-Hans');
  await panel('places');
  assert.equal(await pick(saved).count(),4);
  await pick(saved).first().click();
  await ready('alpine-ridge');
  assert.equal((await state()).air.weather,'rain');
  assert.equal((await state()).lightsOn,true);
  await panel('places');
  await pick('[data-remove]').first().click();
  assert.equal(await pick(saved).count(),4);
  await click('[data-remove].confirm');
  assert.equal(await pick(saved).count(),3);
  console.log('PASS escaped titles, compact tile layout, persistence, restoration, removal and language');

  for(const [id,view] of Object.entries({
    'crescent-shore':'sunlit-bay','shallow-bay-lighthouse':'tropical-shallow-bay',
    fireworks:'tropical-shallow-bay',totality:'celestial-cloud-sea',
  })) {
    await page.goto(new URL('?scene='+id,base).href,{waitUntil:'domcontentloaded'});
    await ready(view);
    const s=await state();
    assert(!s.vista && s.lightsOn,id);
    if(id==='crescent-shore')assert.equal(s.roomId,coast.roomId);
    if(id==='shallow-bay-lighthouse')assert(s.roomId==='space.lighthouse-lantern-room' && !s.position);
    if(id==='fireworks')assert(s.air.sky==='fireworks' && s.roomId===first.roomId);
    if(id==='totality'){
      assert(s.air.playing && s.air.progress<.08 && s.air.solarElevation===15);
      assert(s.fov>=60 && s.pitchDeg<10 && s.roomId==='space.moon-viewing-tea-deck');
      await page.waitForTimeout(400);
      assert((await state()).air.progress>s.air.progress,'An entry into the eclipse should play');
      await panel('sky');
      await click('[data-sky="original"]');
      assert.equal((await state()).air.cycle,600,'Return from a direct timed show to the default day length');
      await close();
    }
  }
  await page.goto(new URL('?scene=reef&disabledLamp=window-desk-lamp&disabledLamp=dining-pendant',base).href,
    {waitUntil:'domcontentloaded'});
  await ready('sunvault');
  const cold=await state();
  assert.equal(cold.roomId,'space.horizon-atelier');
  assert.equal(cold.interactiveStates['hearth-fire'],'off');
  assert.deepEqual(cold.disabledLuminaires,['window-desk-lamp','dining-pendant']);
  await panel('places');
  await scene('fireworks');
  await ready('tropical-shallow-bay');
  assert.deepEqual((await state()).disabledLuminaires,[]);
  await panel('places');
  await scene('reef');
  await ready('sunvault');
  assert.deepEqual((await state()).interactiveStates,cold.interactiveStates);
  console.log('PASS cold and in-page Scenes agree on fire controls, repeated lamp choices and reset');
  assert.deepEqual(errors,[]);
  console.log('PASS direct links and browser console');
} finally {
  await browser.close();
  if(local) await local.close();
}
