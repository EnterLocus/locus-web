import * as THREE from 'three';

export const skyNoiseGLSL = /* glsl */ `
  float skyNoise(vec2 p) { return texture2D(uNoise, (p+.5)/256.).x; }
  float skyFbm(vec2 p) {
    mat2 r = mat2(1.71,1.1,-1.1,1.71);
    float v = .49*skyNoise(p);
    p = r*p+8.; v += .265*skyNoise(p);
    p = r*p+16.; v += .14*skyNoise(p);
    p = r*p-12.; v += .075*skyNoise(p);
    return v+.03*skyNoise(r*p);
  }
`;

// Sinuous motion of the lower edge plus the broad folds along it.
// Store offsets from the authored angles for precision in half floats.
export const curveGLSL = /* glsl */ `
  vec4 polarArc(vec2 az, float k, float t, float bearing, float el) {
    float weight = smoothstep(-.76,.53,-az.y);
    vec2 q = az*vec2(3.1,2.4)+vec2(t*.24+k*12.,7.*k);
    float bend = skyFbm(q)-.49;
    float curl = skyNoise(q*2.6 + bend*2. + t*.1)-.5;
    float offset = .29*bend+.064*curl+.12*sin(az.x*3.+t*.32+2.*k);
    float h = (el-bearing-offset)/(.29+.068*k);
    float shear = .23*bend+.078*curl;
    vec2 along = az*vec2(1.,.8)+shear+.035*h;
    float flux = skyFbm(along*12.+vec2(6.*k+t, t*.15));
    return vec4(offset,shear,flux,weight);
  }
`;

/** Amortise low-frequency emission across eyes and the water's sky probe.
 * Keep the fine rays, vertical gradient and luminous fringe at eye resolution.
 * The map spans the full circle and is independent of the camera. */
export class Aurora {
  private readonly target = new THREE.WebGLRenderTarget(2048, 3*24, {
    type:THREE.HalfFloatType, wrapS:THREE.RepeatWrapping,
    depthBuffer:false, generateMipmaps:false,
  });
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private time = -Infinity;

  constructor(sky: THREE.ShaderMaterial) {
    const {uNoise, uTime, uArcHeight} = sky.uniforms;
    this.target.texture.name = 'Aurora arc profiles';
    sky.uniforms.uFlux = {value:this.target.texture};
    sky.defines.POLAR_FIELD = 1;
    const material = new THREE.ShaderMaterial({
      uniforms:{uNoise, uTime, uArcHeight},
      depthTest:false, depthWrite:false, toneMapped:false,
      vertexShader:'void main(){ gl_Position = vec4(position.xy,0.,1.); }',
      fragmentShader:`
        const float PI = 3.14159265359;
        uniform float uTime;
        uniform sampler2D uNoise;
        uniform vec3 uArcHeight;
        ${skyNoiseGLSL}
        ${curveGLSL}
        void main(){
          float k=floor(gl_FragCoord.y/24.);
          float el=(mod(gl_FragCoord.y,24.)-.5)*(.5*PI/23.);
          float lon=(gl_FragCoord.x/2048.-.5)*(2.*PI);
          vec2 ring=vec2(sin(lon),-cos(lon));
          float height=uArcHeight[int(k)];
          if(height>PI*.5) { ring=-ring; height=PI-height; }
          gl_FragColor = polarArc(ring,k,uTime*.14,height,el);
        }
      `,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  refresh(renderer: THREE.WebGLRenderer, time:number) {
    if (this.time === time) return;
    const target = renderer.getRenderTarget(), xr = renderer.xr.enabled;
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    try {
      renderer.xr.enabled = false;
      renderer.setRenderTarget(this.target);
      renderer.render(this.scene, this.camera);
      this.time = time;
    } finally {
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(target, face, mip);
    }
  }

  dispose() {
    this.target.dispose();
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
  }
}
