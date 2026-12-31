import { renderCorona } from './Corona';
import { skyNoiseGLSL } from './Aurora';
import * as THREE from 'three';
import { loadSkyPlate } from '../core/assets';
import type { SkyMaps } from '../types/catalog';

// Original deterministic texture sources. No remote tiles, artwork, ephemerides
// or wall-clock seeds. Shared across Views so a switch does not reallocate them.
function sequence(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function texture(data: Uint8Array, w: number, h: number, format: THREE.PixelFormat): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, format);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function noiseMap(): THREE.DataTexture {
  const random = sequence(22731);
  const bytes = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < bytes.length; i++) bytes[i] = random() * 256;
  const t = texture(bytes, 256, 256, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// Each star is integrated into a mipmapped plate once. Angular density is
// uniform in solid angle, and minification conserves energy on both XR eyes.
function stars(): THREE.DataTexture {
  const random = sequence(9351);
  const w = 3072, h = 1536;
  const rgb = new Uint8Array(w * h * 4);
  for (let i = 0; i < 46500; i++) {
    const u = random() * w;
    const latitude = Math.asin(random() * 2 - 1);
    const v = h * (.5 + latitude / Math.PI);
    const sx = Math.max(.24, Math.cos(latitude));
    const rank = random();
    const power = .018 + .04 * rank ** 3 + .37 * rank ** 24 + .57 * rank ** 190;
    const size = .36 + .127 * rank ** 14 + .16 * rank ** 170;
    const color = random();
    const r = .63 + .37 * color, g = .76 + .21 * Math.sin(3.14 * color), b = 1 - .47 * color ** 2;
    const span = power > .66 ? 6 : 2;
    for (let y = Math.max(0, Math.floor(v) - span); y <= Math.min(h - 1, v + span); y++) {
      for (let x = Math.floor(u - span / sx); x <= u + span / sx; x++) {
        const d2 = ((x + .5 - u) * sx) ** 2 + (y + .5 - v) ** 2;
        const peak = Math.exp(-d2 / (2 * size * size));
        const halo = power > .66 ? .037 * Math.exp(-d2 * .15) : 0;
        const value = 255 * power * (peak + halo);
        const index = (y * w + ((x + w) % w)) * 4;
        rgb[index] = Math.min(255, rgb[index] + value * r);
        rgb[index + 1] = Math.min(255, rgb[index + 1] + value * g);
        rgb[index + 2] = Math.min(255, rgb[index + 2] + value * b);
        rgb[index + 3] = Math.max(rgb[index + 3], Math.min(255, value * 1.8));
      }
    }
  }
  const t = texture(rgb, w, h, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

// A painterly lunar near side. Warped basalt basins, crater rims and
// radial ejecta are generated at the source, rather than on each sky pixel.
function lunarSurface(): THREE.DataTexture {
  const n = 384;
  const pixels = new Uint8ClampedArray(n * n);
  const random = sequence(88173);
  const grid = new Float32Array(256 * 256);
  for (let i = 0; i < grid.length; i++) grid[i] = random() - .5;
  const sample = (x: number, y: number) => grid[(y & 255) * 256 + (x & 255)];
  function noise(u: number, v: number) {
    const x = Math.floor(u), y = Math.floor(v);
    const a = u - x, b = v - y;
    return (sample(x,y) * (1-a) + sample(x+1,y) * a) * (1-b)
      + (sample(x,y+1) * (1-a) + sample(x+1,y+1) * a) * b;
  }
  const basins = [
    [-.28,.39,.335,.27], [-.53,.17,.21,.21], [-.73,.16,.15,.36],
    [-.53,-.09,.22,.26], [-.27,-.19,.17,.17], [-.51,-.34,.14,.11],
    [.22,.33,.18,.185], [.39,.117,.2,.146], [.63,-.07,.115,.16],
    [.74,.27,.095,.107], [.35,-.22,.093,.10], [.084,.075,.133,.09],
  ];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = i / n * 2 - 1, y = j / n * 2 - 1;
    const rock = noise(x*32,y*32)*.58 + noise(y*74,x*74)*.4 + random()*.31;
    const u = x + noise(8*x,8*y)*.12 + rock*.042;
    const v = y + noise(7*y,7*x)*.145 + noise(x*32,y*32)*.06;
    let d = 10;
    for (let k = 0; k < basins.length; k++) {
      const basin = basins[k];
      d = Math.min(d, ((u-basin[0])/basin[2])**2 + ((v-basin[1])/basin[3])**2);
    }
    const basalt = THREE.MathUtils.smoothstep(1 - d + rock*.41, -.26, .48);
    pixels[j*n+i] = 164 - 93*basalt + 54*rock + 31*noise(x*13,y*13);
  }
  for (let i = 0; i < 2050; i++) {
    const cx = n * random(), cy = n * random(), r = .47 + 5.8 * random()**8;
    for (let y = Math.max(0, Math.floor(cy-r*1.4)); y < Math.min(n,cy+r*1.4); y++) {
      for (let x = Math.max(0, Math.floor(cx-r*1.4)); x < Math.min(n,cx+r*1.4); x++) {
        const d = Math.hypot(x-cx,y-cy) / r;
        pixels[y*n+x] += 33*Math.exp(-48*(d-.85)**2) - 21*Math.exp(-4*d*d);
      }
    }
  }
  for (const [x,y,power] of [[-.17,-.675,60],[-.35,.14,55],[-.64,.38,47],[.635,-.34,49]]) {
    for (let i = 0; i < n*n; i++) {
      const u = (i%n)/n*2-1-x, v = Math.floor(i/n)/n*2-1-y;
      const d = Math.hypot(u,v);
      const ray = Math.atan2(v,u) * 21;
      pixels[i] += power * (Math.exp(-1400*d*d) + Math.exp(-6*d)*(.36+.67*Math.sin(ray+.9*Math.sin(ray*3))**6));
    }
  }
  return texture(new Uint8Array(pixels.buffer), n, n, THREE.RedFormat);
}

type Art = {stars: THREE.Texture; moon: THREE.Texture; galaxy: THREE.Texture; survey: boolean};

export class SkyArt {
  readonly noise = noiseMap();
  readonly retained = new Set<THREE.Texture>([this.noise]);
  private ready?: Promise<Art>;
  private maps?: SkyMaps;
  private loaded?: Art;
  private sent = 0;

  // Schedule one large texture per real frame before changing uniforms.
  // Both eyes and the water reflection start using the same set at once.
  warm(renderer: THREE.WebGLRenderer): Art | undefined {
    const maps = this.loaded;
    if (!maps) {
      void this.request();
      return;
    }
    if (this.sent < 3) {
      renderer.initTexture(this.sent === 0 ? maps.stars : this.sent === 1 ? maps.moon : maps.galaxy);
      this.sent++;
      return;
    }
    return maps;
  }
  private disposed = false;
  private heightUrl?: string;
  elevation?: THREE.Texture;
  private corona?: THREE.WebGLRenderTarget;
  private clouds?: THREE.WebGLRenderTarget;
  private canvas?: HTMLCanvasElement;
  private resetClouds = () => {
    if (this.clouds) {
      this.retained.delete(this.clouds.texture);
      this.clouds.dispose();
      this.clouds=undefined;
    }
  };

  /** Five octaves of stationary noise are invariant across both eyes,
   * the water probe and all weather states. Only wind and warping move.
   * Cache the field in one channel. Blend its last eight cells back into
   * the first so an uninterrupted journey never encounters a hard seam. */
  cloudMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    if (this.clouds) return this.clouds.texture;
    if (!this.canvas) {
      this.canvas=renderer.domElement;
      this.canvas.addEventListener('webglcontextrestored',this.resetClouds);
    }
    const target = new THREE.WebGLRenderTarget(2048,2048,{
      depthBuffer:false, format:THREE.RedFormat, generateMipmaps:true,
      wrapS:THREE.RepeatWrapping, wrapT:THREE.RepeatWrapping, minFilter:THREE.LinearMipmapLinearFilter,
    });
    target.texture.name='Weather density';
    const material = new THREE.ShaderMaterial({
      uniforms:{uNoise:{value:this.noise}},
      vertexShader:`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy,0.,1.);
        }`,
      fragmentShader:`
        varying vec2 vUv;
        uniform sampler2D uNoise;
        ${skyNoiseGLSL}
        float line(vec2 p,float k) {
          float a=skyFbm(p);
          if(k>0.)a=mix(a,skyFbm(p-vec2(256.,0.)),k);
          return a;
        }
        void main() {
          vec2 p=vUv*256.-48.;
          vec2 k=smoothstep(vec2(200.),vec2(208.),p);
          float a=line(p,k.x);
          if(k.y>0.)a=mix(a,line(p-vec2(0.,256.0),k.x),k.y);
          gl_FragColor=vec4(a);
        }`,
      depthTest:false, depthWrite:false, toneMapped:false,
    });
    const quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
    quad.frustumCulled=false;
    const saved=renderer.getRenderTarget(), xr=renderer.xr.enabled;
    const face=renderer.getActiveCubeFace(), mip=renderer.getActiveMipmapLevel();
    try {
      renderer.xr.enabled=false;
      renderer.setRenderTarget(target);
      renderer.render(quad,new THREE.Camera());
      this.clouds=target;
      this.retained.add(target.texture);
      return target.texture;
    } finally {
      if(!this.clouds)target.dispose();
      renderer.setRenderTarget(saved,face,mip);
      renderer.xr.enabled=xr;
      quad.geometry.dispose();
      material.dispose();
    }
  }

  solarMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    if (!this.corona) {
      this.corona = renderCorona(renderer, this.noise);
      this.retained.add(this.corona.texture);
    }
    return this.corona.texture;
  }

  // Only crescent and gibbous phases need terrain. Full moon, eclipses,
  // daylight and Views with no lunar layer don't pay for this map.
  requestElevation(): void {
    if (!this.heightUrl || this.disposed) return;
    const url = this.heightUrl;
    this.heightUrl = undefined;
    void loadSkyPlate(url, 'monochrome').then(map => {
      if (this.disposed) { map.dispose(); return; }
      map.format = THREE.RedFormat;
      this.retained.add(map);
      this.elevation = map;
    }).catch(() => { /* Keep analytical illumination when offline. */ });
  }

  // The GPU retains a single copy across room and view changes. A route
  // without a replaceable sky has no need for an astronomical background.
  prepare(required: boolean, maps?: SkyMaps): void {
    this.maps = maps;
    if (required) void this.request();
  }

  get available() { return this.loaded; }

  private request(): Promise<Art> {
    return this.ready ??= this.load(this.maps).then(art => this.loaded = art);
  }

  private async load(maps?: SkyMaps): Promise<Art> {
    if (maps) {
      const result = await Promise.all([maps.starsUrl, maps.moonUrl, maps.galaxyUrl].map(
        url => loadSkyPlate(url, url === maps.starsUrl ? 'monochrome' : 'survey').catch(() => null)));
      const [points, moon, galaxy] = result;
      if (points && moon && galaxy && !this.disposed) {
        // Native R8 with mipmaps conserves stellar flux without reserving
        // three additional channels on integrated GPUs.
        this.heightUrl = maps.elevationUrl;
        points.format = THREE.RedFormat;
        for (const t of [points,moon,galaxy]) {
          t.wrapS = THREE.RepeatWrapping;
          this.retained.add(t);
        }
        return {stars:points, moon, galaxy, survey:true};
      }
      for (const t of result) t?.dispose();
    }
    if (this.disposed) return {stars:this.noise, galaxy:this.noise, moon:this.noise, survey:false};
    // Older catalogs, local slices or a missing plate keep a usable sky.
    const fallback = {stars:stars(), galaxy:this.noise, moon:lunarSurface(), survey:false};
    this.retained.add(fallback.stars);
    this.retained.add(fallback.moon);
    return fallback;
  }

  dispose() {
    this.disposed = true;
    this.canvas?.removeEventListener('webglcontextrestored',this.resetClouds);
    this.resetClouds();
    if (this.corona) {
      this.retained.delete(this.corona.texture);
      this.corona.dispose();
    }
    for (const texture of this.retained) texture.dispose();
    this.retained.clear();
  }
}
