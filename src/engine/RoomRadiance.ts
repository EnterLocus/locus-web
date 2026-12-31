import * as THREE from 'three';

// Convert the environment's packed CubeUV mip levels to equal-sized octahedral slabs.
// The hardware can then blend across angle and polish in a single lookup.
// The one-texel skirt reflects the adjoining hemisphere around each fold.
const size = 258;
const vertexShader = /* glsl */`
  void main() { gl_Position = vec4(position.xy, 0., 1.); }
`;
const fragmentShader = /* glsl */`
  uniform sampler2D uMap;
  uniform float uMip;
  #include <cube_uv_reflection_fragment>
  vec2 signPair(vec2 p) { return step(vec2(0.),p)*2.-1.; }
  void main() {
    vec2 f=(gl_FragCoord.xy-1.)*(2./${size-2}.)-1.;
    // The opposite side of an edge has its other coordinate reversed.
    if(abs(f.x)>1.) f=vec2(sign(f.x)*2.-f.x,-f.y);
    if(abs(f.y)>1.) f=vec2(-f.x,sign(f.y)*2.-f.y);
    vec3 d=vec3(f,1.-abs(f.x)-abs(f.y));
    if(d.z<0.) d.xy=(1.-abs(d.yx))*signPair(d.xy);
    gl_FragColor=vec4(bilinearCubeUV(uMap,normalize(d),uMip),1.);
  }
`;

const lookup = /* glsl */`
#ifdef ENVMAP_TYPE_CUBE_UV
  uniform highp sampler3D uRoomSky;
  vec4 surfaceSky(vec3 dir, float roughness) {
    dir/=max(dot(abs(dir),vec3(1.)),1.e-6);
    vec2 folded=(1.-abs(dir.yx))*(step(vec2(0.),dir.xy)*2.-1.);
    vec2 uv=mix(folded,dir.xy,step(0.,dir.z)) * (.5 - 1./${size}.) + .5;
    float mip=clamp(roughnessToMip(roughness),cubeUV_m0,CUBEUV_MAX_MIP);
    float layer=(mip+2.5)/(CUBEUV_MAX_MIP+3.);
    return textureLod(uRoomSky,vec3(uv,layer),0.);
  }
#endif
` + THREE.ShaderChunk.envmap_physical_pars_fragment.replaceAll('textureCubeUV( envMap,', 'surfaceSky(');

export class RoomRadiance {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mat = new THREE.ShaderMaterial({
    vertexShader, fragmentShader,
    uniforms:{uMap:{value:null}, uMip:{value:0}},
    depthTest:false, depthWrite:false, toneMapped:false,
  });
  private readonly plane = new THREE.PlaneGeometry(2,2);
  private readonly atlas: {value: THREE.Texture|null} = {value:null};
  private target?: THREE.WebGL3DRenderTarget;

  constructor() {
    const mesh = new THREE.Mesh(this.plane,this.mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  update(renderer: THREE.WebGLRenderer, pmrem: THREE.WebGLRenderTarget) {
    const maxMip = Math.log2(pmrem.height/4);
    const levels = maxMip+3;
    if (!this.target || this.target.depth!==levels) {
      this.target?.dispose();
      const target = this.target = new THREE.WebGL3DRenderTarget(size,size,levels,{depthBuffer:false});
      const tex = this.atlas.value = target.texture;
      tex.type = THREE.HalfFloatType;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.name='Room illumination';
      this.mat.defines = {
        ENVMAP_TYPE_CUBE_UV:1,
        CUBEUV_MAX_MIP:maxMip.toFixed(1),
        CUBEUV_TEXEL_WIDTH:1/pmrem.width,
        CUBEUV_TEXEL_HEIGHT:1/pmrem.height,
      };
      this.mat.needsUpdate=true;
    }
    const prev = renderer.getRenderTarget(), xr = renderer.xr.enabled;
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    try {
      renderer.xr.enabled=false;
      this.mat.uniforms.uMap.value=pmrem.texture;
      for (let i=0; i<levels; i++) {
        this.mat.uniforms.uMip.value = i-2;
        renderer.setRenderTarget(this.target,i);
        renderer.render(this.scene,this.camera);
      }
    } finally {
      this.mat.uniforms.uMap.value=null;
      renderer.setRenderTarget(prev,face,mip);
      renderer.xr.enabled=xr;
    }
  }

  bind(root: THREE.Object3D) {
    const seen = new Set<THREE.MeshStandardMaterial>();
    root.traverse(obj=>{
      if (!(obj instanceof THREE.Mesh)) return;
      for (const m of Array.isArray(obj.material)?obj.material:[obj.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial) || seen.has(m) || m.envMap) continue;
        seen.add(m);
        const prior=m.onBeforeCompile, key=m.customProgramCacheKey();
        m.customProgramCacheKey=()=>key+'-room-sky';
        m.onBeforeCompile=(shader,renderer)=>{
          prior.call(m,shader,renderer);
          shader.uniforms.uRoomSky=this.atlas;
          shader.fragmentShader=shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',lookup);
        };
      }
    });
  }

  dispose() {
    this.target?.dispose();
    this.mat.dispose();
    this.plane.dispose();
  }
}
