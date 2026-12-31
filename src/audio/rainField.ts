// Synthesize on demand in a worker. Relatively prime lengths keep the
// foreground transients out of step with the slow movement in the distance.
export const rainRate = 24000;
export type Stereo = [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];

export function rainField(layer: 'wash' | 'drops' | 'taps'): Stereo {
  const wash = layer === 'wash';
  const sparse = layer === 'taps';
  const seconds = wash ? 19 : sparse ? 17 : 23;
  const length = rainRate * seconds;
  const left = new Float32Array(length), right = new Float32Array(length);
  let seed = wash ? 3447 : sparse ? 59313 : 2731;
  const uniform = () => (seed = (Math.imul(1664525,seed)+1013904223) >>> 0) / 4294967296;
  const white = () => uniform()*2-1;
  if (wash) {
    // A correlated low bed, with wider reflections in the high bands.
    // Warm up the filters with the tail before computing the first sample.
    const noise = new Float32Array(length);
    for (let i=0;i<length;i++) noise[i]=white();
    for (const channel of [left,right]) {
      const side = new Float32Array(length);
      for (let i=0;i<length;i++) side[i]=white();
      let bass=0, mid=0, high=0, floor=0;
      for (let i=-1024;i<length;i++) {
        const idx = i < 0 ? length+i : i;
        const x = noise[idx], y = side[idx];
        bass += (.84*x+.61*y-bass)*.077;
        floor += (bass-floor)*.021;
        mid += (.38*x+.94*y-mid)*.31;
        high += (y-high)*.68;
        if (i>=0) {
          const t = i*2*Math.PI/length;
          const breeze = .95+.066*Math.cos(t*2)+.05*Math.cos(5*t+2.1)+.023*Math.sin(13*t);
          channel[i] = breeze*(.235*(bass-floor)+.127*mid+.047*high);
        }
      }
    }
  } else {
    // Distinct impacts on leaves and wet ground. One event reaches both
    // ears with slight differences in level and arrival time. No oscillators.
    for (let k=0;k<seconds*(sparse?18:184);k++) {
      const start = Math.floor(uniform()*length);
      const pan = white()*.89;
      const delay = Math.round(pan*9);
      const depth = uniform();
      const size = uniform()**3;
      const near = uniform()<(sparse?.104:.036);
      const power = (.06+.31*size)*(.47+.78*depth)*(near ? 1.15 : 1);
      const l = power*Math.sqrt(.5-.5*pan), r = power*Math.sqrt(.5+.5*pan);
      const wet = .22+.41*depth+.12*uniform();
      const attack = .08+.28*uniform();
      const decay = 1-1/(47+91*size+uniform()*36);
      // A small number of nearby splashes excite a short wet resonance
      // followed by a weaker, diffuse reflection from the ground.
      const pole = 2*.93*Math.cos((.18+uniform()*.43)*Math.PI);
      let q1=0,q2=0;
      let low=0, fast=0, envelope=1, head=1;
      for(let i=0; i<720; i++) {
        fast += (white()-fast)*wet;
        low += (fast-low)*(.23*wet);
        head *= 1-attack;
        let burst = fast-low;
        if (near) {
          const q = burst + pole*q1 - .8649*q2;
          burst += .39*(q-q2);
          q2=q1; q1=q;
        }
        const value = burst*envelope*(1-head);
        const idx=(start+i)%length;
        left[idx]+=l*value;
        right[(idx+delay+length)%length]+=r*value;
        if (near) {
          left[(idx+540)%length]+=r*value*.24;
          right[(idx+581)%length]+=l*value*.24;
        }
        envelope *= decay;
      }
    }
  }
  return [left,right];
}
