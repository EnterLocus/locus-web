import * as THREE from 'three';

/**
 * The usual shadow target packs depth into colour. Preserve it for water
 * and other receivers, but also keep the depth attachment sampleable.
 * Mobile receivers can then filter the comparison, rather than unpacking
 * sixteen RGBA samples in every illuminated fragment.
 */
export function useDepthComparison(shadow: THREE.DirectionalLightShadow) {
  const { x, y } = shadow.mapSize;
  const depth = new THREE.DepthTexture(x, y, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  shadow.map = new THREE.WebGLRenderTarget(x, y, {
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthTexture: depth,
  });
  shadow.camera.updateProjectionMatrix();
}

// A shifted 3x3 box has weights (1-f,1,1,f)/3 along each axis.
// Interpolate within each pair with comparison filtering, then between
// pairs in GLSL. Keep the transition width and texel phase of PCFSoft.
const shadowFilter = /* glsl */ `
  uniform highp sampler2DShadow uSunDepth;
  float sunShadow(vec2 size,float intensity,float bias,float radius,vec4 coord) {
    if (intensity <= 0.) return 1.;
    vec3 p = coord.xyz/coord.w;
    p.z += bias;
    if (min(p.x,p.y)<0. || max(p.x,p.y)>1. || p.z>1.) return 1.;
    vec2 f = fract(p.xy*size+.5);
    vec2 lo = p.xy + (1./(2.-f)-1.-f)/size;
    vec2 hi = p.xy + (1.+f/(1.+f)-f)/size;
    vec2 w = (1.+f)/3.;
    float a = texture(uSunDepth,vec3(lo,p.z));
    float b = texture(uSunDepth,vec3(hi.x,lo.y,p.z));
    float c = texture(uSunDepth,vec3(lo.x,hi.y,p.z));
    float d = texture(uSunDepth,vec3(hi,p.z));
    return mix(1.,mix(mix(a,b,w.x),mix(c,d,w.x),w.y),intensity);
  }
`;

const lighting = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getShadow( directionalShadowMap[ i ],', 'sunShadow(',
);

export function bindSunDepth(root: THREE.Object3D, sun: THREE.DirectionalLight, fade?:THREE.Vector4) {
  const depth = sun.shadow.map?.depthTexture;
  if (!depth && !fade) return;
  // End the direct-shadow term within the authored caster budget. The
  // lightmap and contact survey continue uninterrupted on distant tiles.
  const chunk = depth ? lighting : THREE.ShaderChunk.lights_fragment_begin;
  const source = fade ? chunk.replace('directionalLightShadow.shadowIntensity,',
    'directionalLightShadow.shadowIntensity * bayShadow,') : chunk;
  const patched = new Set<THREE.MeshStandardMaterial>();
  root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh) || !obj.receiveShadow) return;
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!(mat instanceof THREE.MeshStandardMaterial) || patched.has(mat)) continue;
      patched.add(mat);
      const prior = mat.onBeforeCompile;
      const key = mat.customProgramCacheKey();
      mat.customProgramCacheKey = () => key+(depth ? '-sun-depth' : '')+(fade ? '-taper' : '');
      mat.onBeforeCompile = (shader,renderer) => {
        prior.call(mat,shader,renderer);
        let prefix='';
        if (depth) {
          shader.uniforms.uSunDepth = { value:depth };
          prefix+=shadowFilter;
        }
        if (fade) {
          shader.uniforms.uCasterRange = {value:fade};
          prefix+='uniform vec4 uCasterRange;\n';
        }
        const weight=fade ? `
          vec3 deltaToCenter=cameraPosition-uCasterRange.xyz-vViewPosition*mat3(viewMatrix);
          float bayShadow=1.-smoothstep(.69,1.,length(deltaToCenter)/uCasterRange.w);
        ` : '';
        shader.fragmentShader = prefix+shader.fragmentShader
          .replace('#include <lights_fragment_begin>',weight+source);
      };
    }
  });
}
