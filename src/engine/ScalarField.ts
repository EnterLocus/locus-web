import * as THREE from 'three';

// The same stationary lattice is interpolated in metres for both eyes.
// A hardware-filtered lookup replaces four hashes per octave. Half-float
// values retain the small differences used for finite-difference slopes.
let lattice: Uint16Array | undefined;
const size = 512;
export function scalarField(): THREE.DataTexture {
  if (!lattice) {
    lattice = new Uint16Array(size*size);
    let seed = 268021;
    for (let i=0; i<lattice.length; i++) {
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      lattice[i] = THREE.DataUtils.toHalfFloat(seed/4294967296);
    }
  }
  const texture = new THREE.DataTexture(lattice,size,size,THREE.RedFormat,THREE.HalfFloatType);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export const fieldGLSL = /* glsl */ `
  uniform highp sampler2D uLattice;
  float fieldNoise(vec2 p) {
    vec2 f = fract(p);
    vec2 sampleAt = floor(p) + f*f*(3.-2.*f);
    return textureLod(uLattice, (sampleAt+.5)/${size}.0, 0.).r;
  }
`;

// Three independent components displace a ray sample in a single fetch.
// The fourth modulates the internal streaks of the luminous sheet. Give
// the rising axis extra texels so neighbouring eddies never travel in sync.
let eddies: Uint8Array<ArrayBuffer> | undefined;
export function flameField(): THREE.Data3DTexture {
  if (!eddies) {
    eddies = new Uint8Array(32*64*32*4);
    let seed = 1389329;
    for (let i=0;i<eddies.length;i++) {
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      eddies[i] = seed >>> 24;
    }
  }
  const texture = new THREE.Data3DTexture(eddies,32,64,32);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
