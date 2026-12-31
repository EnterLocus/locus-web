import * as THREE from 'three';
import type { WaterInstance } from './WaterAndFire';

/**
 * One low-resolution hemispherical radiance map shared by the wet sand
 * and all wave facets in both eyes. Draw it with the actual sky material.
 * Its angular scale is finer than the optical blur of a ripple. The probe
 * is invariant under head motion, including changes in IPD.
 */
export class SkyReflection {
  private readonly map: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private readonly rotation = new THREE.Vector2();
  private sampled = -Infinity;

  constructor(sky: THREE.ShaderMaterial, water: WaterInstance[], yaw: number, small: boolean) {
    const width = small ? 384 : 640;
    this.map = new THREE.WebGLRenderTarget(width, width/4, {
      depthBuffer:false, generateMipmaps:true, minFilter:THREE.LinearMipmapLinearFilter,
      wrapS:THREE.RepeatWrapping,
    });
    this.map.texture.name = 'Sky radiance for waves';
    const mat = new THREE.ShaderMaterial({
      uniforms:sky.uniforms, defines:{...sky.defines, SKY_PROBE:1},
      vertexShader:`
        varying vec3 vLocalDir;
        void main(){
          vLocalDir = vec3(uv,1.);
          gl_Position = vec4(position.xy,0.,1.);
        }`,
      fragmentShader:sky.fragmentShader, depthTest:false, depthWrite:false, toneMapped:false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2,2),mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.rotation.set(Math.cos(yaw), Math.sin(yaw));
    for (const {material} of water) {
      material.defines.HAVE_DOME = 1;
      material.uniforms.uReflectedDome = {value:this.map.texture};
      material.uniforms.uDomeYaw = {value:this.rotation};
      material.uniforms.uShowDome=sky.uniforms.uFireworks;
    }
  }

  bind(material:THREE.ShaderMaterial) {
    if(!material.defines.HAVE_DOME) material.needsUpdate=true;
    material.defines.HAVE_DOME=1;
    material.uniforms.uReflectedDome={value:this.map.texture};
    material.uniforms.uDomeYaw={value:this.rotation};
    material.uniforms.uShowDome=this.mesh.material.uniforms.uFireworks;
    material.uniforms.uMoonLight=this.mesh.material.uniforms.uLunarRadiance;
    material.uniforms.uMoonRay=this.mesh.material.uniforms.uWorldMoon;
  }

  invalidate() { this.sampled = -Infinity; }

  refresh(renderer: THREE.WebGLRenderer, elapsed: number, interval=.094) {
    if (Math.abs(elapsed-this.sampled)<interval) return;
    const saved = renderer.getRenderTarget(), xr = renderer.xr.enabled;
    try {
      renderer.xr.enabled = false;
      renderer.setRenderTarget(this.map);
      renderer.render(this.scene,this.camera);
      this.sampled = elapsed;
    } finally {
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(saved);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.map.dispose();
  }
}
