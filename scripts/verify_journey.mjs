// Run against a built site (or pass a preview URL). FULL_RIDE=1 traverses
// the complete authored track with real frame times, without fast-forward.
import assert from 'node:assert/strict';
import { screenDelta } from './screen_delta.mjs';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const server = process.argv[2] ? null : await preview({configFile:false, preview:{host:'127.0.0.1',port:0}});
const base = process.argv[2] || 'http://127.0.0.1:'+server.httpServer.address().port+'/';
const kind = process.env.ENGINE || 'chrome';
const browser = await ({chrome:chromium,firefox,webkit})[kind].launch(kind==='chrome' ?
  {channel:'chrome',args:['--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist']} :
  kind==='firefox' ? {firefoxUserPrefs:{'webgl.force-enabled':true}} : {});
const errors = [];
const state = p=>p.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
const ready = p=>p.waitForFunction(()=>{
  const t=window.__LOCUS_WEB__?.engine?.getTelemetry();
  return t && !t.loading && t.drawCalls>0;
},null,{timeout:60000});
const trip = p=>p.waitForFunction(()=>{
  const e=window.__LOCUS_WEB__?.engine;
  return e?.getState()?.journey && e?.getTelemetry()?.drawCalls>0 && !e?.getTelemetry()?.loading;
},null,{timeout:60000});
const news = async(url) => {
  const p = await browser.newPage({viewport:{width:1360,height:810}});
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(-340));});
  p.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
  await p.goto(url,{waitUntil:'domcontentloaded'});
  await ready(p);
  return p;
};
// Read the moving solid from the rendered dial, independently of HUD text.
// A small annulus misses the brass hub and printed ticks. The other gauge
// is a fixed pressure indicator and must not rotate with it.
async function readDial(page) {
  const bytes = await page.screenshot({clip:{x:496,y:447,width:380,height:130}});
  return page.evaluate(async uri=>{
    const img=new Image();
    img.src=uri;
    await img.decode();
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.canvas.width=380;
    ctx.canvas.height=130;
    ctx.drawImage(img,0,0);
    const {data}=ctx.getImageData(0,0,380,130);
    return [75.2,291.7].map(center=>{
      let sx=0, sy=0;
      for(let y=34;y<=98;y++) for(let x=Math.round(center)-31;x<=center+31;x++) {
        const dx=x+.5-center, dy=y+.5-66.5, dist=Math.hypot(dx,dy);
        if(dist<13||dist>27)continue;
        const k=4*(380*y+x);
        const dark=Math.max(0,108-(data[k]+data[k+1]+data[k+2])/3);
        sx+=dx*dark;
        sy+=dy*dark;
      }
      return Math.hypot(sx,sy)>1000?Math.round(Math.atan2(sx,-sy)*180/Math.PI):null;
    });
  },'data:image/png;base64,'+bytes.toString('base64'));
}
// Compare only the water below the horizon, outside the poles, HUD and cab.
// A stopped vehicle should leave ripples alive. Pausing the world freezes them.
const waterDelta=p=>screenDelta(p,{x:784,y:339,width:246,height:98});

async function coast(news,base) {
  const p=await news(new URL('?room=space.ocean-line-car&view=destination.ocean-line&seat=sea&yaw=-80&pitch=-7&at=27&hold=1',base).href);
  await trip(p);
  await p.keyboard.press('h');
  await p.waitForTimeout(1440);
  const ripple=await waterDelta(p);
  assert.equal((await state(p)).journey.time,27);
  await p.keyboard.press('p');
  await p.waitForTimeout(380);
  const still=await waterDelta(p);
  console.log('Water change at rest / global pause',ripple.toFixed(3),still.toFixed(3));
  assert(ripple>.15 && still<.05, 'Train stop and global pause must be independent');
  await p.close();
}

async function gauges(news,base) {
  const p=await news(new URL('?room=space.ocean-line-car&view=destination.ocean-line&seat=cab&pitch=-17&hold=1&at=2',base).href);
  await p.keyboard.press('j');
  const gauges=[];
  for(const speed of [0,.5,1,1.5,0]) {
    if((speed===0 && gauges.length) || speed===.5)await p.click('[data-ride-play]');
    if(speed!==0)await p.click('[data-speed="'+speed+'"]');
    await p.waitForTimeout(930);
    gauges.push(await readDial(p));
  }
  console.log('Cab needles (degrees)',JSON.stringify(gauges));
  for(const [i,expected] of [-135,-91,-48,-4,-135].entries()) {
    const [pointer,pressure]=gauges[i];
    assert(pointer!=null && Math.abs(pointer-expected)<12,'Unexpected speedometer angle at step '+i);
    assert(pressure!=null && Math.abs(pressure-gauges[0][1])<3,'Pressure gauge moved');
  }
  console.log('PASS Rendered mechanical pointer follows all four speeds and returns to zero');
  await p.close();
}

// Use a real painted sky, not the photographic sky mask. At totality a
// faint cloud may occlude the corona but cannot reveal the solar disk.
async function skyVisit(news,base) {
  const p=await news(new URL('?room=space.ocean-line-car&view=destination.ocean-line&seat=sea&yaw=-73&pitch=-4&at=31&hold=1&hour=23&lights=1&weather=rain&cycle=0',base).href);
  await trip(p);
  const prior = await state(p);
  await p.keyboard.press('k');
  await p.click('[data-sky=solar]');
  const progress = p.locator('[data-range=progress]');
  const bounds = await progress.boundingBox();
  await progress.click({position:{x:bounds.width/2,y:bounds.height/2}});
  await p.keyboard.press('Escape');
  await p.waitForTimeout(780);
  const focused = await state(p);
  assert(focused.vista && focused.sunHour===12 && focused.air.weather==='clear' &&
    Math.abs(focused.air.progress-.5)<.012,'Automatic framing clears the roof, time and rain');
  const image = await p.screenshot({clip:{x:660,y:385,width:40,height:40}});
  const radiance=await p.evaluate(async uri=>{
    const img=new Image();
    img.src=uri;
    await img.decode();
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.drawImage(img,0,0);
    const data=ctx.getImageData(0,0,40,40).data;
    let dark=0, bright=0;
    for(let i=0;i<data.length;i+=4) {
      if(data[i]<9) dark++;
      if(data[i]>41) bright++;
    }
    return {dark,bright};
  },'data:image/png;base64,'+image.toString('base64'));
  console.log('Painted totality clipped / bright centre pixels',radiance);
  assert(radiance.dark<100 && radiance.bright<60,'The Moon blocks the Sun across thin clouds');
  await p.keyboard.press('k');
  await p.click('[data-sky=original]');
  const back=await state(p);
  for(const k of ['sunHour','seatId','position','fov','yawDeg','pitchDeg','vista','journey']) {
    assert.deepEqual(back[k],prior[k],'Restore '+k+' after an eclipse');
  }
  assert.equal(back.air.weather,'rain','Restore rain after the sky clears');
  await p.click('[data-sky=lunar]');
  await p.keyboard.press('Escape');
  await p.mouse.move(430,250);
  await p.mouse.down();
  await p.mouse.move(540,290,{steps:7});
  await p.mouse.up();
  const moved=await state(p);
  assert(Math.abs(moved.pitchDeg-27)>1);
  await p.keyboard.press('k');
  await p.click('[data-sky=original]');
  const here=await state(p);
  assert.equal(here.pitchDeg,moved.pitchDeg,'Leave deliberate camera changes intact');
  assert.equal(here.vista,moved.vista);
  await p.close();
  console.log('PASS Painted eclipse, return to night train and deliberate look-around');
}

try {
  await skyVisit(news,base);
  await coast(news,base);
  await gauges(news,base);
  const p = await news(base+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay&hour=12');
  await p.click('[data-panel=places]');
  await p.click('[data-scene-id=ocean-line]');
  await trip(p);
  const start = await state(p);
  assert.equal(start.seatId,'cab');
  assert.equal(start.pitchDeg,-12);
  assert(start.motionEnabled && !start.vista && !start.journey.paused);
  await p.waitForTimeout(800);
  assert((await state(p)).journey.time>start.journey.time+.3);
  console.log('PASS Board the moving train from curated scenes');
  await p.keyboard.press('j');
  await p.click('[data-ride-play]');
  const at=(await state(p)).journey.time;
  await p.waitForTimeout(420);
  assert.equal((await state(p)).journey.time,at);
  assert.equal(await p.textContent('[data-trip-speed]'),'0.0 km/h');
  await p.click('[data-speed="1.5"]');
  const slider=p.locator('input[data-range=at]');
  await slider.focus();
  await p.keyboard.press('End');
  await p.keyboard.press('ArrowLeft');
  assert((await state(p)).journey.time > 239.5);
  await p.click('[data-action="share"]');
  await p.waitForFunction(()=>location.search.includes('hold=1'));
  const link = p.url();
  await p.close();
  const q=await news(link);
  await trip(q);
  assert.equal((await state(q)).journey.speed,1.5);
  assert((await state(q)).journey.paused);
  assert((await state(q)).journey.time>239.5);
  console.log('PASS Position, speed and pause survive sharing to a clean profile');
  await q.keyboard.press('j');
  await q.click('[data-ride-play]');
  await q.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().journey?.time<2);
  assert.equal(await q.textContent('[data-trip-speed]'),'48.6 km/h');
  await q.click('[data-speed="1"]');
  await q.click('[data-restart]');
  await q.keyboard.press('Escape');
  await q.keyboard.press('p');
  assert.equal((await state(q)).motionEnabled,false);
  const stopped = (await state(q)).journey.time;
  await q.waitForTimeout(250);
  assert.equal((await state(q)).journey.time,stopped);
  await q.keyboard.press('p');
  console.log('PASS Last frame wraps, restart plays, global pause still works');
  if (process.env.FULL_RIDE) {
    const info = await q.evaluate(async()=>{
      const e=window.__LOCUS_WEB__.engine;
      const start=performance.now(), samples=[];
      let maxJump=0, last=e.getState().journey.time, wraps=0;
      let prev=start, minTriangles=Infinity, maxTriangles=0;
      while (performance.now()-start<300000 && !wraps) {
        const t=await new Promise(requestAnimationFrame);
        const x=e.getState().journey.time, telemetry=e.getTelemetry();
        if (last>239&&x<1) wraps++;
        else maxJump=Math.max(maxJump,Math.abs(x-last));
        minTriangles=Math.min(telemetry.triangles,minTriangles);
        maxTriangles=Math.max(telemetry.triangles,maxTriangles);
        if(t>prev) samples.push(t-prev);
        prev=t;last=x;
      }
      samples.sort((a,b)=>a-b);
      return {elapsed:(performance.now()-start)/1000,frames:samples.length,wraps,
        p95:samples[Math.floor(samples.length*.95)],p99:samples[Math.floor(samples.length*.99)],
        maxJump,minTriangles,maxTriangles};
    });
    console.log('Trip recorded',info);
    assert.equal(info.wraps,1);
    assert(info.maxJump<=.101 && info.minTriangles>0 && info.minTriangles!==info.maxTriangles);
  }
  await q.keyboard.press('r');
  await q.click('[data-panel=places]');
  await q.click('[data-places-tab=views]');
  await q.click('[data-view-id="destination.alpine-ridge"]');
  await q.waitForFunction(()=>!window.__LOCUS_WEB__.engine.getState().journey);
  await q.keyboard.press('Escape');
  await q.keyboard.press('j');
  await trip(q);
  assert((await state(q)).journey.time<10);
  console.log('PASS Unload, keyboard boarding and fresh clock');
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  await server?.close();
}
