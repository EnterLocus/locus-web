import * as THREE from 'three';
import { basalShade, type GrassFootprint } from './Grass';

// The panorama already includes the low sun veil. Carry it through the last
// metres of geometry, keeping the lee of a ripple in cool skylight. Work on
// outgoing radiance (not albedo), before the wet film, fog and tone mapping.
const light = /* glsl */ `
  {
    vec3 L = terrainSun;
    L.xz = vec2(dot(L.xz,terrainYaw), dot(L.xz,vec2(-terrainYaw.y,terrainYaw.x)));
    mat3 toWorld = transpose(mat3(viewMatrix));
    vec3 V = normalize(toWorld * vViewPosition);
    vec3 N = toWorld * normal;
    float r = length(vViewPosition);
    float up = smoothstep(.0,.94,N.y);
    // On light sand a small change of slope makes a large difference to
    // sky fill. Redistribute that light without scaling the specular peak.
    vec3 broad = toWorld * nonPerturbedNormal;
    float slope = dot(mix(broad,N,.16),L)-L.y;
    float daytime = smoothstep(.10,.48,L.y) * (1.-terrainStorm) * (1.-terrainNight);
    #ifdef FIRN
    // Wind-polished ridges take warm direct light, while depressions see
    // mainly the sky. Keep their contrast when the sun is behind cloud.
    float crest = smoothstep(-.17,.09,slope);
    float diffuseSky = (1.-terrainNight)*(1.-.64*terrainStorm);
    vec3 powder = mix(vec3(.70,.81,.98),vec3(1.04,1.04,1.0),crest);
    outgoingLight *= mix(vec3(1.),powder,diffuseSky);
    #ifdef USE_AOMAP
      // Tree wells intercept the sun as well as indirect illumination.
      outgoingLight *= mix(vec3(.61,.75,.88),vec3(1.),ambientOcclusion);
    #endif
    #else
    float shade = smoothstep(-.14,.043,slope);
    float pale = smoothstep(.14,.52,dot(diffuseColor.rgb,vec3(.21,.72,.07)));
    vec3 ochre = mix(vec3(.97,.99,1.),vec3(1.26,1.115,.92),pale);
    vec3 skyFill = mix(vec3(.72,.78,.91),vec3(.43,.51,.61),pale);
    // Sunlit short vegetation scatters yellow-green light between blades.
    float leaf = smoothstep(.0,.09,diffuseColor.g-diffuseColor.b) *
                 smoothstep(.018,.16,diffuseColor.g)*(1.-smoothstep(.04,.14,diffuseColor.r-diffuseColor.g));
    vec3 direct = mix(skyFill,ochre,shade);
    direct += leaf*vec3(.80,.61,.146)*(.52+.48*shade);
    outgoingLight *= mix(vec3(1.),direct,daytime);
    ${basalShade}
    #endif
    if (terrainTwilight > .0001) {
      float warmth = smoothstep(-.055,.24,dot(N,L));
      vec3 bounce = vec3(.82,.84,1.21);
      vec3 glancing = vec3(1.35,.995,.82);
      vec3 tint = mix(bounce,glancing,warmth);
      #ifdef FIRN
        // Open snow reflects a lot of sky, even late in the day. Keep
        // the warm edge light for the crests facing the sun.
        tint = mix(vec3(.89,.98,1.09),vec3(1.23,1.045,.91),warmth*crest);
      #endif
      float scatter = max(0.,dot(-V,L));
      float depth = 1.-exp(-.033*r);
      // Dust and air between the camera and the edge of the authored plate.
      vec3 haze = vec3(.012,.014,.024) + pow(scatter,5.) *
        (vec3(.053,.022,.011)+vec3(.155,.05,.016)*pow(scatter,44.));
      vec3 graded = outgoingLight*tint + depth*haze;
      graded += up*warmth*diffuseColor.rgb*vec3(.083,.034,.012);
      outgoingLight = mix(outgoingLight,graded,terrainTwilight);
    }
    #ifdef FIRN
      // Skylight scattering inside snow softens the blue terminator.
      // Keep this local to powder, leaving the stones and sky untouched.
      float lumaSnow = dot(outgoingLight,vec3(.21,.72,.07));
      float cold = smoothstep(.04,.18,outgoingLight.b-outgoingLight.r);
      outgoingLight = mix(outgoingLight,lumaSnow*vec3(.90,1.,1.14),.43*cold);
    #endif
    if (terrainNight > .0001) {
      // The interior bounce is warm, but open ground sees the blue sky.
      float luminance = dot(outgoingLight, vec3(.2126,.7152,.0722));
      vec3 sky = mix(outgoingLight,vec3(luminance),.72) * vec3(.36,.53,1.04);
      outgoingLight = mix(outgoingLight,sky,terrainNight*(1.-.58*terrainStorm));
      vec3 M = terrainMoon;
      M.xz = vec2(dot(M.xz,terrainYaw), dot(M.xz,vec2(-terrainYaw.y,terrainYaw.x)));
      float incidence = max(dot(N,M),0.);
      float forward = pow(max(0.,dot(-V,M)),9.);
      outgoingLight += terrainMoonlight * (.112*incidence*diffuseColor.rgb
        + vec3(.004+.015*forward)*smoothstep(0.,37.,r));
    }
  }
`;

/** Only terrain authored with a dynamic daylight plate needs this bridge. */
export function lightTerrain(m: THREE.MeshStandardMaterial, sky: THREE.ShaderMaterial, yaw: number, roots?: THREE.Texture, grass?: GrassFootprint): void {
  const prior = m.onBeforeCompile;
  const key = m.customProgramCacheKey();
  const basis = new THREE.Vector2(Math.cos(yaw),Math.sin(yaw));
  if (roots) m.defines = {...m.defines, GRASS_ROOTS:1};
  if (m.userData.locusFirn) m.defines={...m.defines, FIRN:1};
  if (sky.defines.ALPINE_TURF) m.defines={...m.defines, ALPINE_TURF:1};
  m.customProgramCacheKey = () => key + '-terrain-light';
  m.onBeforeCompile = (shader,renderer) => {
    prior.call(m,shader,renderer);
    shader.uniforms.groundGrade = sky.uniforms.uPanoramaGrade;
    if (grass) shader.uniforms.eaves=grass.uniforms.support;
    if (roots) shader.uniforms.rootWeight = {value:roots};
    shader.uniforms.terrainSun = sky.uniforms.uSunDir;
    shader.uniforms.terrainTwilight = sky.uniforms.uLowSun;
    shader.uniforms.terrainNight = sky.uniforms.uNightSkyVis;
    shader.uniforms.terrainStorm = sky.uniforms.uStorm;
    shader.uniforms.terrainMoon = sky.uniforms.uMoonDir;
    shader.uniforms.terrainMoonlight = sky.uniforms.uLunarRadiance;
    shader.uniforms.terrainYaw = {value:basis};
    // A global exponential fog reaches 100% opacity well before the far
    // hill, erasing its entire relief against the sharper panorama.
    if (sky.defines.ALPINE_TURF) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>',`
      #ifdef USE_FOG
        float r = length(vViewPosition);
        float opacity = 1.-exp(-fogDensity*r*.28);
        vec3 haze = mix(fogColor,vec3(.74,.79,.84),.31*terrainNight);
        gl_FragColor.rgb=mix(gl_FragColor.rgb,haze,mix(.69,.47,terrainStorm)*opacity);
      #endif
`);
    }
    shader.fragmentShader = `
      #ifdef GRASS_ROOTS
        uniform sampler2D rootWeight;
      #endif
      uniform vec3 groundGrade;
      uniform vec3 terrainSun, terrainMoon, terrainMoonlight;
      uniform vec2 terrainYaw;
      uniform float terrainTwilight, terrainNight, terrainStorm;
    ` + shader.fragmentShader.replace('#include <opaque_fragment>',light+'\n#include <opaque_fragment>');
  };
}
