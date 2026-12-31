// Exercise the shipped browser UI with real keyboard/pointer/touch events.
// Only the device boundary (Gamepad API) is synthetic. The XR harness tests
// stereo presentation separately. Run after building the local static site.
import assert from 'node:assert/strict';
import { screenDelta } from './screen_delta.mjs';
import {chromium, firefox, webkit} from 'playwright';
import {preview} from 'vite';

const server = process.argv[2] ? null : await preview({configFile:false,
  preview:{host:'127.0.0.1',port:0}});
const base = process.argv[2] || 'http://127.0.0.1:'+server.httpServer.address().port+'/';
const kind = process.env.ENGINE || 'chrome';
const browser = await ({chrome:chromium,firefox,webkit})[kind].launch(kind==='chrome' ?
  {channel:'chrome',args:['--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist']} :
  kind==='firefox' ? {firefoxUserPrefs:{'webgl.force-enabled':true}} : {});
const errors=[];
const check = (ok,what) => {assert.ok(ok,what);console.log('PASS',what);};
const state=p=>p.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
async function ready(page,url=base) {
  page.on('pageerror',err=>errors.push(String(err)));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,360));});
  page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
  page.setDefaultTimeout(15000);
  await enter(page,url);
}

async function enter(page,url) {
  await page.goto(url, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const t=window.__LOCUS_WEB__?.engine?.getTelemetry();
    return t && !t.loading && t.drawCalls>0;
  },null,{timeout:45000}).catch(async error=>{
    const status = await page.evaluate(()=>({
      screen:document.body.innerText.slice(0,320),
      telemetry:window.__LOCUS_WEB__?.engine?.getTelemetry(),
    })).catch(()=>null);
    console.error('Entry did not finish',url,status,errors.slice(-5));
    throw error;
  });
}

async function pressFor(page,key,t=240) {
  await page.keyboard.down(key);
  await page.waitForTimeout(t);
  await page.keyboard.up(key);
}

async function drag(p,selector,from,to) {
  const el=p.locator(selector);
  await el.scrollIntoViewIfNeeded();
  const box=await el.boundingBox();
  const x=box.x+box.width*from, y=box.y+.5*box.height;
  await p.mouse.move(x,y);
  await p.mouse.down();
  await p.mouse.move(box.x+box.width*to,y,{steps:10});
  await p.mouse.up();
}

try {
  const p=await browser.newPage({viewport:{width:1320,height:864}});
  await p.addInitScript(()=>{
    window.pad={connected:true,index:0,mapping:'standard',axes:[0,0,0,0],
      buttons:Array.from({length:16},()=>({value:0,pressed:false}))};
    Object.defineProperty(navigator,'getGamepads',{value:()=>[window.pad]});
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});
  });
  const requests = [];
  p.on('request',r=>requests.push(r.url()));
  await ready(p,base+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay&hour=12');
  const survey = await p.evaluate(()=>window.__LOCUS_WEB__.engine.catalog.sharedSky);
  const plateCount = path=>requests.filter(url=>url.endsWith('/'+path)).length;
  if (survey) check(!Object.values(survey).some(plateCount),'Daylight opens without downloading night maps');
  const start=await state(p);
  const key=k=>p.keyboard.press(k);
  const click=sel=>p.locator(sel).first().click();
  await p.mouse.move(312,242);
  await p.mouse.wheel(0,-2600);
  await p.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().fov===18);
  await p.mouse.dblclick(312,242);
  check((await state(p)).fov===62,'Zoom for sky details and restore the standard field of view');
  await pressFor(p,'w');
  const walking=await state(p);
  check(walking.position && walking.seatId===start.seatId,'W moves without selecting another seat');
  await pressFor(p,'ArrowLeft');
  check(Math.abs((await state(p)).yawDeg-start.yawDeg)>1,'Arrow key turns the camera');
  await pressFor(p,'e');
  let s=await state(p);
  check(s.flying && s.position[1]>walking.position[1],'Rise above the floor');
  await key('r');
  check(!(await state(p)).position && !(await state(p)).flying,'Recover with R');
  await key('?');
  const allKeys=await p.locator('.keyboard-guide').evaluate(el=>{
    const body=el.closest('.locus-panel-body');
    const keys = Array.from(el.querySelectorAll('kbd'), k=>k.textContent);
    return body.scrollHeight<=body.clientHeight+1 && !keys.includes('G') &&
      ['W','E','Q','R','J','K','O','P','F','Esc'].every(key=>keys.includes(key));
  });
  check(allKeys,'Movement and scene shortcuts visible together at desktop size');
  await click('[data-guide=Gamepad]');
  check(await p.getByText('Left / right stick').isVisible(),'Gamepad hints');
  await pressFor(p,'w');
  check(!(await state(p)).position,'No unintended walking in the help panel');
  await key('Escape');
  await p.evaluate(()=>{window.pad.axes=[-.03,.09,0,0];});
  await p.waitForTimeout(170);
  check(!(await state(p)).position,'Controller drift rejected');
  await p.evaluate(()=>{window.pad.axes=[0,-.88,.65,0];});
  await p.waitForTimeout(280);
  await p.evaluate(()=>{window.pad.axes=[0,0,0,0];});
  s=await state(p);
  check(s.position && s.yawDeg>1,'Gamepad moves and looks simultaneously');
  await p.evaluate(()=>{window.pad.buttons[1].pressed=true;});
  await p.waitForTimeout(160);
  check(!(await state(p)).position,'Gamepad B returns to seat');
  await p.evaluate(()=>{window.pad.buttons[1].pressed=false;});
  await key('k');
  await click('.sun-path summary');
  await click('[data-arc=winter]');
  await click('[data-dawn]');
  s=await state(p);
  check(s.air.arc==='winter' && s.sunHour>6.5 && s.sunHour<8.25 && s.pitchDeg>3,
    'Winter sun appears above the morning horizon');
  await click('[data-arc=summer]');
  await click('[data-dusk]');
  s=await state(p);
  check(s.air.arc==='summer' && s.sunHour>18 && s.sunHour<19 && s.pitchDeg>3,
    'Summer sunset is later than the equinox');
  await click('.sun-path summary');
  await click('[data-cycle="120"]');
  const before=(await state(p)).sunHour;
  await p.waitForTimeout(420);
  check((await state(p)).sunHour>before,'Day clock advances');
  await drag(p,'[data-range=hour]',.8,.27);
  s=await state(p);
  check(!s.air.cycle && s.sunHour>5.5 && s.sunHour<7.9,'Scrub through dawn and take control of time');
  await click('[data-weather=rain]');
  await drag(p,'[data-range=amount]',.27,.9);
  check((await state(p)).air.amount>.79,'Drag intensity continuously');
  await click('[data-weather=snow]');
  check((await state(p)).air.weather==='snow','Switch weather');
  await click('[data-surf="1"]');
  await drag(p,'[data-range=swell]',.12,.93);
  s=await state(p);
  check(s.air.surf && s.air.swell>1.75,'Switch on surf and increase swell');
  await click('[data-sky=solar]');
  await p.waitForTimeout(340);
  s=await state(p);
  check(s.air.progress>0 && s.air.weather==='clear' && s.sunHour===12,'Solar transit starts in a clear noon sky');
  await click('[data-play]');
  const held=(await state(p)).air.progress;
  await p.waitForTimeout(170);
  check((await state(p)).air.progress===held,'Hold eclipse');
  await drag(p,'[data-range=progress]',.25,.5);
  check(Math.abs((await state(p)).air.progress-.5)<.02,'Scrub to totality');
  const framed=await state(p);
  await key('Escape');
  await p.mouse.move(312,242);
  await p.mouse.wheel(0,-2600);
  await p.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().fov===18);
  await p.mouse.dblclick(312,242);
  const pulledBack=await state(p);
  check(framed.pitchDeg>20 && pulledBack.fov===62 && pulledBack.pitchDeg===framed.pitchDeg &&
    pulledBack.yawDeg===framed.yawDeg,'Keep the eclipse in view when resetting zoom');
  await key('k');
  await click('[data-play]');
  await p.waitForTimeout(230);
  check((await state(p)).air.progress>.5,'Resume eclipse');
  await click('[data-sky=lunar]');
  await drag(p,'[data-range=progress]',.75,.5);
  s=await state(p);
  check(s.air.sky==='lunar' && s.sunHour===0 && !s.air.playing,'Lunar transit at midnight');
  await key('Escape');
  await key('o');
  await pressFor(p,'e');
  await pressFor(p,'d');
  await click('[data-action=share]');
  s=await state(p);
  const shared=p.url();
  const copy=await browser.newPage();
  if (survey) {
    let release;
    const waiting = new Promise(resolve=>{ release=resolve; });
    const url = '**/'+survey.galaxyUrl;
    const request = copy.waitForRequest(url, {timeout:45000});
    await copy.route(url,async route=>{ await waiting; await route.continue(); });
    try {
      await Promise.all([ready(copy,shared),request]);
      check((await state(copy)).air.sky==='lunar','A slow galactic survey cannot block an eclipse link');
      const loaded = copy.waitForResponse(url, {timeout:45000});
      release();
      await loaded;
    } finally {
      release();
    }
  } else await ready(copy,shared);
  const restored=await state(copy);
  check(restored.air.sky===s.air.sky && restored.air.surf &&
    restored.vista===s.vista && restored.flying===s.flying &&
    restored.position.every((n,i)=>Math.abs(n-s.position[i])<.001) &&
    Math.abs(restored.air.progress-s.air.progress)<.001,'Open shared location, sea and eclipse in a fresh browser context');
  await copy.close();
  await key('r');
  await key('p');
  const paused=await state(p);
  await pressFor(p,'a');
  check(!paused.motionEnabled && (await state(p)).position,'Walk while scene motion is paused');
  await key('r');
  await key('p');
  await key('k');
  await click('[data-weather=clear]');
  await click('[data-sky=moon]');
  if (survey) {
    // A successful download alone does not establish that a sky plate
    // reached the renderer. Look for bright highlands and darker maria on
    // the centered disc, away from its rim and the floating controls.
    await p.waitForTimeout(850);
    const disc = await p.screenshot({clip:{x:620, y:392, width:80, height:80}});
    const [dark,light] = await p.evaluate(async png=>{
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 80;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image,0,0,80,80);
      const pixels = ctx.getImageData(0,0,80,80).data;
      const luma = [];
      for (let i=1; i<pixels.length; i+=4) luma.push(pixels[i]);
      luma.sort((a,b)=>a-b);
      return [luma[640],luma[5760]];
    },disc.toString('base64'));
    check(dark>65 && light>155 && light-dark>20, 'Moon shows relief after dusk ('+dark+'–'+light+')');
  }
  await drag(p,'[data-range=illumination]',.9,.25);
  check((await state(p)).air.illumination<.36,'Moon phase slider');
  await click('[data-sky=galaxy]');
  check((await state(p)).air.sky==='galaxy','Milky Way');
  await click('[data-sky=aurora]');
  check((await state(p)).air.sky==='aurora','Aurora');
  if (survey) {
    const maps = [survey.starsUrl,survey.galaxyUrl,survey.moonUrl];
    check(maps.every(path=>plateCount(path)===1),'Eclipses, stars and aurora use a single copy of each survey');
  }
  const full = await p.evaluate(()=>window.__LOCUS_WEB__.engine.catalog.views.some(v=>v.flexibleMotion?.underwater));
  await p.close();
  // This pass has its own shoreline material. A broken variant can still
  // report draws and display a convincing but stationary coastal plate.
  const beach=await browser.newPage({viewport:{width:1024,height:640}});
  await ready(beach,base+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay&seat=terrace-chair&surf=1&vista=1&pos=0,.22,6&yaw=12&pitch=-13&hour=12');
  await beach.keyboard.press('h');
  await beach.waitForTimeout(1250);
  const fringe={x:155,y:311,width:714,height:176};
  const wave=await screenDelta(beach,fringe,540);
  await beach.keyboard.press('p');
  await beach.waitForTimeout(350);
  const heldWave=await screenDelta(beach,fringe,430);
  check((await state(beach)).air.surf && wave>1 && heldWave<.15,
    'Foam moves across the sand and pauses ('+wave.toFixed(2)+' / '+heldWave.toFixed(2)+')');
  await beach.close();

  // The upper meadow has separate lighting, geometry and culling from
  // the panorama. Measure only the ground, with the HUD outside the sample and the flakes still.
  const hill=await browser.newPage({viewport:{width:1152,height:720}});
  await ready(hill,base+'?room=space.lakeside-cabin&view=destination.alpine-ridge&seat=lake-desk&vista=1&hour=12&pitch=-13&yaw=126&motion=0&weather=snow&amount=1');
  await hill.waitForTimeout(610);
  const weather=async name=>{
    await hill.keyboard.press('k');
    await hill.locator('[data-weather="'+name+'"]').click();
    await hill.keyboard.press('Escape');
  };
  const slope={x:240,y:364,width:480,height:143};
  const thawed=await screenDelta(hill,slope,570,()=>weather('rain'));
  const settled=await screenDelta(hill,slope,570,()=>weather('snow'));
  const still=await screenDelta(hill,slope,340);
  check(thawed>18 && settled>18 && still<.1,
    'Exposed meadow loses and regains snow under the same light ('+
      [thawed,settled,still].map(x=>x.toFixed(2)).join(', ')+')');
  await hill.close();

  // Only the mirror image of a luminaire is inside this crop. It must
  // follow its circuit even with the wave clock paused, then move again
  // without another change in lighting or eye position.
  const court=await browser.newPage({viewport:{width:1280,height:800}});
  await ready(court,base+'?room=space.courtyard-gallery&view=destination.tropical-shallow-bay&seat=ground-glass-desk&yaw=95&pitch=-19&hour=21&pos=2.7,.34,.4&lights=1&fly=1&motion=0');
  await court.waitForTimeout(870);
  const pond={x:250,y:383,width:232,height:98};
  const unlit=await screenDelta(court,pond,420,()=>court.keyboard.press('l'));
  const pondLit=await screenDelta(court,pond,420,()=>court.keyboard.press('l'));
  const pondStill=await screenDelta(court,pond,350);
  await court.keyboard.press('p');
  const rippling=await screenDelta(court,pond,470);
  check(Math.min(unlit,pondLit)>1 && pondStill<.15 && rippling>.14,
    'Pool reflects the active lights, holds still and ripples again ('+
      [unlit,pondLit,pondStill,rippling].map(x=>x.toFixed(2)).join(', ')+')');
  await court.close();

  // The lamp is baked into the desk but the small stack has no lightmap.
  // Sample the book itself. Reading the button state would miss an unlit prop.
  const desk=await browser.newPage({viewport:{width:1280,height:720}});
  await ready(desk,base+'?room=space.lakeside-cabin&view=destination.alpine-ridge&seat=lake-desk&yaw=-14&pitch=-15&fov=27&hour=23.5&lights=0&motion=0');
  // Entry is interactive before the arrival photograph finishes dissolving.
  // Measure the desk only once it is entirely visible.
  await desk.locator('.locus-loading').waitFor({state:'hidden'});
  const binding={x:457,y:392,width:174,height:72};
  const book=await screenDelta(desk,binding,320,()=>desk.keyboard.press('l'));
  const darkBook=await screenDelta(desk,binding,320,()=>desk.keyboard.press('l'));
  check(book>10 && darkBook>10 && Math.abs(book-darkBook)<3,
    'The book stack receives the desk light and goes dark with it ('+book.toFixed(2)+', '+darkBook.toFixed(2)+')');
  await desk.close();

  // Two different burners in the same glTF reference one original material.
  // Leave the second burner on, then exercise both directions of switching.
  const pit=await browser.newPage({viewport:{width:1280,height:720}});
  await ready(pit,base+'?room=space.crossbeam-house&view=destination.alpine-ridge&seat=seat.hearth-sofa-1&yaw=-73&pitch=-8&hour=18&lights=1&motion=0&fov=42');
  const chooseFire=async (id,value)=>{
    await pit.getByRole('button',{name:'Room lights'}).click();
    await pit.locator('[data-ctrl-id="'+id+'"][data-state-id="'+value+'"]').click();
    await pit.keyboard.press('Escape');
  };
  await chooseFire('hearth-fire','off');
  await pit.waitForTimeout(530);
  const grate={x:531,y:387,width:175,height:30};
  const relit=await screenDelta(pit,grate,420,()=>chooseFire('hearth-fire','embers'));
  const independent=await screenDelta(pit,grate,420,()=>chooseFire('roof-fire-table','off'));
  const out=await screenDelta(pit,grate,420,()=>chooseFire('hearth-fire','off'));
  check(relit>2 && out>2 && independent<.6,
    'Independent grate lighting ('+[relit,independent,out].map(x=>x.toFixed(2)).join(', ')+')');
  // A patch on the near side of polished marble, below the actual flame.
  // Fire warm-up and reflection passes can already have draw calls
  // while the scene is loading. Wait for the scene and its first paint.
  await enter(pit,base+'?room=space.hilltop-villa&view=destination.alpine-ridge&seat=seat.terrace-sofa-pool-2&yaw=-3&pitch=-35&hour=18&lights=1&pos=-3.113,.024,-3.052&fly=1&fov=28&motion=0');
  await pit.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  await pit.waitForTimeout(570);
  const slab={x:275,y:433,width:694,height:90};
  const marbleOut=await screenDelta(pit,slab,490,()=>chooseFire('fire-table','off'));
  const marbleLit=await screenDelta(pit,slab,490,()=>chooseFire('fire-table','full'));
  const marblePause=await screenDelta(pit,slab);
  check(marbleOut>6 && marbleLit>6 && marblePause<.6,
    'Marble reflection turns off, relights and holds ('+[marbleOut,marbleLit,marblePause].map(x=>x.toFixed(2)).join(', ')+')');
  await pit.close();
  if (full) {
    // Start just above the surface on the lighthouse datum. Use real
    // keyboard motion and observe both sides of the authored waterline.
    const diver = await browser.newPage({viewport:{width:960,height:540},
      userAgent:'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36'});
    const fields=[];
    diver.on('response',r=>{if (/motion-.*\.bin/.test(r.url())) fields.push(r.url());});
    await ready(diver,base+'?room=space.lighthouse-lantern-room&view=destination.sunvault&seat=seat.chart-desk&vista=1&pos=0,14.4,0&fly=1&hour=11&pitch=-22');
    const census=()=>diver.evaluate(()=>window.__LOCUS_WEB__.engine.getTelemetry().triangles);
    const air=await census();
    check(air>1000 && air<180000,'Air side draws the surface without hidden reef patches');
    await diver.keyboard.down('q');
    await diver.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().position?.[1]<12.1);
    await diver.keyboard.up('q');
    const underwater=await census();
    check(underwater>air+100000,'Descent reveals the seafloor and reef');
    check(underwater<800000 && fields.length && fields.every(x=>x.includes('-compact-')),
      'Mobile requests only the compact field and keeps the moving reef below 800k triangles');
    await diver.keyboard.down('e');
    await diver.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().position?.[1]>14);
    await diver.keyboard.up('e');
    // The comfort mask adds one triangle until it has faded out. Compare
    // the air-side meshes at rest and catch a mask that remains on screen.
    await diver.waitForFunction(()=>!window.__LOCUS_WEB__.engine.shade.mesh.visible,null,{timeout:3000});
    check(await census()===air,'Returning above water restores the air-side draw budget');
    await diver.close();

    // In the longest exposed room a legal flight reaches x=56. A tank
    // sized for a seated viewer ends here, exposing the bright sky below.
    const edge = await browser.newPage({viewport:{width:1024,height:640}});
    await ready(edge, base+'?room=space.cloud-promenade-terrace&view=destination.sunvault&vista=1&fly=1&pos=56,2,0&hour=12&yaw=-85&pitch=-9&motion=0');
    const airPixels = await edge.evaluate(async () => {
      const canvas = document.querySelector('canvas');
      const c = document.createElement('canvas').getContext('2d');
      c.canvas.width = 96;
      c.canvas.height = 60;
      await new Promise(requestAnimationFrame);
      c.drawImage(canvas, 0, 0, 96, 60);
      const data = c.getImageData(0,25,96,32).data;
      let sky = 0, blue = 0;
      for (let i=0; i<data.length; i+=4) {
        if (data[i] > 95) sky++;
        if (data[i+2] - data[i] > 30) blue++;
      }
      return {sky,blue};
    });
    check(airPixels.sky < 48 && airPixels.blue > 2800, 'Open water continues beyond the farthest terrace');
    await edge.close();
  }

  const phone=await browser.newPage({hasTouch:true,viewport:{width:390,height:844}});
  await ready(phone);
  if(kind==='chrome'){
    const cdp=await phone.context().newCDPSession(phone);
    for(const [width,height] of [[390,844],[320,568]]){
      await phone.setViewportSize({width,height});
      await phone.keyboard.press('r');
      await phone.waitForTimeout(100);
      const pad=await phone.locator('.stick-base').boundingBox();
      const dock=await phone.locator('.locus-dock').boundingBox();
      check(pad.width>=68 && pad.y+pad.height<dock.y,'Thumb pad fits above dock at '+width);
      const x=pad.x+pad.width*.5,y=pad.y+pad.height*.5;
      const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
      await touch('touchStart',[{x,y,id:0}]);
      await touch('touchMove',[{x,y:y-pad.width*.375,id:0}]);
      await touch('touchStart',[{x,y:y-pad.width*.375,id:0},{x:250,y:340,id:1}]);
      await touch('touchMove',[{x,y:y-pad.width*.375,id:0},{x:295,y:295,id:1}]);
      await phone.waitForTimeout(315);
      await touch('touchEnd',[]);
      const moved=await state(phone);
      check(moved.position && Math.abs(moved.yawDeg)>1,'Touch stick and simultaneous look');
      await phone.waitForTimeout(180);
      check(JSON.stringify((await state(phone)).position)===JSON.stringify(moved.position),'Stick releases without ghost motion');
    }
  }
  for(const [width,height] of [[390,844],[320,568],[844,390],[768,1024],[1024,768]]){
    await phone.setViewportSize({width,height});
    await phone.tap('[data-panel=sky]');
    await phone.waitForTimeout(310);
    const fits=await phone.evaluate(()=>{
      const dock=document.querySelector('.locus-dock');
      const panel=document.querySelector('[data-kind=sky]');
      const body=panel.querySelector('.sky-settings');
      const d=dock.getBoundingClientRect(), p=panel.getBoundingClientRect();
      return d.left>=0 && d.right<=innerWidth+.5 && p.left>=0 && p.right<=innerWidth+.5 &&
        p.top>=0 && p.bottom<=innerHeight+.5 && body.scrollWidth<=body.clientWidth+1 &&
        dock.scrollWidth<=dock.clientWidth+1;
    });
    check(fits,'Sky controls reachable at '+width+'×'+height);
    await phone.tap('[data-weather=rain]');
    await phone.tap('[data-sky=solar]');
    if(width>=780)await phone.tap('.locus-close-btn');
    await phone.waitForTimeout(240);
    check((await state(phone)).air.sky==='solar','Tap selects an eclipse at '+width+'×'+height);
    await phone.tap('[data-panel=sky]');
    await phone.waitForTimeout(280);
    const eclipse = await phone.locator('[data-kind=sky]').boundingBox();
    check(eclipse.y>height*.575 || eclipse.x>width*.54, 'Eclipse visible while editing '+width+'×'+height);
    const seek = phone.locator('[data-range=progress]');
    const bar = await seek.boundingBox();
    assert(bar.y>=0 && bar.y+bar.height<height+1 && await seek.isVisible());
    await seek.tap();
    const adjusted = (await state(phone)).air;
    check(!adjusted.playing && Math.abs(adjusted.progress-.5)<.025,'Touch seek reaches totality');
    await phone.tap('[data-play]');
    assert((await state(phone)).air.playing);
    await phone.tap('.locus-close-btn');
    await phone.waitForTimeout(250);
  }
  await phone.close();
  assert.deepEqual(errors,[]);
  console.log('All exploration checks passed in '+kind);
} finally {
  await browser.close();
  await server?.close();
}
