// Follow the same Light controls and keyboard route a visitor uses.
// Read the rendered hierarchy and feet position without forcing the rig.
import { chromium, webkit, firefox } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const base = new URL(process.argv[2] || 'http://127.0.0.1:4173/');
const output = process.env.OPENINGS_CAPTURE_DIR;
if (output) await mkdir(output,{recursive:true});
const engine = process.env.ENGINE || 'chrome';
const browser = await ({chrome:chromium,webkit,firefox})[engine].launch(
  engine==='chrome' ? {channel:'chrome',args:process.platform==='darwin'?['--use-angle=metal']:[]} :
    engine==='firefox' ? {firefoxUserPrefs:{'webgl.force-enabled':true}} : {});
const page = await browser.newPage({locale:'en-US',viewport:{width:1480,height:925}});
const errors = [];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{ if(m.type()==='error') errors.push(m.text().slice(0,200)); });
const click = selector => page.locator(selector).click();
const option = (control,state) => click(`[data-ctrl-id="${control}"][data-state-id="${state}"]`);
const light = async () => {
  await page.mouse.move(610,785);
  await click('[data-panel=atmosphere]');
};
const feet = () => page.evaluate(()=>window.__LOCUS_WEB__.engine.getState().position);
const close = () => page.keyboard.press('Escape');
const capture = async name => {
  if (!output) return;
  await page.waitForTimeout(390);
  await page.screenshot({path:output+'/'+name+'.png'});
};
const ready = async query => {
  await page.goto(new URL('?'+query,base).href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const t=window.__LOCUS_WEB__?.engine.getTelemetry();
    return t && !t.loading && t.drawCalls>0;
  },null,{timeout:60000});
  await page.waitForTimeout(950);
};
async function stroke(id,target,part,axis,end) {
  const before=await page.evaluate(([name,axis])=>{
    const el=window.__LOCUS_WEB__.engine.scene.getObjectByName(name);
    const value=()=>axis==='angle'?el.quaternion.angleTo(new el.quaternion.constructor()):el.position[axis];
    const samples=window.__stroke=[];
    function tick(t){ samples.push([t,value()]); if(window.__stroke===samples)requestAnimationFrame(tick); }
    requestAnimationFrame(tick);
    return value();
  },[part,axis]);
  assert(Math.abs(before-end)>.35,part+' needs distinct endpoints');
  await option(id,target);
  await page.waitForFunction(end=>Math.abs(window.__stroke.at(-1)?.[1]-end)<1e-5,end,{timeout:7000});
  await page.waitForTimeout(125);
  const frames=await page.evaluate(()=>{const result=window.__stroke;window.__stroke=null;return result;});
  const u=frames.map(([,x])=>(x-before)/(end-before));
  const moving=u.filter(t=>t>.001&&t<.999).length;
  assert(moving>=2,part+' jumped to its endpoint');
  assert(u.every((v,i)=>!i || v+1e-5>=u[i-1]),part+' reversed between frames');
  assert(Math.abs(u.at(-1)-1)<.0001,part+' overshot');
  console.log('PASS',id,target,moving,'intermediate frames');
}
async function walk(duration, key='w') {
  await page.keyboard.down('Shift');
  await page.keyboard.down(key);
  await page.waitForTimeout(duration);
  await page.keyboard.up(key);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(430);
}
try {
  const bridge='room=space.crossbeam-house&view=destination.tropical-shallow-bay&seat=seat.island-1&pos=.3,0,1&yaw=0&hour=14&sound=0';
  await ready(bridge);
  await walk(1300);
  const passed=await feet();
  assert(passed[2]<-.16 && Math.abs(passed[1])<.001,'Default Glide should walk through closed glass at the same height '+passed);
  console.log('PASS crossed the closed glass without climbing',passed);
  await ready(bridge);
  await capture('bridge-closed');
  await light();
  await stroke('door.bridge-deck','open','Slider_Bridge_Deck','x',-2.05);
  await close();
  await walk(1300);
  const outside=await feet();
  assert(outside[2]<-.16 && Math.abs(outside[1])<.2,'Open door must be passable '+outside);
  console.log('PASS walked through opened door',outside);
  await capture('bridge-outside');

  await light();
  await stroke('door.east-loggia','open','Slider_East_Loggia','z',1.55);
  await stroke('door.west-loggia','open','Slider_West_Loggia','z',1.55);
  await stroke('door.garden-pier','open','Slider_Garden_Pier','x',2.55);
  await close();
  await ready('room=space.crossbeam-house&view=destination.tropical-shallow-bay&seat=seat.sky-chaise-1&pos=4.6,9.6,2.7&yaw=0&pitch=69&hour=14&sound=0');
  await light();
  await stroke('roof-pergola','closed','Pergola_Louver_09','angle',0);
  await capture('roof-closed');
  await stroke('roof-pergola','open','Pergola_Louver_09','angle',85*Math.PI/180);
  await capture('roof-open');
  await ready('room=space.lighthouse-lantern-room&view=destination.sunlit-bay&seat=seat.ground-hall-bench&pos=1.68,0,0&yaw=-25.91&hour=14&lights=1&sound=0');
  await light();
  await capture('keeper-closed');
  await stroke('keeper-door','open','Keeper_Door_Pivot','angle',95*Math.PI/180);
  await capture('keeper-open');
  await ready('room=space.hilltop-villa&view=destination.sunlit-bay&seat=seat.ottoman-west&pos=0,0,4.45&yaw=0&pitch=5&hour=14&sound=0');
  await light();
  await stroke('door.north-terrace','closed','Slider_North_0','x',-10);
  await capture('terrace-closed');
  await option('door.north-terrace','open');
  await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.scene.getObjectByName('Slider_North_0').position.x>-7);
  await option('door.north-terrace','closed');
  await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.scene.getObjectByName('Slider_North_0').position.x===-10);
  await stroke('door.north-terrace','open','Slider_North_0','x',0);
  await capture('terrace-open');
  // Inspect whole paths, including the middle of the swing, from eye level.
  for (const [id,target,part,query] of [
    ['keeper-door','open','Keeper_Door_Pivot',
      'room=space.lighthouse-lantern-room&seat=seat.ground-hall-bench&pos=3.9,0,0&yaw=-25.91'],
    ['door.bridge-deck','closed','Slider_Bridge_Deck',
      'room=space.crossbeam-house&seat=seat.island-1&pos=.3,0,.17&control.door.bridge-deck=open'],
    ['door.north-terrace','closed','Slider_North_0',
      'room=space.hilltop-villa&seat=seat.ottoman-west&pos=0,0,-.152'],
  ]) {
    await ready(query+'&view=destination.sunlit-bay&hour=14&sound=0');
    const original=await feet();
    const pose=()=>page.evaluate(part=>{
      const node=window.__LOCUS_WEB__.engine.scene.getObjectByName(part);
      return [...node.position.toArray(),...node.quaternion.toArray()];
    },part);
    const rest=await pose();
    await light();
    await option(id,target);
    const hint=page.locator(`[data-clearance="${id}"]`);
    await hint.waitFor({state:'visible',timeout:3000});
    await capture(id+'-waiting');
    await page.waitForTimeout(1150);
    assert.deepEqual(await pose(),rest,'Door moved into the viewer');
    assert.deepEqual(await feet(),original,'Door moved the viewer');
    await close();
    await walk(1150,id==='keeper-door'?'s':'w');
    const next=await feet();
    assert(Math.hypot(next[0]-original[0],next[2]-original[2])>.7,'Threshold trapped the visitor');
    await page.waitForTimeout(1200);
    assert.notDeepEqual(await pose(),rest,'Clearing the threshold must resume motion');
    console.log('PASS occupied path, release and resume',id);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS rendered seven moving controls with no page errors');
} finally { await browser.close(); }
