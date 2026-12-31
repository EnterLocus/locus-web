// Run against the static build. Real keyboard, HTML controls and screen
// pixels, plus a standard Gamepad stream injected at the browser boundary.
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const dir=process.env.GLIDE_CAPTURE_DIR;
const engine=process.env.ENGINE||'chrome';
const server=process.argv[2]?null:await preview({configFile:false,preview:{host:'127.0.0.1',port:0}});
const base=process.argv[2]||'http://127.0.0.1:'+server.httpServer.address().port+'/';
const browser=await ({chrome:chromium,firefox,webkit})[engine].launch(
  engine==='chrome'?{channel:'chrome',args:process.platform==='darwin'?['--use-angle=metal']:[]}:
  engine==='firefox'?{firefoxUserPrefs:{'webgl.force-enabled':true}}:{});
const errors=[];
async function capture(p,name){
  if (!dir) return;
  mkdirSync(dir,{recursive:true});
  await p.screenshot({path:join(dir,name+'.png')});
}

async function ready(p) {
  await p.waitForFunction(()=>{
    const e=window.__LOCUS_WEB__?.engine,t=e?.getTelemetry();
    return t && !t.loading && t.drawCalls>0 && !document.querySelector('.is-arriving');
  },null,{timeout:40000});
  await p.waitForTimeout(450);
}
const pose=p=>p.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
const distance=(a,b)=>Math.hypot(...a.map((n,i)=>n-b[i]));
const facing=(a,b)=>Math.atan2(a[0]-b[0],a[2]-b[2]);
const settled=p=>p.waitForFunction(()=>!window.__LOCUS_WEB__.engine.shade.mesh.visible,null,{timeout:2500});
const settings=async p=>{
  await p.locator('[data-panel=settings]').first().click();
  await p.waitForTimeout(290);
};

try {
  const p=await browser.newPage({viewport:{width:1440,height:900},locale:'en-US'});
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,180));});
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
    const pad=window.pad={connected:true,index:0,mapping:'standard',axes:[0,0,0,0],
      buttons:Array.from({length:16},()=>({value:0,pressed:false}))};
    Object.defineProperty(navigator,'getGamepads',{value:()=>[pad]});
  });
  const go=base+'?room=space.horizon-atelier&view=destination.alpine-ridge&vista=1&hour=14&motion=0&fly=1';
  await p.goto(go,{waitUntil:'domcontentloaded'});
  await ready(p);
  const press=key=>p.keyboard.press(key);
  const held=async(active,ms)=>{
    await p.keyboard.down(active);await p.waitForTimeout(ms);await p.keyboard.up(active);
  };
  await press('?');
  await p.locator('[data-guide=VR]').click();
  assert.equal(await p.locator('[data-mode],[data-quality],[data-home]').count(),0);
  await p.waitForTimeout(300);
  await capture(p,'before-vr');
  await p.locator('[data-glide-settings]').click();
  await p.waitForTimeout(300);
  assert(await p.locator('[data-glide=motion][aria-pressed=true]').evaluate(el=>el===document.activeElement));
  assert.equal(await p.locator('[data-glide=speed][aria-pressed=true]').getAttribute('value'),'fast');
  await capture(p,'settings');
  assert(await p.locator('.settings-body').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await press('Escape');
  await p.mouse.move(420,350);
  await press('h');
  await p.waitForTimeout(700);

  // A paused, distant panorama makes changes at the edges measurable
  // without a moving cloud, UI icon or a nearby foreground surface.
  const screen=async()=> (await p.screenshot({clip:{x:0,y:0,width:1440,height:900}})).toString('base64');
  const rest=await screen();
  await p.keyboard.down('w');
  await p.waitForFunction(()=>window.__LOCUS_WEB__.engine.glide.shade>.999);
  const live=await screen();
  await capture(p,'moving');
  const a=(await pose(p)).position;
  await p.waitForTimeout(200);
  const b=await pose(p);
  await press('ArrowRight');
  await p.waitForTimeout(250);
  const c=await pose(p);
  await p.keyboard.up('w');
  assert(Math.abs(c.yawDeg-b.yawDeg-22.5)<.001);
  assert(distance(a,b.position)>.01 && distance(c.position,b.position)>.01);
  assert(Math.cos(facing(a,b.position)-facing(b.position,c.position))>.9999);
  await settled(p);
  const s=(await pose(p)).position;
  await p.waitForTimeout(220);
  assert.deepEqual((await pose(p)).position,s);
  await capture(p,'stopped');
  const [rim,centre]=await p.evaluate(async pair=>{
    const pix=await Promise.all(pair.map(async s=>{
      const img=new Image();
      img.src='data:image/png;base64,'+s;
      await img.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.canvas.width=1440;ctx.canvas.height=900;
      ctx.drawImage(img,0,0);
      return ctx.getImageData(0,0,1440,900).data;
    }));
    function mean(x,y,w,h){
      let total=0;
      for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
        const b=(j*1440+i)*4;
        for(let c=0;c<3;c++) total+=Math.abs(pix[0][b+c]-pix[1][b+c]);
      }
      return total/(3*w*h);
    }
    return [mean(10,10,190,135),mean(592,382,256,136)];
  },[rest,live]);
  assert(rim>15 && centre<3,'vignette must preserve the focal area '+[rim,centre]);
  console.log('PASS fixed path, snap, stopping and peripheral mask',rim.toFixed(2),centre.toFixed(2));
  await held('w',460);
  const after=(await pose(p)).position;
  assert(Math.abs(Math.cos(facing(b.position,c.position)-facing(s,after))-Math.cos(Math.PI/8))<.001);
  await p.keyboard.down('w');
  await p.waitForTimeout(280);
  await press('r');
  await p.waitForTimeout(350);
  await p.keyboard.up('w');
  assert(!(await pose(p)).position,'held key must not undo Reset');
  await press('h');
  await settings(p);
  for (const choice of ['steps','locked','medium']) await p.locator('[data-glide][value="'+choice+'"]').click();
  await p.locator('[data-vignette]').click();
  assert.equal(await p.locator('[data-glide][value=medium]').textContent(),'65 cm');
  await capture(p,'custom');
  await p.goto(go,{waitUntil:'domcontentloaded'});
  await ready(p);
  await settings(p);
  assert.equal(await p.locator('[data-glide][value=locked]').getAttribute('aria-pressed'),'true');
  assert.equal(await p.locator('[data-vignette]').getAttribute('aria-checked'),'false');
  await press('Escape');
  await p.waitForTimeout(300);
  const before=await p.evaluate(()=>window.__LOCUS_WEB__.engine.feet.toArray());
  await press('w');
  await p.waitForFunction(()=>!!window.__LOCUS_WEB__.engine.getState().position);
  const step=(await pose(p)).position;
  assert(Math.abs(distance(step,before)-.65)<.00001,'one step with the selected stride');
  assert(await p.evaluate(()=>!window.__LOCUS_WEB__.engine.shade.mesh.visible));
  await p.evaluate(()=>{window.pad.axes[1]=-1;});
  await p.waitForFunction(step=>window.__LOCUS_WEB__.engine.feet.distanceTo({x:step[0],y:step[1],z:step[2]})>.3,step);
  await settings(p);
  const parked=(await pose(p)).position;
  await press('Escape');
  await p.waitForTimeout(600);
  assert.deepEqual((await pose(p)).position,parked,'reopening with a stick held cannot walk');
  await p.evaluate(()=>{window.pad.axes[1]=0;});
  console.log('PASS reset while held, saved preferences, one measured step and no drift after a menu');

  // The Atlas seat faces a table and a row of chairs. In the occupied
  // Room the old floor solver stopped within 1.9 m of this seat.
  await p.goto(base+'?room=space.alpine-scriptorium&view=destination.alpine-ridge&seat=seat.atlas&pitch=-18&hour=14&sound=0');
  await ready(p);
  await p.waitForTimeout(550);
  await capture(p,'atlas-seat');
  for (const input of ['keyboard','pad']) {
    if(input==='keyboard') await p.keyboard.down('w');
    else await p.evaluate(()=>{window.pad.axes[1]=-1;});
    await p.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().position?.[0]>3.2,null,{timeout:6000});
    if(input==='keyboard') await p.keyboard.up('w');
    else await p.evaluate(()=>{window.pad.axes[1]=0;});
    await settled(p);
    const walked=await pose(p);
    assert(!walked.flying && !walked.vista && Math.abs(walked.position[1])<.001 &&
      Math.abs(walked.position[2]-3.86)<.001,'Cross the table without climbing it');
    await capture(p,'beyond-table-'+input);
    await press('r');
    await p.waitForTimeout(370);
  }
  console.log('PASS flight through the table and chairs at a constant height, keyboard and gamepad');

  // Four of the saved 65 cm increments cross multiple real treads in a
  // single input. The seat in each Room faces the ascent at this yaw.
  for (const [room, start, z, angle, climb] of [
    ['hilltop-villa', -3.96, 8.95, '', 1.8],
    ['crossbeam-house', -1.81, 5.4, '&seat=seat.island-1&yaw=90', 1.3],
  ]) {
    await p.goto(base+'?room=space.'+room+'&view=destination.alpine-ridge&hour=14&lights=1&sound=0'+
      '&pos='+start+',0,'+z+'&pitch=-14'+angle);
    await ready(p);
    if (dir) await p.waitForTimeout(750);
    await capture(p,room+'-start');
    const travel=async direction=>{
      for (let i=1;i<=4;i++) {
        await press(direction>0?'w':'s');
        await p.waitForFunction(x=>Math.abs(window.__LOCUS_WEB__.engine.getState().position[0]-x)<.02,
          start+.65*(direction>0?i:4-i),{timeout:3500});
        await p.waitForTimeout(200);
      }
      return (await pose(p)).position[1];
    };
    assert(Math.abs(await travel(1)-climb)<.18,room+' should climb the stairs');
    await capture(p,room+'-high');
    assert(Math.abs(await travel(-1))<.02,room+' should descend to its starting level');
    if(room==='crossbeam-house') {
      await settings(p);
      await p.locator('[data-auto-steps]').click();
      await press('Escape');
      await p.waitForTimeout(350);
      assert(Math.abs(await travel(1))<.02,'Disabling Follow stairs keeps the same altitude');
    }
  }
  console.log('PASS Fly follows two staircases in both directions and respects the stairs preference');

  for (const [width,height,lang] of [[390,844,'zh-Hans'],[320,568,'de'],[844,390,'fr'],[1360,810,'ja']]){
    await p.setViewportSize({width,height});
    await settings(p);
    await p.locator('[data-language]').selectOption(lang);
    await p.waitForTimeout(330);
    if(!await p.locator('[data-language]').isVisible()) await settings(p);
    const selects=p.locator('.glide-options button');
    const clipped=await selects.evaluateAll(list=>list.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent));
    assert.deepEqual(clipped,[],lang+' overlapping settings');
    await p.locator('[data-glide][value=smooth]').click();
    await p.locator('[data-glide][value=stepped]').click();
    await p.locator('[data-glide][value=slow]').click();
    await capture(p,'controls-'+lang);
    await p.locator('[data-vignette]').click();
    await p.locator('[data-import]').scrollIntoViewIfNeeded();
    await press('Escape');
    await p.waitForTimeout(300);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS narrow, landscape and desktop controls in four languages',engine);
} finally {
  await browser.close();
  await server?.close();
}
