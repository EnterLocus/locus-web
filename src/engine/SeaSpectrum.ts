import * as THREE from 'three';

// A narrow, directional band of deep-water waves. Integer frequencies
// close on the texture boundaries. Store two quadratures of the surface
// gradient, so crests can travel through a moving group without sliding
// a single normal map across the entire sea.
const n = 256;
function sampleSpectrum() {
  const bands = 128;
  const table = new Float32Array(n);
  for (let i=0; i<n; i++) table[i] = Math.cos(i*2*Math.PI/n);
  const g = new Float32Array(4*n*n);
  const height = new Float32Array(2*n*n);
  let seed = 930111;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0) / 4294967296;
  for (let j=0; j<bands; j++) {
    const angle = 1.22*(random()+random()-1);
    const frequency = 13 * (1+.66*(random()+random()-1));
    const kx = Math.round(frequency*Math.cos(angle)), kz = Math.round(frequency*Math.sin(angle));
    const dx = kx/Math.hypot(kx,kz), dz = kz/Math.hypot(kx,kz);
    const inv = 13/Math.hypot(kx,kz);
    const start = Math.floor(n*random());
    for (let z=0, i=0; z<n; z++) {
      let a = start+z*kz;
      for (let x=0; x<n; x++, a+=kx) {
        const c = table[a&255], s = table[(a-64)&255];
        // The horizontal normal is minus the height gradient. The
        // integral includes a quarter turn and 1 / wave number.
        height[i/2] -= s*inv;
        height[i/2+1] += c*inv;
        g[i++]+=c*dx; g[i++]+=c*dz;
        g[i++]+=s*dx; g[i++]+=s*dz;
      }
    }
  }
  function pack(f: Float32Array) {
    const data = new Uint8Array(f.length);
    for (let i=0;i<data.length;i++) data[i] = Math.min(255,Math.max(0,Math.round(127.5+4*f[i])));
    return data;
  }
  return { slope:pack(g), height:pack(height) };
}

// Keep 384 KiB of immutable samples after the first ocean. View changes
// must not regenerate eight million terms on the input thread. Each stage
// still owns its textures and may dispose of them independently.
let samples: ReturnType<typeof sampleSpectrum> | undefined;
function map(data: Uint8Array, format: THREE.PixelFormat) {
  const tex = new THREE.DataTexture(data,n,n,format);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function seaSlope() {
  samples ??= sampleSpectrum();
  return map(samples.slope,THREE.RGBAFormat);
}

export function seaSpectrum() {
  samples ??= sampleSpectrum();
  return { slope:seaSlope(), height:map(samples.height,THREE.RGFormat) };
}

export const swellHeightGLSL=/* glsl */`
  uniform sampler2D uDisplacement;
  float verticalBand(vec2 p,float t,vec2 wind,float k,vec2 offset) {
    float phase=.5*sqrt(9.81*k)*t;
    vec2 local=vec2(dot(p,wind),dot(p,vec2(-wind.y,wind.x)));
    vec2 uv=(local*k-vec2(phase,0.))/81.6814;
    vec2 h=textureLod(uDisplacement,uv+offset,0.).rg-.5;
    return dot(h,vec2(cos(phase),sin(phase)))/k;
  }
  float crestHeight(vec2 p,float t) {
    float longWave = .59*verticalBand(p,t,vec2(.417,.909),.672,vec2(.0));
    float crossWave = .37*verticalBand(p,t,vec2(-.29,.957),1.52,vec2(.317,.61));
    return (longWave+crossWave)*(1.-smoothstep(18.,78.,length(p)));
  }
`;

export const seaSpectrumGLSL=/* glsl */`
  uniform sampler2D uSwells;
  vec2 waveBand(vec2 p, float t, vec2 wind, float k, vec2 offset) {
    vec2 ortho = vec2(-wind.y,wind.x);
    float phase=.5*sqrt(9.81*k)*t;
    // Advance the group at half phase speed. The two quadratures
    // account for the other half. Anisotropy follows the local wind.
    vec2 uv=(vec2(dot(p,wind),dot(p,ortho))*k-vec2(phase,0.))/81.6814;
    vec4 w=texture2D(uSwells,uv+offset)-.5;
    vec2 slope=w.rg*cos(phase)+w.ba*sin(phase);
    return slope.x*wind+slope.y*ortho;
  }
  vec2 reefSlope(vec2 p,float t) {
    vec2 a = .59*waveBand(p,t,vec2(.417,.909),.672,vec2(.0));
    a+=.37*waveBand(p,t,vec2(-.29,.957),1.52,vec2(.317,.61));
    // Short waves ride the longer swells.
    vec2 q=p+.93*a;
    a+=.34*waveBand(q,t,vec2(.683,.73),4.25,vec2(.524,.28));
    a+=.28*waveBand(q,t,vec2(.957,.29),13.62,vec2(.061,.87));
    a+=.16*waveBand(q,t,vec2(.078,.997),48.46,vec2(.22,.52));
    return a;
  }
`;
