import * as THREE from 'three';
import type { RoomOcclusion } from './RoomOcclusion';
import type { WaterInstance } from './WaterAndFire';

/** Use the same world-space light visibility as the Room. The light's
 * orthographic projection is updated by Three before the colour pass.
 * No screen-space history or additional pass for the second eye. */
export function bindWaterLight(waters: WaterInstance[], contact: RoomOcclusion,
  root: THREE.Group, sun: THREE.DirectionalLight, small: boolean) {
  const shadow = sun.shadow;
  for (const {mesh,material} of waters) {
    const u = material.uniforms;
    Object.assign(u,{
      uPlatform:{value:contact.volume}, uPlatformVoxel:{value:contact.voxel},
      uPlatformBase:{value:contact.origin}, uRoomOn:{value:0},
      uDepthMap:{value:null}, uLightMatrix:{value:shadow.matrix},
      uSunWeight:{value:0}, uDepthTexel:{value:1/shadow.mapSize.x},
    });
    material.defines.ROOM_LIGHT = 1;
    if (shadow.map?.depthTexture && material.defines.CONTACT_SHORE) {
      material.defines.WATER_COMPARE = 1;
      u.uDepthMap.value = shadow.map.depthTexture;
    }
    if (small) material.defines.SHORT_TRACE = 1;
    mesh.onBeforeRender = () => {
      u.uRoomOn.value = Number(root.visible);
      if (!material.defines.WATER_COMPARE) u.uDepthMap.value = shadow.map?.texture ?? null;
      u.uSunWeight.value = root.visible && sun.castShadow && shadow.map
        ? THREE.MathUtils.smoothstep(sun.intensity,.25,2.3) : 0;
    };
  }
}

export const waterLightGLSL = /* glsl */ `
#ifdef ROOM_LIGHT
  #include <packing>
  uniform highp sampler3D uPlatform;
  #ifdef WATER_COMPARE
    uniform highp sampler2DShadow uDepthMap;
  #else
    uniform sampler2D uDepthMap;
  #endif
  uniform mat4 uLightMatrix;
  uniform vec4 uPlatformVoxel;
  uniform vec3 uPlatformBase;
  uniform float uRoomOn, uSunWeight, uDepthTexel;

  float inSun(vec2 uv, float depth) {
    #ifdef WATER_COMPARE
      return texture(uDepthMap,vec3(uv,depth));
    #else
      return step(depth,unpackRGBAToDepth(textureLod(uDepthMap,uv,0.)));
    #endif
  }
  float sunVisibility(vec3 p) {
    if (uSunWeight<=.001) return 1.;
    vec3 q=(uLightMatrix*vec4(p,1.)).xyz;
    if(any(lessThan(q,vec3(.001))) || any(greaterThan(q,vec3(.999)))) return 1.;
    // Four depth comparisons with bilinear weights. The surface normal
    // ripples, but the edge of a shadow on sand stays fixed in the world.
    vec2 f=fract(q.xy/uDepthTexel-.5);
    vec2 lo=q.xy-f*uDepthTexel, hi=lo+uDepthTexel;
    float d=q.z-.0002;
    float a=mix(inSun(lo,d),inSun(vec2(hi.x,lo.y),d),f.x);
    float b=mix(inSun(vec2(lo.x,hi.y),d),inSun(hi,d),f.x);
    return mix(1.,mix(a,b,f.y),uSunWeight);
  }
  #ifdef CONTACT_SHORE
    // Specular glints never pass through the water. A single lookup
    // suffices on these small moving highlights.
    float glintVisibility(vec3 p){
      if(uSunWeight<=.001) return 1.;
      vec3 q=(uLightMatrix*vec4(p,1.)).xyz;
      if(any(lessThan(q,vec3(.001))) || any(greaterThan(q,vec3(.999)))) return 1.;
      return mix(1.,inSun(q.xy,q.z-.0002),uSunWeight);
    }
    // Trace back to the point where sunlight entered the water. A ray
    // travelling down to the sand and one going up to the source both
    // bend towards the normal in water. In deep water it is the nearer
    // scattering volume that receives the light, not a 50 m seabed.
    float shelfVisibility(vec3 p,vec3 transmitted,vec3 light,float depth) {
      if(uSunWeight<=.001) return 1.;
      vec3 towardSun = -refract(-light,vec3(0.,1.,0.),1./1.333);
      float path = min(1.66,depth);
      p.xz += path*(transmitted.xz/max(.54,-transmitted.y)+towardSun.xz/towardSun.y);
      vec3 q=(uLightMatrix*vec4(p,1.)).xyz;
      if(any(lessThan(q,vec3(.002))) || any(greaterThan(q,vec3(.998)))) return 1.;
      // A bundle of rays sees a range of slopes at the entrance. Keep
      // the filter stationary on the shelf, even when the eye moves.
      vec2 dx=uLightMatrix[0].xy;
      vec2 dz=uLightMatrix[2].xy;
      float radius = max(1.25*uDepthTexel,(.045*path+.007)*sqrt(dot(dx,dx)+dot(dz,dz)));
      float d=q.z-.0002;
      vec2 a=vec2(.67,.13)*radius;
      vec2 b=vec2(-.22,.71)*radius;
      float e=inSun(q.xy+a,d)+inSun(q.xy-a,d)+inSun(q.xy+b,d)+inSun(q.xy-b,d);
      #ifdef SHORT_TRACE
        e*=.25;
      #else
        vec2 c=vec2(.11,.24)*radius;
        vec2 h=vec2(-.49,.32)*radius;
        e+=inSun(q.xy+c,d)+inSun(q.xy-c,d)+inSun(q.xy+h,d)+inSun(q.xy-h,d);
        e=(e+inSun(q.xy,d))/9.;
      #endif
      float scatter=mix(.96,.55,smoothstep(1.2,6.,depth));
      return mix(1.,e,uSunWeight*scatter);
    }
  #endif
  // The deck can shade incoming skylight even when the sun is below
  // the horizon. Broader lobes see a coarser level of the occupancy field.
  // Also trace a cone along the reflected direction to occlude the sky.
  vec2 skyVisibility(vec3 p,vec3 ray) {
    if (uRoomOn<.5) return vec2(1.);
    vec3 density=uPlatformVoxel.xyz*uPlatformVoxel.w;
    vec3 q=(p-uPlatformBase)*density;
    vec3 dist=(max(-q,q-1.)/density);
    float nearest=max(dist.x,max(dist.y,dist.z));
    if(nearest>5.) return vec2(1.);
    float nearOcc=0., rayOcc=0.;
    if(nearest<.9) {
      nearOcc=textureLod(uPlatform,q+vec3(0.,.09,0.)*density,1.2).r*1.28
            + textureLod(uPlatform,q+vec3(0.,.31,0.)*density,2.15).r*1.6;
      nearOcc*=1.-smoothstep(.18,.78,nearest);
    }
    vec3 dir=density*ray;
    #ifdef SHORT_TRACE
      rayOcc=textureLod(uPlatform,q+dir*.52,2.36).r*1.9;
    #else
      rayOcc=textureLod(uPlatform,q+dir*.19,1.36).r*.95
           + textureLod(uPlatform,q+dir*.47,2.08).r*1.13
           + textureLod(uPlatform,q+dir*.99,2.98).r*1.82
           + textureLod(uPlatform,q+dir*1.9,3.86).r*2.28
           + textureLod(uPlatform,q+dir*3.7,4.68).r*2.92;
    #endif
    rayOcc*=1.-smoothstep(2.7,5.,nearest);
    return max(vec2(.21,.08),exp(-vec2(nearOcc,rayOcc*1.47)));
  }
#else
  float sunVisibility(vec3 p){return 1.;}
  vec2 skyVisibility(vec3 p,vec3 ray){return vec2(1.);}
#endif
`;
