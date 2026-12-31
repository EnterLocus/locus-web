export const voices = {lift: 3, break: 7, fan: 3, glitter: 4} as const;
export type Sound = keyof typeof voices;
export const sampleRate = 24000;

// A band-limited, aperiodic pressure wave. Run two short resonators in
// series so the distant bass does not bring a white-noise hiss with it.
function band(hz: number, q: number) {
  const w = 2 * Math.PI * hz / sampleRate, a = Math.sin(w) / (2*q);
  const b = a / (1+a), c = 2 * Math.cos(w) / (1+a), d = (a-1) / (a+1);
  let x1=0, x2=0, y1=0, y2=0, z1=0, z2=0;
  const makeUp = Math.sqrt(q * sampleRate / hz);
  return (x: number) => {
    const y = b * (x-x2) + c*y1 + d*y2;
    const z = b * (y-y2) + c*z1 + d*z2;
    x2=x1; x1=x; y2=y1; y1=y; z2=z1; z1=z;
    return z * makeUp;
  };
}

/**
 * Original synthesis. Match the envelope of the native outdoor
 * mix: short mortar, round bass pressure and rolling reflections, then
 * sparse separate sparks. No recordings are bundled with the Web client.
 */
export function synthesize(kind:Sound, variant:number) {
  const rate=sampleRate;
  const lift=kind==='lift', fan=kind==='fan', crackle=kind==='glitter';
  const large=kind==='break' && variant>=3;
  const n=Math.round(rate * (crackle ? 2.35 : lift ? .85 : fan ? 1.48 : large ? 2.55 : 1.8));
  const out=new Float32Array(n);
  let seed=({lift:579,break:317,fan:128,glitter:9831}[kind]+variant*8669)>>>0;
  const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
  const noise=()=>2*random()-1;

  if (crackle) {
    const air = band(3450+variant*330, .59);
    for (let k=0;k<8+variant;k++) {
      const offset=.054 + random()**1.5 * (.95 + variant*.24);
      for(let j=0;j<10;j++){
        const start=Math.floor(rate * (offset+random()**2*.31));
        const strength=.06 + random()**3*.9;
        const decay=.0017+.008*random();
        for(let i=0;i<rate*.058;i++){
          const t=i/rate;
          out[start+i]+=strength*air(noise())*Math.min(1,t*4300)*Math.exp(-t/decay);
        }
      }
    }
  } else {
    // Only the high shells excite the lowest octave. Leave a band around
    // 110–180 Hz for small drivers. Each reflection has a different colour.
    const pitch = (large ? 34 : lift ? 68 : fan ? 64 : 74) * (1 + .12 * noise());
    const bass = band(pitch,large ? 1.38 : .98);
    const body = band(large ? 76 + noise()*14 : 111 + noise()*26,.93);
    const snap = band(large ? 131 : 176 + noise()*24,.80);
    const air = band(fan ? 1320 : 870,.67);
    const scale = (large ? 1.04 : fan ? .77 : lift ? .40 : .65) * (1 + .09*noise());
    const attack = large ? .012 : .008;
    for(let i=0;i<n;i++){
      const t=i/rate;
      const sub=bass(noise()), mid=body(noise()), high=snap(noise()), hiss=air(noise());
      const direct=Math.min(1,t/attack)*Math.exp(-Math.max(0,t-attack)/(large ? .071 : .021));
      const pressure=(large ? .78*sub+.28*mid+.25*high+.025*hiss :
        (lift ? .83 : .60)*sub+.80*mid+.49*high+.079*hiss)*direct;
      const s=t/scale;
      // Reflections roll back in overlapping waves. Decorrelation and the
      // short, soft attack avoid a second apparent detonation.
      const returnWave=(1-Math.exp(-13*s))*Math.exp(-3.63*s)*
        (1+.18*Math.sin(25*s+variant)+.13*Math.sin(69*s+.32*variant));
      const tail=large ? 1.76*sub+.47*mid+.09*high : .48*sub+.24*mid+.07*high;
      const plume = (fan ? .20 : lift ? .056 : .012)*hiss*(1-Math.exp(-39*s))*Math.exp(-4.7*s);
      out[i]=pressure+tail*returnWave+plume;
    }
  }

  let peak=0, energy=0;
  for(let i=0;i<n;i++){
    out[i]*=Math.min(1,i/24,(n-1-i)/256);
    energy+=out[i]*out[i]; peak=Math.max(peak,Math.abs(out[i]));
  }
  const rms=crackle ? .019 : lift ? .043 : fan ? .051 : large ? .178 : .078;
  const gain=Math.min(rms*Math.sqrt(rate/energy),(.72+random()*.06)/peak);
  for(let i=0;i<n;i++) out[i]*=gain;
  return out;
}
