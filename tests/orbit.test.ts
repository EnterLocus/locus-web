import { describe, expect, it } from 'vitest';
import { discFov } from '../src/core/navigation';
import { readDisc } from '../src/core/state';
import { orbitClock, orbitGeometry } from '../src/engine/BlackHole';
import { swimTiming } from '../src/engine/MotionField';
import { reliefProfile } from '../src/engine/SkyMask';
import type { BlackHoleSpec, OrbitTables, ViewManifest } from '../src/types/catalog';

const tables: OrbitTables = {url:'fixture.bin',lensWidth:8,polar:[8,4],noise:[4,4],halo:[2,1]};
const spec: BlackHoleSpec = {
  tables, compact:tables, yawDegrees:0, elevationDegrees:12, observerRadius:30, discMapMaxAngleDegrees:35,
  disc:{inner:6,outer:16,spin:1,iscoPeriodSeconds:60,regenerationSeconds:72,profileExponent:3,
    contrast:1, peakTemperatureKelvin:4600,textureLogSpan:.5,exposure:.72},
  glow:.19,doppler:.65,drift:{degreesPerSecond:.2,axis:'up'},
  flares:{intervalSeconds:5,lifeSeconds:8,brightness:5,radiusRange:[1.5,2.6],width:.7,arcLength:2.5},
};

describe('orbital disc',()=>{
  it('projects a stable orthogonal frame and the Schwarzschild shadow',()=>{
    const {centre,up,right,axis,critical}=orbitGeometry(spec);
    expect(centre.z).toBeLessThan(0);
    expect(right.x).toBeCloseTo(1);
    expect(up.y).toBeGreaterThan(0);
    expect(centre.dot(up)).toBeCloseTo(0);
    expect(axis).toBe(up);
    expect(Math.sin(critical)**2).toBeCloseTo(27*(1-2/30)/30**2,10);
    expect(discFov(16/9)).toBe(49);
    expect(discFov(430/755)).toBeGreaterThan(100);
    expect(discFov(.1)).toBe(122);
  });

  it('regenerates only the hidden stream and preserves visible phase over boundaries',()=>{
    const clock=orbitClock(spec);
    for (const t of [36,72,144,86400]) {
      clock.update(t-1e-6);
      const before=clock.streams.map(s=>s.clone());
      clock.update(t+1e-6);
      expect(Math.hypot(...clock.streams.map(s=>s.w))).toBeCloseTo(1,9);
      for(let i=0;i<2;i++) {
        const b=before[i], a=clock.streams[i];
        if(b.w>.5) {
          expect(a.x).toBe(b.x);
          expect(a.y).toBe(b.y);
          expect(a.z-b.z).toBeCloseTo(-2e-6/60,9);
        } else {
          expect(a.x).not.toBe(b.x);
          expect(a.w).toBeLessThan(1e-6);
        }
      }
      expect(clock.sparks.every(s=>s.z>=0 && s.z<=5)).toBe(true);
    }
    clock.update(4,0);
    expect(clock.rotation.x).toEqual(1);
    const flow=clock.streams[0].clone();
    clock.update(4,450);
    expect(clock.rotation.y).toBeCloseTo(-1);
    expect(clock.streams[0]).toEqual(flow);
  });

  it('limits sharing values and ignores orbital settings on other skies',()=>{
    const ring={blackHole:spec} as ViewManifest;
    const url=new URLSearchParams('flow=100&doppler=0');
    expect(readDisc(ring,url)).toEqual({flow:3,doppler:0});
    expect(readDisc(ring,new URLSearchParams('flow=NaN&doppler=Infinity'))).toEqual({flow:1,doppler:.65});
    expect(readDisc({} as ViewManifest,url)).toBeUndefined();
  });
});

it('slows both directions of the shoal without shifting pulsing swimmers',()=>{
  const a=swimTiming(.26), b=swimTiming(-.26);
  expect(a.rate).toBeCloseTo(.30,2);
  expect(a.rate).toBe(b.rate);
  expect(a.lead).toBeGreaterThan(b.lead);
  expect(swimTiming(.26,true).lead).toBe(0);
  expect(swimTiming(.12).rate).toBeGreaterThan(a.rate);
});

it('uses one big-endian skyline for CPU sunlight and GPU coverage',()=>{
  const bytes=new Uint8Array(16384);
  bytes.set([0x80,0x00,0x7f,0xff,0xff,0xff]);
  const full=reliefProfile(bytes,16384);
  expect(full.ridge[0]).toBeCloseTo(90/65535,7);
  expect(full.ridge[1]).toBeCloseTo(-90/65535,7);
  expect(full.ridge[2]).toBe(90);
  expect(full.texture.image.width).toBe(8192);
  expect(full.texture.image.data).toEqual(bytes);
  const small=reliefProfile(bytes,4096);
  expect(small.ridge[0]).toBe(full.ridge[1]);
  expect(small.texture.image.height).toBe(1);
  expect(()=>reliefProfile(bytes.subarray(2),8192)).toThrow(/skyline/);
});
