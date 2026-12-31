import { expect, it } from 'vitest';
import { seaSpectrum, seaSlope } from '../src/engine/SeaSpectrum';

it('keeps wave normals aligned with the displaced water, including tile boundaries', () => {
  const {height, slope} = seaSpectrum();
  const n = height.image.width;
  const h = height.image.data as Uint8Array;
  const g = slope.image.data as Uint8Array;
  // Check each phase separately. Frequencies are centred at 13 waves
  // per tile. The normal field is minus the gradient of displacement.
  for(const phase of [0,1]) {
    const zAt = (x:number,y:number) => h[
      2*(((y+n)%n)*n+(x+n)%n)+phase];
    for(const [axis,dx,dy] of [[0,1,0],[1,0,1]]) {
      let error=0,energy=0;
      for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
        const s = g[4*(y*n+x)+phase*2+axis]-127.5;
        const derived = (zAt(x-dx,y-dy)-zAt(x+dx,y+dy))*n/(4*Math.PI*13);
        error+=(s-derived)**2;
        energy+=s*s;
      }
      expect(energy/n/n).toBeGreaterThan(50);
      expect(Math.sqrt(error/energy)).toBeLessThan(.09);
    }
  }
  height.dispose();
  slope.dispose();
});

it('lets the coast share the submerged spectrum without coupling GPU lifetimes', () => {
  const a = seaSpectrum();
  const b = seaSlope();
  b.anisotropy = 4;
  expect(a.slope).not.toBe(b);
  expect(a.slope.anisotropy).toBe(1);
  expect(a.slope.image.data).toBe(b.image.data);
  b.dispose();
  a.slope.dispose();
  a.height.dispose();
});
