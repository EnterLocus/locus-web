// Phone acceptance against a static preview (or a URL). Read rendered
// audio and pose, never invoke the viewer's input or playback handlers.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';

const base=process.argv[2] || 'http://127.0.0.1:4173/';
const dir=process.env.TOUCH_CAPTURE_DIR;
const safari=process.env.ENGINE==='webkit';
const browser=await (safari?webkit:chromium).launch(safari?{}:{
  channel:'chrome',args:['--mute-audio',...(process.platform==='darwin'?['--use-angle=metal']:[])]
});
try {
  const phone=await browser.newPage({hasTouch:true, isMobile:true, viewport:{width:430,height:755},locale:'en-US'});
  const errors=[];
  phone.on('pageerror',e=>errors.push(e.message));
  phone.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,180));});
  const state=()=>phone.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
  const seen=async(name)=>{
    await phone.waitForTimeout(350);
    if(dir) {
      mkdirSync(dir,{recursive:true});
      await phone.screenshot({path:join(dir,name+'.png')});
    }
  };
  async function go(url){
    await phone.goto(new URL('?'+url,base).href,{waitUntil:'domcontentloaded'});
    await phone.waitForFunction(()=>{
      const t=window.__LOCUS_WEB__?.engine.getTelemetry();
      return t?.drawCalls>0&&!t.loading&&!document.querySelector('.is-arriving');
    },null,{timeout:60000});
    await phone.waitForTimeout(1050);
  }
  await go('scene=ocean-line');
  const speaker=phone.locator('[data-action=sound]');
  assert.equal(await speaker.getAttribute('aria-pressed'),'false');
  await seen('arrival');
  await speaker.tap();
  await phone.waitForFunction(()=>{
    const a=window.__LOCUS_WEB__.engine.audio;
    if(!a.running || !a.activeSources.length)return false;
    if(!window.audioMeter){
      window.audioMeter=a.ctx.createAnalyser();
      a.masterGain.connect(window.audioMeter);
    }
    const data=new Float32Array(2048);
    window.audioMeter.getFloatTimeDomainData(data);
    return Math.max(...data)>.0001;
  },null,{timeout:15000});
  assert.equal(await speaker.getAttribute('aria-pressed'),'true');
  assert.equal(await phone.locator('.locus-toast').innerText(),'Sound enabled');
  await seen('first-listen');
  await speaker.tap();
  assert.equal((await state()).soundEnabled,false);
  assert.equal(await speaker.getAttribute('aria-pressed'),'false');
  await seen('muted');
  console.log('PASS first tap on the speaker starts audible samples, second tap mutes');
  await go('room=space.cloud-promenade-terrace&view=destination.celestial-cloud-sea&seat=seat.jade-court-lounge&hour=14&pitch=5');
  const up=phone.locator('.altitude button').first(),down=phone.locator('.altitude button').last();
  assert(await phone.evaluate(()=>['.altitude button','.stick-base','.locus-dock button span'].every(s=>{
    const style=getComputedStyle(document.querySelector(s));
    return (style.webkitUserSelect || style.userSelect)==='none';
  })),'Holding flight controls must not select nearby text on iOS');
  const pos=()=>phone.evaluate(()=>window.__LOCUS_WEB__.engine.feet.toArray());
  for(const [width,height] of [[430,755],[390,720],[320,568],[844,390],[667,375]]){
    await phone.setViewportSize({width,height});
    await seen('cloud-'+width);
    const bounds=await phone.evaluate(()=>{
      const box=s=>document.querySelector(s).getBoundingClientRect();
      const u=box('.altitude'),l=box('.stick-base'),d=box('.locus-dock'),t=box('.locus-title-pill');
      return [u.bottom<d.top,l.bottom<d.top,u.right<=innerWidth,
        u.left>innerWidth*.6,l.right<innerWidth*.4,u.top>t.bottom, d.left>=0,d.right<=innerWidth+1,
        ...['.locus-title-room','.locus-title-view'].map(s=>{const n=document.querySelector(s);
          return n.clientWidth+1>=n.scrollWidth && n.clientHeight+1>=n.scrollHeight && box(s).bottom<=t.bottom;})];
    });
    assert(bounds.every(Boolean),'Phone layout at '+width+' '+bounds);
    const before=await pos();
    await up.tap();
    const raised=await state();
    assert(raised.flying && Math.abs(raised.position[1]-before[1]-.2)<.001,'one tap rises 20 cm '+width+' '+raised.position);
    await down.tap();
    assert(Math.abs((await pos())[1]-before[1])<.001,'symmetric descent');
  }
  await phone.setViewportSize({width:430,height:755});
  await phone.waitForTimeout(260);
  await phone.tap('[data-panel=settings]');
  await seen('glide');
  assert.equal(await phone.locator('[data-mode]').count(),0);
  assert.equal(await phone.locator('[data-auto-steps]').getAttribute('aria-checked'),'true');
  await phone.tap('[data-auto-steps]');
  await phone.tap('.locus-close-btn');
  await phone.waitForTimeout(350);
  assert(!await phone.evaluate(()=>window.__LOCUS_WEB__.engine.audio.running),'Respect the remembered mute');
  console.log('PASS untruncated titles, tap lift, automatic stairs and remembered mute');
  if(!safari) {
    const cdp=await phone.context().newCDPSession(phone);
    const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
    const pad=await phone.locator('.stick-base').boundingBox(),button=await up.boundingBox();
    const stick={x:pad.x+pad.width*.5,y:pad.y+pad.height*.14,id:1};
    const lift={x:button.x+button.width*.5,y:button.y+button.height*.5,id:2};
    const initial=await pos();
    await touch('touchStart',[stick]);
    await touch('touchStart',[stick,lift]);
    await touch('touchStart',[stick,lift,{x:205,y:291,id:3}]);
    await touch('touchMove',[stick,lift,{x:264,y:307,id:3}]);
    await phone.waitForTimeout(700);
    await seen('climb');
    await touch('touchEnd',[]);
    const end=await pos();
    const s=await state();
    assert(s.flying && Math.abs(s.yawDeg)>2 && end[1]>initial[1]+.24 &&
      Math.hypot(end[0]-initial[0],end[2]-initial[2])>.3,'fly, rise and look together');
    await phone.waitForTimeout(400);
    assert.deepEqual(await pos(),end,'no vertical drift on release');
    await phone.tap('[data-panel=settings]');
    await phone.tap('[data-auto-steps]');
    assert.deepEqual((await pos()).filter((_,i)=>i!==1),[end[0],end[2]],'switching stairs preserves ground position');
    assert.equal((await state()).yawDeg,s.yawDeg);
    await phone.tap('.locus-close-btn');
    await phone.waitForTimeout(310);
    await touch('touchStart',[lift]);
    await touch('touchCancel',[]);
    const cancelled=await pos();
    await phone.waitForTimeout(420);
    assert.deepEqual(await pos(),cancelled);
    console.log('PASS concurrent travel, lift and look, release, no teleport, touch cancellation');
  }
  await phone.tap('[data-panel=settings]');
  await phone.locator('[data-language]').selectOption('fr');
  await phone.setViewportSize({width:320,height:568});
  await go('room=space.cloud-promenade-terrace&view=destination.celestial-cloud-sea&sound=0');
  await speaker.tap();
  await seen('fr-sound');
  assert.equal(await phone.locator('.locus-toast').innerText(),'Son activé · Pas de son d’ambiance ici');
  assert(await phone.evaluate(()=>document.querySelector('.locus-toast').getBoundingClientRect().top >
    document.querySelector('.locus-title-pill').getBoundingClientRect().bottom),'confirmation must clear all title lines');
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
