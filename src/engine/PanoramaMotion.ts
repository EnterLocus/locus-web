import * as THREE from 'three';
import { cdnUrl, loadTexture } from '../core/assets';
import type { VideoPatches } from '../types/catalog';

// Package rectangles are measured from the top-left. The feather mask is in
// panorama space, not atlas space. One video may carry several disjoint patches.
export const panoramaMotionGLSL = /* glsl */ `
#ifdef PATCH_COUNT
  uniform sampler2D uPatchMask, uVideo0, uVideo1;
  uniform vec4 uClip[PATCH_COUNT], uMapping[PATCH_COUNT], uRect[PATCH_COUNT];
  uniform float uSource[PATCH_COUNT];
  uniform vec2 uPlaying;
  vec3 patches(vec3 still, vec2 pano) {
    vec2 p = vec2(pano.x,1.-pano.y);
    float mask = texture2D(uPatchMask,p).r;
    if(mask <= .001) return still;
    for(int i=0;i<PATCH_COUNT;i++){
      vec4 clip = uClip[i];
      if(p.x<clip.x || p.x>=clip.y || p.y<clip.z || p.y>=clip.w) continue;
      vec4 m = uMapping[i];
      vec2 local = clamp((p-m.xz)/(m.yw-m.xz),0.,1.);
      vec2 uv = uRect[i].xy+uRect[i].zw*local;
      bool second = uSource[i]>.5;
      float weight = second ? uPlaying.y : uPlaying.x;
      vec3 moving = second ? texture2D(uVideo1,uv).rgb : texture2D(uVideo0,uv).rgb;
      return mix(still,moving,mask*weight);
    }
    return still;
  }
#endif
`;

export class PanoramaMotion {
  private readonly videos: Array<{video: HTMLVideoElement; texture: THREE.VideoTexture}> = [];
  private readonly weight = new THREE.Vector2();
  private active = false;
  private dead = false;

  static async bind(spec: VideoPatches, mat: THREE.ShaderMaterial) {
    const mask = await loadTexture(spec.maskUrl, {srgb:false,flipY:false,mipmaps:false});
    return new PanoramaMotion(spec,mat,mask);
  }

  private constructor(spec: VideoPatches, mat: THREE.ShaderMaterial, mask: THREE.Texture) {
    const u = mat.uniforms;
    mat.defines.PATCH_COUNT = spec.regions.length;
    u.uPatchMask = { value:mask };
    u.uPlaying = { value:this.weight };
    u.uSource = { value:spec.regions.map(r=>r.source) };
    u.uClip = { value:spec.regions.map(r=>new THREE.Vector4(...r.bounds)) };
    u.uMapping = { value:spec.regions.map(r=>new THREE.Vector4(...r.mappingBounds)) };
    u.uRect = { value:spec.regions.map(r=>new THREE.Vector4(...r.sourceRect)) };
    u.uVideo0 = { value:mask };
    u.uVideo1 = { value:mask };
    for(const path of spec.urls) {
      const video = document.createElement('video');
      video.muted = video.defaultMuted = true;
      video.loop = video.playsInline = true;
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      const texture = new THREE.VideoTexture(video);
      texture.flipY = false;
      const uniform = u['uVideo'+this.videos.length];
      const index = this.videos.length;
      const unavailable = () => {
        this.weight.setComponent(index,0);
        uniform.value = mask;
      };
      video.onloadeddata = () => {
        if (this.dead) return;
        texture.needsUpdate = true;
        uniform.value = texture;
      };
      video.onerror = unavailable;
      this.videos.push({video,texture});
      video.src = cdnUrl(path);
    }
    document.addEventListener('visibilitychange',this.reconcile);
    document.addEventListener('pointerdown',this.reconcile);
    document.addEventListener('keydown',this.reconcile);
  }

  private readonly reconcile = () => {
    for(const {video} of this.videos) {
      if (!this.active || document.hidden) {
        video.pause();
      } else if(video.paused && !video.error) {
        // Leave the still intact if playback is denied. A later user gesture
        // gives mobile browsers a chance to resume without a blocking prompt.
        void video.play().catch(()=>{});
      }
    }
  };

  update(motion: boolean,dt: number) {
    if (this.active !== motion) {
      this.active = motion;
      this.reconcile();
    }
    if (!this.active) return;
    for(let i=0;i<this.videos.length;i++){
      const v = this.videos[i].video;
      const w = this.weight.getComponent(i);
      if(w < 1 && !v.error && !v.paused && v.readyState >= 2 && v.currentTime > 0)
        this.weight.setComponent(i,Math.min(1,w+dt*3.5));
    }
  }

  dispose() {
    this.dead = true;
    document.removeEventListener('visibilitychange',this.reconcile);
    document.removeEventListener('pointerdown',this.reconcile);
    document.removeEventListener('keydown',this.reconcile);
    for(const {video,texture} of this.videos) {
      video.pause();
      video.onloadeddata = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      texture.dispose();
    }
  }
}
