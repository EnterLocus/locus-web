import { describe, expect, it } from 'vitest';
import { fireworkScore, fireworksFov, relativeTime, showSeconds } from '../src/core/fireworks';
import { advanceAtmosphere, airParams, normalizeAir, writeAir } from '../src/core/atmosphere';
import { festivalStars } from '../src/engine/FireworkStars';
import { fireworkCues } from '../src/audio/FireworkSound';
import { synthesize, voices, type Sound } from '../src/audio/pyroField';
import { rainField, rainRate } from '../src/audio/rainField';
import type { ViewManifest } from '../src/types/catalog';

const shore={environment:{},sky:{maskUrl:'sky.webp'}} as ViewManifest;

describe('Fireworks',()=>{
  it('preserves a paused show across links and does not stop when the clock wraps',()=>{
    const a=normalizeAir({sky:'fireworks',cycle:120,weather:'rain',progress:.99,playing:false},shore);
    expect(a).toMatchObject({weather:'clear',cycle:0});
    const link=new URLSearchParams();
    writeAir(link,a);
    const copy=normalizeAir(airParams(link),shore);
    expect(copy).toEqual(a);
    advanceAtmosphere(copy,23,1);
    expect(copy.progress).toBe(.99);
    copy.playing=true;
    expect(advanceAtmosphere(copy,23,.02*showSeconds)).toBe(23);
    expect(copy.progress).toBeCloseTo(.01);
    expect(copy.playing).toBe(true);
    expect(relativeTime(.2,showSeconds-.1)).toBeCloseTo(.3);
    expect(relativeTime(showSeconds-.1,.2)).toBeCloseTo(-.3);
    expect(normalizeAir(a,{environment:{}} as ViewManifest).sky).toBe('original');
  });

  it('widens framing for the twin shells without zooming in on landscape',()=>{
    for (const aspect of [390/844,390/718,.75,1]) {
      const vertical=fireworksFov(aspect);
      expect(vertical).toBeLessThanOrEqual(114);
      expect(Math.atan(Math.tan(vertical*Math.PI/360)*aspect)*180/Math.PI).toBeGreaterThan(33);
    }
    expect(fireworksFov(16/9,68)).toBe(68);
    expect(fireworksFov(1.2)).toBe(83);
  });

  it('keeps the Grand Finale wall, crown and comet timings and all eleven shapes',()=>{
    expect(showSeconds).toBe(78);
    expect(fireworkScore).toHaveLength(105);
    expect(new Set(fireworkScore.map(f=>f.form)).size).toBe(11);
    expect(fireworkScore.filter(b=>b.form==='brocade'&&b.time>=66.8&&b.time<67.3)).toHaveLength(7);
    expect(fireworkScore.filter(b=>b.form==='brocade'&&b.time===68.4)).toHaveLength(3);
    const crown=fireworkScore.find(b=>b.time===69)!;
    expect(crown).toMatchObject({x:0,radius:215,flight:3.9,outer:'amber',pistil:'crimson'});
    expect(crown.height).toBeCloseTo(444.24,1);
    expect(fireworkScore.at(-1)!.time).toBeCloseTo(70.04);
    for(const b of fireworkScore)expect(b.time-b.flight).toBeGreaterThanOrEqual(0);
  });

  it('synchronizes the first report of a salvo and leaves room for the crown',()=>{
    const hits=fireworkCues.filter(c=>c.kind==='break');
    expect(hits.length).toBeLessThan(fireworkScore.length / 2);
    for (const b of fireworkScore.filter(b=>b.form!=='mineWall'&&b.form!=='cometWall')) {
      expect(hits.some(h=>h.time<=b.time && b.time-h.time<.24)).toBe(true);
    }
    expect(hits.find(c=>c.time===68.4)).toMatchObject({x:0,count:3});
    expect(hits.some(c=>c.time===69)).toBe(true);
    for(const c of fireworkCues) {
      const b=c.shell;
      if(c.kind==='break')expect(c.time).toBe(b.time);
      if(c.kind==='lift'||c.kind==='fan')expect(c.time).toBe(b.time-b.flight);
      expect(c.level).toBeGreaterThan(0);
    }
  });

  it('fits every lift and burst, including the seam, in the shared instance buffer',()=>{
    const {blocks,peak}=festivalStars();
    expect(blocks).toHaveLength(fireworkScore.length);
    expect(peak).toBeLessThan(12000);
    let max=0;
    for(let frame=0;frame<showSeconds*60;frame++){
      let n=0;
      blocks.forEach((s,i)=>{
        const b=fireworkScore[i], age=relativeTime(frame/60,b.time);
        if(age>=-b.flight && age<s.end)n+=(age<0?s.rising:s.stream).length/20;
      });
      max=Math.max(n,max);
    }
    expect(max).toBeLessThanOrEqual(peak);
    expect(max).toBeGreaterThan(5000);
    expect(blocks.every(b=>b.stream.every(Number.isFinite))).toBe(true);
  });
});

describe('Scene sound synthesis',()=>{
  it('keeps each family of reports distinct and avoids clipped or discontinuous endings',()=>{
    for(const k of Object.keys(voices) as Sound[]){
      const peaks=new Set<number>();
      for(let i=0;i<voices[k];i++){
        const samples=synthesize(k,i);
        const peak=samples.reduce((v,x)=>Math.max(v,Math.abs(x)),0);
        expect(peak).toBeGreaterThan(0);
        expect(peak).toBeLessThan(1);
        expect(Math.abs(samples.at(-1)!)).toBeLessThan(.0001);
        peaks.add(peak);
      }
      expect(peaks.size).toBe(voices[k]);
    }
  });

  it('uses distinct stereo rain loops with sparser close impacts in drizzle',()=>{
    function energy(layer:'drops'|'taps'|'wash', duration:number) {
      const [l,r]=rainField(layer);
      expect(l.length).toBe(rainRate*duration);
      expect(l.length).toBe(r.length);
      let diff=0,active=0;
      for(let i=0;i<l.length;i++) {
        diff+=Math.abs(l[i]-r[i]);
        if(Math.abs(l[i])>.001) active++;
      }
      expect(diff).toBeGreaterThan(0);
      return active/l.length;
    }
    expect(energy('wash',19)).toBeGreaterThan(0);
    expect(energy('taps',17)).toBeLessThan(energy('drops',23));
  });
});
