import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { Glide, glideSettings, loadGlide } from '../src/core/Glide';
import { PinchGlide } from '../src/xr/PinchGlide';

function cruise(g:Glide, frames:number, fps:number, yaw=0, degrees=0, xr=true) {
  const v = new Vector3();
  const d = degrees * Math.PI/180;
  for (let i=0;i<frames;i++) v.add(g.advance(1/fps,Math.sin(d),Math.cos(d),0,yaw,false,xr));
  return v;
}

describe('direction-locked Glide',()=>{
  it.each([30,60,72,90,120])('protects before moving, ramps then stops without coasting at %i Hz',fps=>{
    const g = new Glide();
    const n = Math.floor(fps*.25);
    expect(cruise(g,n,fps).length()).toBeCloseTo(0);
    expect(g.shade).toBeCloseTo(n/(fps*.25));
    expect(cruise(g,fps-n,fps).z).toBeCloseTo(-1.8*(1-.25-.075),6);
    expect(g.shade).toBe(1);
    expect(cruise(g,fps,fps,Math.PI/2).toArray()).toEqual([0,0,expect.closeTo(-1.8,6)]);
    for(let i=0;i<fps*.4;i++) expect(g.advance(1/fps,0,0,0,0,false,true).length()).toBe(0);
    expect(g.shade).toBe(0);
    expect(cruise(g,fps,fps,Math.PI/2).x).toBeCloseTo(-1.8*(1-.25-.075),6);
  });

  it('allows a new discrete course only for a held direction',()=>{
    const g = new Glide(glideSettings({speed:'slow'}));
    cruise(g,60,60);
    expect(cruise(g,32,60,1.3,14).x).toBe(0);
    expect(cruise(g,10,60,1.3,32).x).toBe(0);
    expect(cruise(g,10,60,1.3,-32).x).toBe(0);
    expect(cruise(g,8,60,1.3,-32).length()).toBeLessThan(.04);
    const delta=cruise(g,9,60,1.3,-32);
    expect(Math.atan2(delta.x,-delta.z)).toBeCloseTo(-Math.PI/12);
    const next=cruise(g,9,60,1.3,162);
    expect(next.z).toBeGreaterThan(0);
  });

  it('full lock rejects sideways travel until neutral, even after a head turn',()=>{
    const g=new Glide(glideSettings({course:'locked'}));
    cruise(g,48,60);
    expect(cruise(g,30,60,1.2,45).x).toBe(0);
    expect(cruise(g,30,60,1.2,90).length()).toBe(0);
    g.advance(.016,0,0,0,1.2,false,true);
    expect(cruise(g,32,60,Math.PI/2,90).z).toBeLessThan(0);
  });

  it('rejects drift, large time gaps and non-finite input, then requires neutral',()=>{
    const g=new Glide();
    for (let i=0;i<50;i++) g.advance(.02,.025,.01,0,0,false,false);
    expect(g.shade).toBe(0);
    expect(cruise(g,60,60).length()).toBeGreaterThan(.1);
    for(const dt of [.9,Number.NaN,-.1]){
      expect(g.advance(dt,1,0,0,0,false,false).length()).toBe(0);
      expect(cruise(g,40,60).length()).toBe(0);
      expect(g.shade).toBe(0);
      g.advance(.02,0,0,0,0,false,true);
      expect(cruise(g,40,60).z).toBeLessThan(0);
    }
  });

  it('takes one measured step per beat, independent of display rate',()=>{
    for(const fps of [60,72,90,120]){
      const g=new Glide(glideSettings({motion:'steps',vignette:false,speed:'slow'}));
      expect(cruise(g,fps,fps).z).toBeCloseTo(-1.05);
      expect(g.shade).toBe(0);
      g.reset();
      expect(g.advance(1/fps,0,0,1,1,false,true).y).toBeCloseTo(.25);
      expect(g.advance(1/fps,0,0,0,1,false,true).y).toBe(0);
    }
  });

  it('rate-limits lateral and pitch snaps, even when the input abruptly reverses',()=>{
    const g=new Glide();
    expect(g.turn(.08,0,.01)).toBe(0);
    expect(g.turn(1,.4,.01)).toBe(1);
    expect(g.aperture).toBeLessThan(1);
    expect(g.turn(-1,0,.48)).toBe(0);
    expect(g.turn(0,-1,.02)).toBe(-2);
    expect(g.turn(0,1,.5)).toBe(2);
  });

  it('respects reduced motion, tolerates an unavailable store and remembers an explicit choice',()=>{
    const store=new Map<string,string>();
    try {
      vi.stubGlobal('matchMedia',()=>({matches:true}));
      vi.stubGlobal('localStorage',{getItem:(k:string)=>store.get(k)??'{',setItem:(k:string,v:string)=>store.set(k,v)});
      expect(loadGlide().motion).toBe('steps');
      expect(loadGlide()).toMatchObject({speed:'fast',autoSteps:true});
      expect(glideSettings({speed:'slow'}).speed).toBe('slow');
      store.set('locus-web.glide.v1',JSON.stringify({speed:'medium',vignette:false}));
      const g=new Glide(loadGlide());
      expect(g.settings).toMatchObject({speed:'medium',vignette:false,autoSteps:true});
      g.configure({motion:'smooth',speed:'fast',vignette:false,autoSteps:false});
      expect(loadGlide()).toEqual(g.settings);
      vi.stubGlobal('localStorage',{setItem:()=>{throw Error();}});
      g.configure({speed:'medium'});
      expect(g.settings.speed).toBe('medium');
    } finally {vi.unstubAllGlobals();}
  });
});

describe('transient pinches',()=>{
  const origin=new Vector3(.15,1.2,-.34);
  it('distinguishes a tap, cancellation, loss and deliberate sideways motion',()=>{
    const p=new PinchGlide();
    p.begin(origin,0,0,false);
    p.pose(origin.clone().addScalar(.01));
    expect(p.release(true)).toBe(true);
    p.begin(origin,0,0,false);
    expect(p.release(false)).toBe(false);
    p.begin(origin,0,0,false);
    p.pose(origin.clone().addScalar(1));
    expect(p.active).toBe(false);
    p.begin(origin,0,0,false);
    p.pose(origin.clone().add(new Vector3(-.09,.061,0)));
    expect(p.takeTurn()).toBe(-1);
    for (let i=0;i<120;i++) {
      p.pose(origin.clone().add(new Vector3(-.1,0,0)));
      expect(p.takeTurn()).toBe(0);
    }
    p.pose(origin);
    p.pose(origin.clone().add(new Vector3(.1,0,0)));
    expect(p.takeTurn()).toBe(1);
    expect(p.forward).toBe(0);
    p.pose(origin);
    expect(p.takeTurn()).toBe(0);
    expect(p.release(true)).toBe(false);
  });

  it('projects the grip in the starting head frame and preserves the rig angle',()=>{
    const p=new PinchGlide();
    p.begin(origin,Math.PI/2,-.35,true);
    p.pose(origin.clone().add(new Vector3(-.15,0,0)));
    expect(p.yaw).toBeCloseTo(Math.PI/2-.35);
    expect(p.right).toBeCloseTo(0);
    expect(p.forward).toBeCloseTo(1);
    p.pose(origin);
    p.pose(origin.clone().add(new Vector3(0,.14,0)));
    expect(p.lift).toBe(1);
    expect(p.release(true)).toBe(false);
    expect(p.lift).toBe(0);
  });
});
