import * as THREE from 'three';

/**
 * Forward map a periodic patch of capillary waves into sunlit sand.
 * The projected area gives the irradiance of each beam. Folded triangles
 * add their energy in the render target. The same light falls on the bed
 * for both eyes, even though they see it through different surface facets.
 */
const vertexShader = /* glsl */ `
  uniform float uTime, uDepth, uScale;
  uniform vec3 uLight;
  varying vec2 vSource;
  const float side = 5.6;

  vec2 facet(vec2 p, vec2 mode, float amplitude, float phase) {
    vec2 k = mode*(6.2831853/side);
    float t = sqrt(9.81*length(k))*uTime*.61;
    return amplitude*k*cos(dot(p,k)-t+phase);
  }

  void main(){
    // Overscan the tile so refractions entering from outside its bounds
    // include the continuation of the same periodic surface.
    vSource = position.xy;
    vec2 p = vSource*side;
    vec2 tilt = facet(p,vec2(1.,4.),.036,0.) + facet(p,vec2(-4.,5.),.021,1.7)
              + facet(p,vec2(5.,6.),.012,2.3) + facet(p,vec2(8.,-2.),.010,4.)
              + facet(p,vec2(-10.,2.),.007,3.6) + facet(p,vec2(-6.,9.),.009,.42)
              + facet(p,vec2(3.,-10.),.007,1.8) + facet(p,vec2(-1.,15.),.006,5.7)
              + facet(p,vec2(11.,11.),.005,3.1) + facet(p,vec2(15.,-10.),.0037,4.6)
              + facet(p,vec2(-16.,-9.),.0037,1.3) + facet(p,vec2(-6.,20.),.0025,1.2);
    vec3 n = normalize(vec3(-tilt*clamp(sqrt(uScale),.68,1.21),1.)).xzy;
    vec3 axis = normalize(vec3(uLight.x,max(uLight.y,.45),uLight.z));
    vec3 ray = refract(-axis,n,1./1.333);
    vec3 flatRay = refract(-axis,vec3(0.,1.,0.),1./1.333);
    vec2 delta = ray.xz/max(.48,-ray.y) - flatRay.xz/(-flatRay.y);
    gl_Position = vec4(2.*(vSource+(uDepth/side)*delta),0.,1.);
  }
`;
const fragmentShader = /* glsl */ `
  uniform float uSize;
  varying vec2 vSource;
  void main(){
    vec2 dx=dFdx(vSource)*uSize, dy=dFdy(vSource)*uSize;
    float gain=abs(dx.x*dy.y-dy.x*dx.y);
    gl_FragColor=vec4(min(.89,gain*.105),0.,0.,1.);
  }
`;

export class RefractedLight {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private readonly sun: THREE.Vector3;
  private last = -1;

  constructor(surface: THREE.ShaderMaterial, small: boolean) {
    const size = small ? 288 : 448;
    this.target = new THREE.WebGLRenderTarget(size,size,{
      format:THREE.RedFormat, depthBuffer:false, generateMipmaps:true,
      wrapS:THREE.RepeatWrapping, wrapT:THREE.RepeatWrapping,
      minFilter:THREE.LinearMipmapLinearFilter,
    });
    this.target.texture.name = 'Refracted sunlight';
    surface.defines.LIGHT_FOCUS = 1;
    const u = surface.uniforms;
    u.uIrradiance = {value:this.target.texture};
    this.sun = u.uSunDir.value;
    const material = new THREE.ShaderMaterial({
      uniforms:{
        uTime:u.uTime, uDepth:{value:Math.min(1.18,u.uBedDepth.value+.2)},
        uLight:u.uSunDir, uScale:u.uSwellScale, uSize:{value:size},
      }, vertexShader, fragmentShader, side:THREE.DoubleSide, forceSinglePass:true,
      transparent:true, blending:THREE.AdditiveBlending,
      depthWrite:false, depthTest:false, toneMapped:false,
    });
    const steps = small ? 118 : 182;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.25,1.25,steps,steps),material);
    this.mesh.frustumCulled = false;
    this.scene.background = new THREE.Color(0);
    this.scene.add(this.mesh);
  }

  invalidate() { this.last = -1; }

  refresh(renderer: THREE.WebGLRenderer) {
    const now = this.mesh.material.uniforms.uTime.value;
    if (this.last===now || (this.last>=0 && this.sun.y<=0)) return;
    const saved = renderer.getRenderTarget(), xr = renderer.xr.enabled;
    try {
      renderer.xr.enabled = false;
      renderer.setRenderTarget(this.target);
      renderer.render(this.scene,this.camera);
      this.last = now;
    } finally {
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(saved);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.target.dispose();
  }
}
