import * as THREE from 'three';
import { gunzipSync } from 'fflate';
import { cdnUrl } from '../core/assets';
import { azElToDirection, kelvinToLinearRGB } from '../core/coordinates';
import type { BlackHoleSpec, OrbitTables, Vec2 } from '../types/catalog';

const tau = Math.PI * 2;
const rad = Math.PI / 180;
const fract = (v: number) => v - Math.floor(v);

export function orbitGeometry(spec: BlackHoleSpec) {
  const centre = new THREE.Vector3(...azElToDirection(spec.yawDegrees, spec.elevationDegrees));
  const right = centre.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
  const up = right.clone().cross(centre);
  const axis = spec.drift.axis === 'view' ? centre : spec.drift.axis === 'up' ? up : right;
  const r = spec.observerRadius;
  const critical = Math.asin(3 * Math.sqrt(3 * (1 - 2 / r)) / r);
  return { centre, up, right, axis, critical, logSpan: Math.log((Math.PI - critical) / 1e-7) };
}

// Evaluate once for both eyes. Only the small age within a generation goes
// to the GPU, so long visits don't quantise the motion or change the noise.
export function orbitClock(spec: BlackHoleSpec) {
  const { disc, flares } = spec;
  const streams = [new THREE.Vector4(), new THREE.Vector4()];
  const sparks = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const rotation = new THREE.Vector2();
  const update = (seconds: number, skySeconds = seconds) => {
    const drift = -skySeconds * rad * spec.drift.degreesPerSecond;
    rotation.set(Math.cos(drift), Math.sin(drift));
    const period = disc.regenerationSeconds;
    for (let i = 0; i < streams.length; i++) {
      const p = seconds / period + .5 * i;
      const n = 2 * Math.floor(p) + i + 1;
      streams[i].set(fract(.6180339887 * n), fract(.7548776662 * n),
        -fract(p) * period * disc.spin / disc.iscoPeriodSeconds, 1 - Math.abs(2 * fract(p) - 1));
    }
    const weight = Math.hypot(streams[0].w, streams[1].w);
    streams[0].w /= weight;
    streams[1].w /= weight;
    if (!flares) return;
    let j = Math.floor(seconds / flares.intervalSeconds);
    for (const spark of sparks) {
      let age = seconds - (j + .3 * fract(.569840291 * (j + 1))) * flares.intervalSeconds;
      if (age < 0) {
        j--;
        age = seconds - (j + .3 * fract(.569840291 * (j + 1))) * flares.intervalSeconds;
      }
      if (j < 0 || age >= flares.lifeSeconds) {
        spark.z = 0;
      } else {
        const [lo, hi] = flares.radiusRange;
        const ratio = lo + (hi - lo) * fract(.7548776662 * (j + 1));
        const phase = .4142135624 * (j + 1) + disc.spin * seconds / (disc.iscoPeriodSeconds * ratio ** 1.5);
        spark.set(disc.inner * ratio, fract(phase), flares.brightness * Math.sin(Math.PI * age / flares.lifeSeconds) ** 2);
      }
      j--;
    }
  };
  update(0);
  return { streams, sparks, rotation, update };
}

const area = ([w, h]: Vec2) => w * h;
async function fetchTables(spec: OrbitTables) {
  const response = await fetch(cdnUrl(spec.url));
  if (!response.ok) throw new Error('Could not load orbital data');
  const length = 4 * spec.lensWidth + 8 * area(spec.polar) + area(spec.noise) + 3 * area(spec.halo);
  const bytes = new Uint8Array(length);
  if (response.body && typeof DecompressionStream !== 'undefined') {
    const reader = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
    let count = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes.set(value, count);
      count += value.length;
    }
    if (count !== length) throw new Error('Incomplete orbital data');
    return bytes;
  }
  const decoded = gunzipSync(new Uint8Array(await response.arrayBuffer()), { out: bytes });
  if (decoded.length !== length) throw new Error('Incomplete orbital data');
  return decoded;
}

export function filterStarfield(texture: THREE.Texture) {
  texture.wrapS = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.needsUpdate = true;
}

// A linear, unit-luminance Planckian ramp. Build it once instead of
// evaluating several powers and logarithms at each disc crossing.
function temperatureRamp() {
  const texels = new Uint16Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const rgb = kelvinToLinearRGB((i + .5) * 15000 / 256);
    const y = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    for (let c = 0; c < 3; c++) texels[4 * i + c] = THREE.DataUtils.toHalfFloat(rgb[c] / y);
  }
  return texels;
}

export async function loadOrbit(spec: BlackHoleSpec, small: boolean, textures: THREE.Texture[]) {
  const maps = small ? spec.compact : spec.tables;
  const data = await fetchTables(maps);
  const table = (values: Uint8Array | Uint16Array | Float32Array, [w,h]: Vec2,
                 format: THREE.PixelFormat, type: THREE.TextureDataType, tiled = false) => {
    const t = new THREE.DataTexture(values, w, h, format, type);
    if (format === THREE.RGBFormat) t.internalFormat = 'RGB8';
    // R32F linear filtering is optional. Manually interpolate only the two
    // neighbouring deflections. R16F/RGBA16F filtering is core WebGL 2.
    if (type !== THREE.FloatType) {
      t.magFilter = THREE.LinearFilter;
      t.minFilter = tiled ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      t.generateMipmaps = tiled;
    }
    if (h !== 1) t.wrapS = THREE.RepeatWrapping;
    if (tiled) t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    textures.push(t);
    return { value: t };
  };
  const lens = new Float32Array(data.buffer, 0, maps.lensWidth);
  const hits = new Uint16Array(data.buffer, lens.byteLength, 4 * area(maps.polar));
  const noise = new Uint8Array(data.buffer, lens.byteLength + hits.byteLength, area(maps.noise));
  const light = data.subarray(noise.byteOffset + noise.byteLength);
  const { centre, right, up, axis, critical, logSpan } = orbitGeometry(spec);
  const { disc, flares } = spec;
  const p = disc.profileExponent;
  const invPeakRadius = (2 * p / (2 * p + 1)) ** 2;
  const peak = invPeakRadius ** p * (1 - Math.sqrt(invPeakRadius));
  const clock = orbitClock(spec);
  let flowTime = 0, skyTime = 0;
  const beaming = { value: spec.doppler };
  return {
    advance(delta: number, speed: number) {
      flowTime += delta * speed;
      skyTime += delta;
      clock.update(flowTime, skyTime);
    },
    beaming,
    uniforms: {
      uLens: table(lens, [maps.lensWidth,1], THREE.RedFormat, THREE.FloatType),
      uHits: table(hits, maps.polar, THREE.RGBAFormat, THREE.HalfFloatType),
      uTurbulence: table(noise, maps.noise, THREE.RedFormat, THREE.UnsignedByteType, true),
      uHalo: table(light, maps.halo, THREE.RGBFormat, THREE.UnsignedByteType),
      uSpectrum: table(temperatureRamp(), [256,1], THREE.RGBAFormat, THREE.HalfFloatType),
      uHole: { value: centre }, uRight: { value: right }, uUp: { value: up }, uAxis: { value: axis },
      uCone: { value: new THREE.Vector4(critical, 1 / logSpan, spec.discMapMaxAngleDegrees * rad, maps.lensWidth - 1) },
      uDisc: { value: new THREE.Vector4(disc.inner, disc.outer, p, 1 / peak) },
      uEmission: { value: new THREE.Vector4(disc.contrast, disc.exposure, disc.peakTemperatureKelvin / 15000, spec.glow ?? 0) },
      uDetail: { value: 1 / disc.textureLogSpan },
      uDoppler: beaming,
      uStreams: { value: clock.streams },
      uSparks: { value: clock.sparks },
      uFlare: { value: new THREE.Vector2(1 / (flares?.width ?? 1), tau / (flares?.arcLength ?? 1)) },
      uDrift: { value: clock.rotation },
    },
  };
}
