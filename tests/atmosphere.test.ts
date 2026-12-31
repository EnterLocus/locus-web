import { describe, it, expect } from 'vitest';
import { advanceAtmosphere, airParams, canShow, eclipseOffset, eclipseSeconds, normalizeAir,
  originalAir, solarDimming, writeAir } from '../src/core/atmosphere';
import { skyLayers } from '../src/engine/SkyMask';
import { evaluateSunPath, lowSunHour, roomSunsetAzimuth, sunArcs } from '../src/core/coordinates';
import { ArrayCamera, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { oceanGrid, partitionSea, seaIsOpaque } from '../src/engine/Ocean';
import type { RoomManifest, ViewManifest } from '../src/types/catalog';

const natural = {
  sky:{maskUrl:'mask.webp'}, environment:{sunPath:{daySky:{}}},
  water:{regions:[{contactCalibration:{waterCoverageUrl:'water.webp'},blend:{horizonSkirt:true}}]},
} as ViewManifest;

describe('Atmosphere and sharing',()=>{
  it('keeps the low sun for a shared transit without changing the normal day path',()=>{
    const q=new URLSearchParams('sky=solar&solarElevation=21&progress=0');
    const a=normalizeAir(airParams(q),natural);
    expect(a).toMatchObject({solarElevation:21,playing:true,progress:0});
    const sp={...natural.environment.sunPath!,maxElevationDegrees:54};
    expect(evaluateSunPath(sp,12,'authored',undefined,a.solarElevation).elevationDegrees).toBe(21);
    const link=new URLSearchParams();
    writeAir(link,a);
    expect(normalizeAir(airParams(link),natural)).toEqual(a);
    expect(normalizeAir({...a,solarElevation:NaN},natural).solarElevation).toBeUndefined();
    expect(normalizeAir({...a,solarElevation:-80},natural).solarElevation).toBe(10);
    const day=normalizeAir({...a,sky:'original'},natural);
    expect(day.solarElevation).toBeUndefined();
    expect(evaluateSunPath(sp,12,'authored',undefined,day.solarElevation).elevationDegrees).toBe(54);
  });
  it('cannot expose unmasked stars, a noon eclipse behind solid scenery or unregistered surf',()=>{
    const fixed = { environment:{} } as ViewManifest;
    expect(normalizeAir({sky:'solar',cycle:120,surf:true},fixed)).toEqual(originalAir);
    const dark = {...natural,environment:{}};
    expect(canShow(dark,'lunar')).toBe(true);
    expect(canShow(dark,'solar')).toBe(false);
    expect(normalizeAir({weather:'snow',cycle:600,amount:NaN,swell:99},dark))
      .toMatchObject({weather:'snow',cycle:0,amount:.55,swell:2});
  });
  it('keeps terrestrial skies and rain out of space and underwater',()=>{
    for (const feature of [{flexibleMotion:{underwater:{}}},{celestial:{}},{nearOrbit:{}},{blackHole:{}}]) {
      const scene = {...natural,environment:{},...feature} as ViewManifest;
      expect(normalizeAir({sky:'solar',weather:'rain'},scene)).toEqual(originalAir);
      expect(normalizeAir({sky:'moon',weather:'snow'},scene)).toEqual(originalAir);
    }
  });
  it('runs original day paths in ten minutes and preserves explicit clock settings',()=>{
    for (const view of [natural, {...natural,environment:{sunPath:{maxElevationDegrees:54}}} as ViewManifest]) {
      const entry=normalizeAir(undefined,view);
      expect(entry.cycle).toBe(600);
      expect(advanceAtmosphere(entry,17.25,300)).toBeCloseTo(5.25);
      expect(advanceAtmosphere(entry,17.25,600)).toBeCloseTo(17.25);
      for (const cycle of [0,120,600,86400] as const) {
        const air=normalizeAir({cycle,sunsetAzimuth:-161},view);
        const query=new URLSearchParams();
        writeAir(query,air,true);
        expect(query.get('cycle')).toBe(String(cycle));
        expect(normalizeAir(airParams(query),view)).toEqual(air);
      }
    }
    for (const sky of ['lunar','solar','fireworks'] as const)
      expect(normalizeAir({sky,cycle:600},natural).cycle).toBe(0);
    expect(normalizeAir({sunsetAzimuth:Infinity},natural).sunsetAzimuth).toBeUndefined();
  });
  it('registers all sunset bearings across the seam while retaining native daylight durations',()=>{
    const path=natural.environment.sunPath!;
    const room={viewForwardYawRadians:0,seats:[{yawRadians:Math.PI/2}]} as RoomManifest;
    expect(roomSunsetAzimuth(room,{...natural,panorama:{initialYawDegrees:25}} as ViewManifest)).toBeCloseTo(65);
    for(const arc of sunArcs) {
      let lo=12,hi=23;
      for(let i=0;i<32;i++) {
        const h=(lo+hi)*.5;
        if(evaluateSunPath(path,h,arc).elevationDegrees>0)lo=h;else hi=h;
      }
      const from=evaluateSunPath(path,lo,arc,undefined,undefined,-179.8);
      expect(from.elevationDegrees).toBeCloseTo(0);
      expect(from.azimuthDegrees).toBeCloseTo(-179.8);
      const ridge=new Float32Array(360);
      for(let j=0;j<32;j++) ridge[j]=ridge[359-j]=9;
      const hour=lowSunHour(path,arc,ridge,true,-179.8);
      const at=evaluateSunPath(path,hour,arc,ridge,undefined,-179.8);
      expect(at.elevationDegrees).toBeCloseTo(12.5,1);
      expect(hour).toBeLessThan(lo);
    }
  });
  it('round-trips clear eclipse, Moon, wet coast and time-lapse settings',()=>{
    for(const input of [
      'sky=moon&phase=.25&weather=snow&amount=.54&cycle=600',
      'sky=solar&progress=.5&play=0&surf=1&swell=1.35&weather=rain&cycle=120',
      'weather=rain&cycle=86400&amount=.22&arc=winter',
    ]) {
      const a=normalizeAir(airParams(new URLSearchParams(input)),natural);
      const p=new URLSearchParams();
      writeAir(p,a);
      expect(normalizeAir(airParams(p),natural)).toEqual(a);
      if(a.sky==='solar') expect(a).toMatchObject({playing:false,cycle:0,weather:'clear',progress:.5});
    }
  });
  it('plays one transit, holds totality if paused, and uses simulated elapsed time',()=>{
    const a=normalizeAir({sky:'lunar'},natural);
    expect(advanceAtmosphere(a,0,eclipseSeconds*.5)).toBe(0);
    expect(a.progress).toBe(.5);
    a.playing=false;
    advanceAtmosphere(a,0,1000);
    expect(a.progress).toBe(.5);
    a.playing=true;
    advanceAtmosphere(a,0,1000);
    expect(a.progress).toBe(1);
    expect(a.playing).toBe(false);
    expect(advanceAtmosphere(normalizeAir({cycle:120},natural),23.8,2)).toBeCloseTo(.2);
    expect(advanceAtmosphere(normalizeAir({cycle:86400},natural),9,3600)).toBe(10);
  });
  it('has symmetric contact and obscuration, without a discontinuity at totality',()=>{
    expect(solarDimming(.5)).toBeCloseTo(1);
    expect(solarDimming(1)).toBe(0);
    let last=-3;
    for(let i=0;i<=500;i++) {
      const t=i/500;
      expect(eclipseOffset(t)).toBeGreaterThan(last);
      expect(solarDimming(t)).toBeCloseTo(solarDimming(1-t));
      last=eclipseOffset(t);
    }
  });
});

describe('Skyline and water tessellation',()=>{
  it('only drifts clouds detached from the skyline, including across the seam',()=>{
    const w=24,h=12;
    const m=new Uint8ClampedArray(w*h*4).fill(255);
    function block(x:number,y:number){m[4*(x+y*w)]=0;}
    for(let x=0;x<w;x++)for(let y=5;y<h;y++) block(x,y);
    block(0,4);block(0,3);block(w-1,3);
    expect(skyLayers(m,w,h)).toBeNull();
    block(9,2);
    const split=skyLayers(m,w,h)!;
    const value=(x:number,y:number)=>Array.from(split.slice((x+(h-1-y)*w)*2,(x+1+(h-1-y)*w)*2));
    expect(value(9,2)).toEqual([255,255]);
    expect(value(23,3)).toEqual([0,0]);
    expect(value(8,2)).toEqual([255,0]);
    expect(value(8,7)).toEqual([0,0]);
  });
  it('partitions the sea only along existing edges and omits no triangle',()=>{
    const sea=oceanGrid(1600,72), vertices=sea.getAttribute('position');
    const indices=sea.index!.array;
    const faces=()=>{
      const ids:string[]=[];
      for(let i=0;i<indices.length;i+=3) ids.push(indices.subarray(i,i+3).join(','));
      return ids.sort();
    };
    const original=faces(), reach=partitionSea(sea,1600);
    const [near,far]=sea.groups;
    expect(near.start).toBe(0);
    expect(near.count).toBeGreaterThan(0);
    expect(far.count).toBeGreaterThan(0);
    expect(far.start).toBe(near.count);
    expect(near.count+far.count).toBe(indices.length);
    expect(faces()).toEqual(original);
    let max=0;
    for(let i=0;i<near.count;i++){
      const n=indices[i];
      max=Math.max(max,Math.hypot(vertices.getX(n),vertices.getZ(n)));
    }
    expect(max).toBeLessThanOrEqual(reach);
    sea.dispose();
  });
  it('retains the mask for grazing waves, either lowered eye and tilted water',()=>{
    const plane=new Matrix4().makeRotationY(.3).setPosition(0,7.5,0);
    const here=new Vector3(0,8.1,0);
    expect(seaIsOpaque(plane,24,.04,here,null)).toBe(true);
    expect(seaIsOpaque(plane,24,.17,here,null)).toBe(false);
    const left=new PerspectiveCamera(), right=new PerspectiveCamera();
    left.matrixWorld.setPosition(-.033,8.11,0);
    right.matrixWorld.setPosition(.033,8.09,0);
    const stereo=new ArrayCamera([left,right]);
    expect(seaIsOpaque(plane,24,.04,here,stereo)).toBe(true);
    right.matrixWorld.setPosition(.033,7.78,0);
    expect(seaIsOpaque(plane,24,.04,here,stereo)).toBe(false);
    expect(seaIsOpaque(new Matrix4().makeRotationX(.02),24,.04,here,null)).toBe(false);
  });
  it('leaves no horizon hole or reversed triangles between the fine grid and far wings',()=>{
    const g=oceanGrid(1600);
    g.computeBoundingBox();
    expect(g.boundingBox?.max.x).toBe(1600);
    expect(g.boundingBox?.min.z).toBe(-1600);
    const p=g.getAttribute('position');
    let last=-1700;
    for(let i=0;i<=176;i++){
      const x=p.getX(i);
      expect(x).toBeGreaterThan(last);
      if (Math.abs(x)<8) expect(x-last).toBeLessThan(.26);
      last=x;
    }
    g.dispose();
  });
});
