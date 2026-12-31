import * as THREE from 'three';
import type { Glide } from '../core/Glide';

// A single transparent triangle in the actual eye pass. The World ray at
// the optical centre of each eye generally does NOT hit NDC (0,0). Use
// both asymmetric projections and the shared head direction. Never roll,
// offset or zoom either camera to draw the comfort mask.
export class GlideVignette {
  private readonly axis = new THREE.Vector3();
  private readonly limits = new THREE.Vector2();
  private readonly uniforms = {
    uForward: { value: this.axis }, uLimit: { value:this.limits },
    uOpacity: { value: 0 }, uXR: { value: false },
  };
  readonly mesh: THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;

  constructor() {
    const material = new THREE.ShaderMaterial({
      uniforms:this.uniforms, transparent:true, depthTest:false, depthWrite:false,
      toneMapped:false, fog:false,
      vertexShader:`
        uniform vec3 uForward;
        varying vec2 vScreen;
        varying vec3 vRay, vHead;
        void main() {
          vScreen=position.xy;
          vec2 focal=vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
          vRay=vec3((vScreen+projectionMatrix[2].xy)/focal,-1.);
          vHead=mat3(viewMatrix)*uForward;
          gl_Position=vec4(position.xy,0.,1.);
        }`,
      fragmentShader:`
        uniform bool uXR;
        uniform vec2 uLimit;
        uniform float uOpacity;
        varying vec2 vScreen;
        varying vec3 vRay, vHead;
        void main() {
          float m=uXR ? 1.-smoothstep(uLimit.x,uLimit.y,dot(normalize(vRay),vHead))
                      : smoothstep(uLimit.x,uLimit.y,length(vScreen));
          gl_FragColor=vec4(.012,.017,.024,uOpacity*m);
        }`,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
    const mesh = this.mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = false;
    mesh.name = 'Glide peripheral shade';
    mesh.renderOrder = 20;
    mesh.visible = false;
    mesh.layers.enableAll();
    mesh.raycast = () => {};
  }

  update(glide: Glide, xr: boolean, local:THREE.Vector3, rig:THREE.Quaternion) {
    this.mesh.visible = glide.shade > 0;
    if (!this.mesh.visible) return;
    this.uniforms.uOpacity.value = (xr ? .92 : .67) * glide.shade;
    this.uniforms.uXR.value = xr;
    const aperture = glide.aperture;
    if (xr) {
      this.axis.copy(local).applyQuaternion(rig);
      const angle = Math.PI/180;
      this.limits.set(Math.cos(Math.atan(Math.tan(55*angle)*aperture)),
                      Math.cos(Math.atan(Math.tan(35*angle)*aperture)));
    } else this.limits.set(.48*aperture,1.15*aperture);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
  }
}
