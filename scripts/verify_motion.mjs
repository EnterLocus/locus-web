// Inspect consecutive frames from the visible WebGL canvas. Input is
// through real controls only. Point at a release preview with its CDN.
import { chromium, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const base = process.argv[2] || 'http://127.0.0.1:4173/';
const out = process.env.MOTION_CAPTURE_DIR;
if (out) mkdirSync(out,{recursive:true});
const safari = process.env.ENGINE === 'webkit';
const browser = await (safari ? webkit : chromium).launch(safari ? {} : {
  channel:'chrome',args:['--mute-audio',...(process.platform === 'darwin'?['--use-angle=metal']:[])]
});
const errors = [];
async function open(page, search) {
  await page.goto(new URL('?sound=0&'+search,base).href, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const t=window.__LOCUS_WEB__?.engine.getTelemetry();
    return t && t.drawCalls>0 && !t.loading && !document.querySelector('.is-arriving');
  },null,{timeout:60000});
  await page.waitForTimeout(1250);
}
async function capture(p,name) {
  if(out) await p.screenshot({path:join(out,name+'.png')});
}
function observe(p) {
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{
    if (m.type()==='error'|| /GL_INVALID|INVALID_(VALUE|ENUM|OPERATION)|incomplete texture/i.test(m.text())) {
      errors.push(m.text().slice(0,240));
    }
  });
  p.on('response',r=>{if(r.status()>=400) errors.push([r.status(),r.url()]);});
}
const state=p=>p.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
async function frames(p,name,still=false) {
  const count=still ? 9 : 42;
  const {deltas,stills,brightness}=await p.evaluate(async({count,save})=>{
    const source=document.querySelector('.locus-canvas');
    const tile=document.createElement('canvas');
    tile.width=576;
    tile.height=Math.round(576*source.height/source.width);
    const ctx=tile.getContext('2d',{willReadFrequently:true});
    const deltas=[],stills=[];
    let prev,brightness=0;
    const next=()=>new Promise(done=>requestAnimationFrame(done));
    for(let i=0;i<count;i++){
      await next();
      ctx.drawImage(source,0,0,tile.width,tile.height);
      const data=ctx.getImageData(0,0,tile.width,tile.height).data;
      if(i===0) {
        for(let x=0;x<data.length;x+=4) brightness+=data[x+1];
        brightness/=data.length/4;
      }else{
        let delta=0;
        for(let x=0;x<data.length;x+=4) delta+=Math.abs(data[x+1]-prev[x+1]);
        deltas.push(delta*4/data.length);
      }
      if(save && [0,1,2,3,20,41].includes(i)) stills.push(tile.toDataURL('image/png').split(',')[1]);
      prev=data;
    }
    return {deltas,brightness,stills};
  },{count,save:!!out&&!still});
  stills.forEach((b,i)=>writeFileSync(join(out,name+'-'+i+'.png'),Buffer.from(b,'base64')));
  const seq=deltas.sort((a,b)=>a-b);
  console.log(name,'brightness',brightness.toFixed(2),'adjacent frames, median/max',
    seq[seq.length>>1].toFixed(4),seq.at(-1).toFixed(4));
  assert(brightness>1,name+' missing pixels');
  if(still)assert(seq.at(-1)<.08,'Paused disc or sky still changing');
  else {
    assert(seq.filter(x=>x>0).length>seq.length/2,name+' must animate');
    assert(seq.at(-1)<10,name+' abrupt full-frame change');
  }
}
try {
  const p=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'});
  observe(p);
  const loaded=[];
  p.on('response',r=>{if(r.url().includes('-orbit.'))loaded.push(r.url());});
  await open(p,'scene=event-horizon');
  assert.equal((await state(p)).viewId,'destination.black-hole-ring');
  assert.equal(loaded.length,1);
  await capture(p,'arrival');
  await frames(p,'ring');
  await p.click('[data-panel=sky]');
  await p.click('[data-motion]');
  assert(!(await state(p)).motionEnabled);
  await frames(p,'paused',true);
  const doppler=p.locator('[data-range=doppler]');
  await doppler.press('Home');
  assert.equal((await state(p)).disc.doppler,0);
  await p.waitForTimeout(350);
  await capture(p,'still');
  await doppler.press('End');
  await p.locator('[data-range=flow]').press('End');
  assert.deepEqual((await state(p)).disc,{flow:3,doppler:1});
  await p.click('[data-motion]');
  await p.waitForTimeout(550);
  await capture(p,'fast');
  await frames(p,'fast-flow');
  assert(!(await state(p)).vista);
  await p.click('[data-vista]');
  assert((await state(p)).vista);
  await p.click('[data-vista]');
  assert(!(await state(p)).vista);
  await p.click('[data-aim]');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(850);
  await capture(p,'find');
  await open(p,'scene=reef&vista=1&pitch=10');
  assert.equal((await state(p)).viewId,'destination.sunvault');
  assert.equal((await state(p)).disc,undefined);
  await capture(p,'reef');
  await frames(p,'fish');
  // Observe the phase passed to the GPU while driving only the visible UI.
  // Picking a Scene replays its arrival. A Room change leaves the View running.
  const phase=()=>p.evaluate(()=>window.__LOCUS_WEB__.engine.viewRenderer.swimTime);
  const waitForReef=room=>p.waitForFunction(id=>{
    const e=window.__LOCUS_WEB__.engine, s=e.getState();
    return s.roomId===id && s.viewId==='destination.sunvault' && !s.vista &&
      !e.getTelemetry().loading && !document.querySelector('.is-arriving');
  },room,{timeout:60000});
  const seen=await phase();
  await p.click('[data-panel=places]');
  await p.click('[data-scene-id=reef]');
  await waitForReef('space.horizon-atelier');
  assert((await phase())<seen,'the reef should replay its opening swim on selection');
  await p.click('[data-panel=places]');
  await p.click('#tab-rooms');
  const swimming=await phase();
  await p.click('[data-room-id="space.hilltop-villa"]');
  await waitForReef('space.hilltop-villa');
  assert((await phase())>=swimming,'room changes should preserve the current swim');
  await p.click('[data-panel=sky]');
  await p.click('[data-motion]');
  const frozen=await phase();
  await p.waitForTimeout(350);
  assert.equal(await phase(),frozen,'the school should stop when motion is paused');
  await open(p,'scene=snowy-alpine-ridge');
  assert.equal((await state(p)).viewId,'destination.snowy-alpine-ridge');
  assert.equal((await state(p)).air.weather,'snow');
  assert(!(await state(p)).vista);
  await capture(p,'ridge');
  await frames(p,'snow');
  await p.close();
  const phone=await browser.newPage({viewport:{width:390,height:718},hasTouch:true,isMobile:true,
    locale:'zh-CN',userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'});
  observe(phone);
  const tables=[];
  phone.on('response',r=>{if (r.url().includes('-orbit-small.'))tables.push(r.url());});
  await open(phone,'scene=event-horizon&lang=zh-Hans');
  assert.equal(tables.length,1);
  assert((await state(phone)).fov>=80);
  await capture(phone,'phone');
  await phone.tap('[data-panel=sky]');
  await phone.waitForTimeout(420);
  await capture(phone,'phone-flow');
  assert.equal((await phone.locator('[data-range=flow]').getAttribute('aria-label')),'流速');
  await phone.tap('[data-aim]');
  await phone.setViewportSize({width:844,height:390});
  await phone.waitForTimeout(880);
  assert((await state(phone)).fov<60);
  await capture(phone,'phone-landscape');
  await phone.close();
  assert.deepEqual(errors,[]);
  console.log('PASS Event Horizon, flow, beaming, pause, compact framing, reef and snow');
}finally{
  if(errors.length)console.error(errors.slice(0,8));
  await browser.close();
}
