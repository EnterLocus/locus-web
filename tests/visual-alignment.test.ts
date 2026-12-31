import { describe, expect, it } from 'vitest';
import { skylineProfile } from '../src/engine/SkyMask';
import { daylightElevation, evaluateSunPath, lowSunHour, needsWaterCutout, ridgeHeight, solarAngles, sunArcs } from '../src/core/coordinates';
import type { SunPathSpec, WaterRegionSpec } from '../src/types/catalog';

describe('daylight direction and twilight', () => {
  const arc = { maxElevationDegrees: 32 } as SunPathSpec;
  it('keeps sunrise on the left and sunset on the right of a forward-facing viewer', () => {
    for (const [hour, azimuth, elevation] of [[6,-90,0], [12,0,32], [18,90,0], [24,-180,-32], [-6,90,0]]) {
      const state = evaluateSunPath(arc, hour);
      expect(state.azimuthDegrees).toBeCloseTo(azimuth);
      expect(state.elevationDegrees).toBeCloseTo(elevation);
      expect(state.directionToSun[0]).toBeCloseTo(Math.sin(azimuth * Math.PI / 180));
    }
    expect(evaluateSunPath(arc, 17.8).nightSkyVisibility).toBe(0);
    expect(evaluateSunPath(arc, 12).daySkyIntensity).toBe(1);
    expect(evaluateSunPath(arc, 23).nightSkyVisibility).toBe(1);
  });

  it('lights the valley at the local horizon while keeping the true solar vector',()=>{
    const sp={ ...arc, daySky: {haze:.1,exposure:1} };
    const ridge=new Float32Array(720).fill(5);
    const open=evaluateSunPath(sp,18,'summer');
    const valley=evaluateSunPath(sp,18,'summer',ridge);
    expect(valley.directionToSun).toEqual(open.directionToSun);
    expect(valley.phaseElevation).toBeCloseTo(open.elevationDegrees-5);
    expect(valley.goldenLight).toBeGreaterThan(open.goldenLight);
    expect(valley.sunLightColor[2]).toBeLessThan(open.sunLightColor[2]);
    expect(valley.ambientEV).toBeLessThan(open.ambientEV);
    expect(evaluateSunPath(sp,12,'winter',ridge)).toEqual(evaluateSunPath(sp,12,'winter'));
    expect(evaluateSunPath(sp,0,'summer',ridge).goldenLight).toBe(0);
  });

  it('does not let a single dark pixel black out the sky and filters across the seam',()=>{
    const ridge=new Float32Array(720).fill(4);
    ridge[719]=16;
    expect(daylightElevation(ridge,179.75,5)).toBeGreaterThan(-.2);
    expect(daylightElevation(ridge,-180,5)).toBeCloseTo(daylightElevation(ridge,180,5));
    expect(daylightElevation(ridge,180.0001,5)).toBeCloseTo(daylightElevation(ridge,179.9999,5));
  });

  it('moves along the seasonal orbit in true solar time, mirrored about local noon',()=>{
    expect(solarAngles(12,0).elevationDegrees).toBeCloseTo(65);
    expect(solarAngles(12,270).elevationDegrees).toBeCloseTo(65-23.4393);
    expect(solarAngles(12,60).elevationDegrees).toBeCloseTo(85.15,1);
    expect(solarAngles(18,0).azimuthDegrees).toBeCloseTo(90);
    for(const preset of sunArcs){
      const before=evaluateSunPath(arc,10,preset),after=evaluateSunPath(arc,14,preset);
      expect(before.elevationDegrees).toBeCloseTo(after.elevationDegrees);
      expect(before.azimuthDegrees).toBeCloseTo(-after.azimuthDegrees);
      expect(before.directionToSun[0]).toBeLessThan(0);
      const end=evaluateSunPath(arc,24,preset);
      expect(end.directionToSun).toEqual(evaluateSunPath(arc,0,preset).directionToSun);
    }
  });

  it('keeps the visible sunrise above the connected terrain through the panorama seam',()=>{
    const w=8,h=180;
    const mask=new Uint8ClampedArray(w*h*4).fill(255);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){
      if(y>=80+x || y===50) mask[(y*w+x)*4]=0;
    }
    const ridge=skylineProfile(mask,w,h);
    expect(ridge[0]).toBe(10);
    expect(ridgeHeight(ridge,180)).toBeCloseTo(6.5);
    expect(ridgeHeight(ridge,-180)).toBeCloseTo(6.5);
    for(const arcName of sunArcs){
      for(const dusk of [false,true]){
        const moment=lowSunHour(arc,arcName,ridge,dusk);
        const sea=lowSunHour(arc,arcName,undefined,dusk);
        expect(Math.abs(moment-12)).toBeLessThan(Math.abs(sea-12));
        const sun=evaluateSunPath(arc,moment,arcName);
        expect(sun.elevationDegrees-ridgeHeight(ridge,sun.azimuthDegrees)).toBeCloseTo(3.5,2);
      }
    }
  });

});

describe('room and water contact', () => {
  const bed = { pose: { translationMeters: [0, -0.35, 0] } } as WaterRegionSpec;

  it('keeps the surface continuous below a deck and protects interiors at or below water level', () => {
    expect(needsWaterCutout(0, 0.22, bed)).toBe(false);
    expect(needsWaterCutout(0, 0.35, bed)).toBe(true);
    expect(needsWaterCutout(-1, 0.35, bed)).toBe(true);
    expect(needsWaterCutout(0, 0.5, { ...bed, blend: { roomKeepOut: false } })).toBe(false);
    expect(needsWaterCutout(0, 0.22, {
      ...bed, pose: { ...bed.pose, orientationXYZW: [0.6, 0, 0, 0.8] },
    })).toBe(true);
  });
});
