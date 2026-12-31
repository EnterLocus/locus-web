// Public WebXR input shapes only. Three, the renderer, locomotion,
// input routing, ray picking and menu canvas are the shipped ones.
import assert from 'node:assert/strict';

export async function verifyProfiles({page, stateXR, inputState, press, capture, frames}) {
  const start=await stateXR();
  const profile=async name=>{
    await page.evaluate(name=>{
      const h=window.__MOCK_XR__;
      const index=name==='valve-index';
      h.replace(name ? h.pads.map(p=>({
        ...p,profiles:[name],
        gamepad:{connected:true,mapping:'xr-standard',axes:index?[.95,-1,0,0]:[.88,-.95],
          buttons:Array.from({length:index?5:3},()=>({pressed:false,touched:false,value:0}))},
      })) : h.pads);
    },name);
    await frames(5);
  };
  const pad=([axes,pressed])=>page.evaluate(([xy,down])=>{
    const p=window.__MOCK_XR__.inputSources[0].gamepad;
    p.axes=xy;
    p.buttons[2].pressed=down;
  },[axes,pressed]);
  const moving=()=>page.waitForFunction(()=>!!window.__LOCUS_WEB__.engine.getState().position,null,{timeout:5500});
  const stationary=async()=>{
    await frames(3);
    const a=await inputState();
    await frames(6);
    assert.deepEqual((await inputState()).feet,a.feet,'release stops travel');
  };
  const reset=async()=>{
    await profile(null);
    await press(3);
    assert.equal((await stateXR()).position,null);
    await page.waitForFunction(()=>!window.__LOCUS_WEB__.engine.shade.mesh.visible);
  };

  for (const [name,key] of [['valve-index',4],['htc-vive',0]]) {
    await profile(name);
    await page.waitForTimeout(470);
    const still=await inputState();
    assert.equal((await stateXR()).position,null,'resting a thumb does not move');
    assert.equal(still.mode,'hidden');
    await press(key);
    await press(0,.43,1.71);
    const controls=await inputState();
    assert.equal(controls.tab,2);
    assert.equal(controls.yaw,still.yaw);
    assert.equal(await page.evaluate(()=>window.__LOCUS_WEB__.engine.xrManager.layout.opener),
      key?'A':'Trigger','Hint must match the hardware');
    await capture('xr-'+name);
    if (name==='htc-vive') {
      await press(0,.06,1.84);   // Toolbar
      await press(0,-.51,1.18); // Places
      await press(0,-.16,1.71); // Rooms
      assert.equal((await inputState()).overlay,'places');
      const prior=(await stateXR()).roomId;
      // Look at a different card, then lose the wand's aiming pose. A
      // three-button controller must never fall back to head selection.
      await page.evaluate(()=>{
        const h=window.__MOCK_XR__;
        h.headYaw=12;
        h.inputSources[1].targetRaySpace={__id:'untracked'};
        h.inputSources[1].gripSpace=null;
      });
      await frames(5);
      await press(0,1.3,1.12);
      assert.equal((await inputState()).overlay,'places','lost tracking cannot choose a room');
      assert.equal((await stateXR()).roomId,prior);
      await page.evaluate(()=>{window.__MOCK_XR__.headYaw=0});
      await profile(name);
    }
    await press(0,.53,1.85); // Close, including wands without face buttons
    assert.equal((await inputState()).mode,'hidden');
    await pad(key?[[0,0,0,-1],false]:[[0,-1],true]);
    await moving();
    await pad([[0,0,0,0].slice(0,key?4:2),false]);
    await stationary();
    await reset();
  }
  console.log('PASS Valve Index A, Vive trigger and pad click, no movement from touch');

  // The default glide passes through furniture without a mode switch.
  assert.equal((await inputState()).mode,'hidden');
  await pad([[0,0,0,-1],false]);
  await moving();
  const a=(await inputState()).feet;
  await frames(6);
  const b=(await inputState()).feet;
  await page.evaluate(()=>{window.__MOCK_XR__.headYaw=63;});
  await frames(10);
  const c=(await inputState()).feet;
  const direction=(a,b)=>Math.atan2(b[0]-a[0],b[2]-a[2]);
  assert(Math.hypot(c[0]-b[0],c[2]-b[2])>.001);
  assert(Math.cos(direction(a,b)-direction(b,c))>.99999,'looking to the side must not curve a glide');
  await pad([[0,0,0,0],false]);
  await stationary();
  await page.evaluate(()=>{window.__MOCK_XR__.headYaw=0;});
  await reset();
  console.log('PASS physical head turn leaves the glide vector locked');

  // Transient pointers appear at selectstart, carry a separate wrist-space
  // grip and are removed immediately after selectend. No thumbstick or hand.
  await page.evaluate(()=>{
    const h=window.__MOCK_XR__;
    h.replace([]);
    h.transient={handedness:'none',targetRayMode:'transient-pointer',
      profiles:['generic-button-invisible','generic-button'],
      targetRaySpace:{__id:'pinch'},gripSpace:{__id:'pinch-grip'}};
  });
  const event=async(phase,x=0,y=1.5,z=-.34)=>{
    await page.evaluate(([phase,x,y,z])=>{
      const h=window.__MOCK_XR__;
      if (phase==='begin'||phase==='tap') h.replace([h.transient]);
      Object.assign(h,{transientEvent:phase,aimX:x,aimY:y,gripPosition:{x:.12,y:1.18,z}});
    },[phase,x,y,z]);
    await frames(3);
  };
  await page.evaluate(()=>{window.__MOCK_XR__.transient.gripSpace=null;});
  await event('tap');
  await event('tap',.43,1.71);
  assert.equal((await inputState()).tab,2);
  assert.equal(await page.evaluate(()=>window.__LOCUS_WEB__.engine.xrManager.layout.transientGrip),false);
  assert((await inputState()).gazePinch && !(await inputState()).pinchTravel);
  await capture('xr-gaze-only');
  await event('tap',.53,1.85);
  await page.evaluate(()=>{window.__MOCK_XR__.transient.gripSpace={__id:'pinch-grip'};});
  await event('begin');
  await event('cancel');
  assert.equal((await inputState()).mode,'hidden','cancel does not reopen a menu');
  await event('tap');
  assert.equal((await inputState()).mode,'menu');
  await event('tap',.43,1.71);
  assert.equal((await inputState()).tab,2);
  assert((await inputState()).pinchTravel,'Keep grip guidance between WebKit pinches');
  await capture('xr-transient-controls');
  await event('tap',.53,1.85);
  assert.equal((await inputState()).mode,'hidden');
  await event('begin');
  await event('move',.2,1.65,-.47);
  await moving();
  await capture('xr-transient-moving');
  await event('end',.2,1.65,-.47);
  await stationary();
  assert.equal((await inputState()).mode,'hidden','release after active glide is not a tap');
  await reset();
  const end=await stateXR();
  for (const key of ['roomId','viewId','seatId','lightsOn','flying']) assert.equal(start[key],end[key]);
  console.log('PASS transient select, cancel, look & pinch menu, push and release');
}
