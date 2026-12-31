import { poolGLSL } from './PoolMirror';
import { fieldGLSL, scalarField } from './ScalarField';
import { lagoonGLSL } from './Lagoon';
import { islandReflection } from './IslandLight';
import { bankGLSL } from './Cay';
import { waterLightGLSL } from './WaterLight';
import { waterCutGLSL, type WaterCut } from './GroundFit';
import { RefractedLight } from './RefractedLight';
import { currentsGLSL, nearSeaRadius, oceanGrid, oceanVertex, partitionSea, seaIsOpaque, seaSurface } from './Ocean';
import * as THREE from 'three';
import type { ShoreSpec, Vec3, WaterRegionSpec } from '../types/catalog';
import { loadTexture } from '../core/assets';
export { createFireEffect, type FireInstance } from './FireSimulation';

export interface WaterInstance {
  variant?: 'surf' | 'lagoon';
  focus?: RefractedLight;
  depthPass?: (eye: THREE.Vector3, stereo: THREE.ArrayCamera | null) => void;
  shoreLight?: ShoreSpec['light'];
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  dispose: () => void;
}

const waveField = /* glsl */ `
  ${fieldGLSL}
  uniform float uWaveSpeed, uWaveScale;
  uniform vec2 uWaveDir, uFlow;
  #ifdef LONG_WAVES
    varying vec3 vWave;
    varying vec4 vFlow;
  #endif

  float waveHeight(vec2 p, float t) {
    vec2 dir = normalize(uWaveDir + vec2(0.0001));
    vec2 perp = vec2(-dir.y, dir.x);
    vec2 q1 = vec2(dot(p, dir), dot(p, perp)) * uWaveScale;
    float h = 0.0;
    h += sin(q1.x * 1.4 - t * 1.7 + fieldNoise(q1 * 0.55) * 2.0) * 0.45;
    h += sin(q1.x * 2.9 + q1.y * 1.3 - t * 2.3) * 0.25;
    h += (fieldNoise(p * uWaveScale * 1.9 - dir * t * 0.85) - 0.5) * 0.55;
    h += (fieldNoise(p * uWaveScale * 4.2 + perp * t * 0.65) - 0.5) * 0.28;
    return h;
  }

  vec3 waveGradient(vec2 samplePos, float t, float eps) {
    float h0 = waveHeight(samplePos, t);
    float hx = waveHeight(samplePos + vec2(eps, 0.0), t);
    float hz = waveHeight(samplePos + vec2(0.0, eps), t);
    return vec3(h0, h0 - hx, h0 - hz);
  }
`;

const WATER_VERT = /* glsl */ `
  ${oceanVertex}
  #ifdef LONG_WAVES
    ${waveField}
    ${currentsGLSL}
  #endif
  varying vec3 vWorldPos;
  varying vec2 vLocalXZ;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vLocalXZ = position.xz;
    #ifdef CONTACT_SHORE
    vec4 wp = modelMatrix * vec4(swellPosition(), 1.0);
    wp.y = opticalHorizon(wp.y,length(position.xz),uRadius);
    #else
    vec4 wp = modelMatrix * vec4(position, 1.0);
    #endif
    vWorldPos = wp.xyz;
    #ifdef LONG_WAVES
      vFlow = longCurrents(wp.xyz,uTime);
      vWave = waveGradient(wp.xz - uFlow*uTime,uTime*max(uWaveSpeed,.15),.08/max(uWaveScale,.2));
    #endif
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  precision highp float;
  ${bankGLSL}
  ${islandReflection}

  uniform float uTime;
  ${seaSurface}
  uniform float uSwellScale;
  #ifdef CONTACT_SHORE
  varying vec2 vSwellSlope;
  #endif
  uniform vec3 uWaterColor;
  uniform vec3 uAbsorption;
  uniform float uRoughness;
  uniform vec2 uPoolWave;
  uniform float uSunGlint;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyTint;
  uniform sampler2D uEnvPano;
  uniform float uHasEnvPano;
  uniform float uEnvYaw;
  uniform sampler2D uBedTex;
  uniform float uHasBedTex;
  uniform vec4 uBedExtent;
  uniform float uBedTile;
  uniform float uBedDepth;
  uniform float uCaustics;
  #ifdef LIGHT_FOCUS
    uniform sampler2D uIrradiance;
  #endif
  // Deep-water slope distribution, capillaries, refraction and reef rise.
  uniform vec4 uOffshore;
  uniform float uRelief;
  uniform float uDeepStart;
  uniform float uDeepEnd;
  uniform float uDeepDepth;
  uniform vec3 uDeepColor;
  uniform sampler2D uPanoMask;
  uniform float uHasPanoMask;
  uniform float uIsDisc;
  uniform float uRadius;
  uniform float uHorizonSkirt;
  ${waterCutGLSL}
  ${waterLightGLSL}
  ${poolGLSL}
  uniform float uGlowStrength;
  uniform vec3 uGlowColor;
  uniform float uGlowPulseHz;
  uniform float uGlowSparkle;

  varying vec3 vWorldPos;
  varying vec2 vLocalXZ;
  varying vec2 vUv;

  const float PI = 3.14159265359;

  ${waveField}
  ${lagoonGLSL}
  vec2 dirToEquirect(vec3 dir) {
    float c = cos(uEnvYaw);
    float s = sin(uEnvYaw);
    vec3 d = vec3(c * dir.x + s * dir.z, dir.y, -s * dir.x + c * dir.z);
    float u = fract(0.5 + atan(d.x, -d.z) / (2.0 * PI));
    float v = clamp(0.5 + asin(clamp(d.y, -1.0, 1.0)) / PI, 0.002, 0.998);
    return vec2(u, v);
  }

  vec3 samplePanorama(vec3 dir) {
    vec2 uv = dirToEquirect(dir);
    #ifdef CONTACT_SHORE
      // The reflection plate has its own filtered mip pyramid. The sharp
      // desktop background would alias to bright rings across moving facets.
      vec3 col = texture2D(uEnvPano, uv, 1.2).rgb;
    #else
      vec3 col = texture2D(uEnvPano, uv).rgb;
    #endif
    return pow(max(col, vec3(0.0)), vec3(2.2)) * uSkyTint;
  }

  void main() {
    #ifndef NEAR_SEA
    if (uIsDisc > 0.5) {
      float dist = length(vLocalXZ);
      if (dist > uRadius) discard;
    }

    #endif
    if (insideRoom(vWorldPos)) discard;

    vec3 viewVec = cameraPosition - vWorldPos;
    float camDist = length(viewVec);
    vec3 V = viewVec / max(camDist, 0.001);

    // Optional equirectangular panorama water mask so View water respects shorelines & islets cleanly.
    // For horizonSkirt ocean discs, probe upward toward the horizon to measure smooth edge proximity
    // so the animated water surface melts imperceptibly into the distant photographed sea with zero seam.
    #ifndef NEAR_SEA
    float maskAlpha = 1.0;
    float horizonEdgeProx = 0.0;
    if (uHasPanoMask > 0.5) {
      vec2 viewRayUv = dirToEquirect(-V);
      float m0 = texture2D(uPanoMask, viewRayUv).r;
      #ifdef CONTACT_SHORE
        // Permit water down to the calibrated optical horizon behind the proxy.
        m0 = max(m0, smoothstep(0.001, 0.008, V.y));
      #endif
      maskAlpha = smoothstep(0.03, 0.48, m0);
      if (maskAlpha < 0.01) discard;
      #ifndef CONTACT_SHORE
      if (uHorizonSkirt > 0.5) {
        float m1 = texture2D(uPanoMask, vec2(viewRayUv.x, clamp(viewRayUv.y + 0.006, 0.002, 0.998))).r;
        float m2 = texture2D(uPanoMask, vec2(viewRayUv.x, clamp(viewRayUv.y + 0.015, 0.002, 0.998))).r;
        float m3 = texture2D(uPanoMask, vec2(viewRayUv.x, clamp(viewRayUv.y + 0.028, 0.002, 0.998))).r;
        float m4 = texture2D(uPanoMask, vec2(viewRayUv.x, clamp(viewRayUv.y + 0.046, 0.002, 0.998))).r;
        float avgUp = (m0 + m1 + m2 + m3 + m4) * 0.2;
        horizonEdgeProx = clamp(1.0 - avgUp, 0.0, 1.0);
      }
      #endif
    }

    #endif
    float deepT = uDeepEnd > uDeepStart ? smoothstep(uDeepStart, uDeepEnd, length(vLocalXZ)) : 0.0;
    #ifdef BANK
      // Sand and small reef heads reappear at the foot of the island.
      vec2 littoral=bankProfile(vWorldPos.xz);
      float margin=littoral.x;
      float apron=0.;
      float carbonate=0.;
    #endif
    #ifdef CONTACT_SHORE
      float windward=0.;
      // A shelf runs across the bay perpendicular to incident waves. In
      // water coordinates +Z is shoreward. Radial rings centred underneath
      // the room used to put the same turquoise shallows in every direction.
      if (uDeepEnd>uDeepStart) {
        float coast = -dot(vLocalXZ,uWaveDir);
        // Reefs curl round the ends of a lagoon. Tilt into deeper water
        // on the outer shoulder instead of drawing a straight shelf.
        float crossShore = -dot(vLocalXZ,vec2(uWaveDir.y,-uWaveDir.x));
        float outer = smoothstep(-.082,.35,crossShore/uDeepEnd);
        windward = outer;
        float sheltered = 1. - outer;
        coast += uDeepStart * mix(-.345,.235,outer);
        float shelfCurve = fieldNoise(vec2(crossShore*.116,13.7))-.5;
        coast += uDeepStart*(.16*shelfCurve+.048*sin(.68*crossShore+.45));
        float span = uDeepEnd - uDeepStart;
        float relief = fieldNoise(vLocalXZ*.26)+.32*fieldNoise(vLocalXZ*.79)-.66;
        // Keep a broad sunlit bench before the drop-off. Depth in metres
        // controls absorption, so a linear crossfade to a 50 m bed would
        // lose most transmitted light in the first metre of the shelf.
        float fall = clamp((coast-uDeepStart+.13+relief*.74)/span,0.,1.);
        // Close the shelf well outside the near field, to avoid a visible
        // line of bright repeated bed at the sides of a 360-degree panorama.
        float shelf = max(smoothstep(.84,1.94,length(vLocalXZ)/uDeepEnd),fall);
        // A sheltered bank descends over a much longer run. Leave
        // the bottom visible under the surface reflection on this side.
        float shoulder = smoothstep(0.,.194+.45*sheltered,shelf);
        deepT = mix(shoulder, smoothstep(0.,1.,shelf), .16);
        #ifdef BANK
          // Windward shoals merge into the platform in the foreground.
          // Keep the offshore reef speckled instead of tracing a flat ring.
          float pocket = fieldNoise(vLocalXZ*.095+8.15);
          float drop = margin*(1.265+.50*relief+.18*shelfCurve+.96*(pocket-.5));
          apron=1.-smoothstep(3.7,13.6,drop);
          // Round rocks have a dark submerged base. Reserve the bright
          // carbonate apron for a continuous beach.
          carbonate=(1.-smoothstep(.0,3.38,drop))*littoral.y;
          float shallow = .00088*drop*drop+.48*smoothstep(4.,12.,drop)+.51*smoothstep(7.8,16.9,drop);
          float platform = smoothstep(0.,17.,margin);
          deepT=min(deepT,mix(shallow,1.,smoothstep(13.,17.5,margin)));
          apron*=1.-smoothstep(14.5,17.5,margin);
          // A sand channel on the protected side links the two reefs.
          float lagoon=(1.-smoothstep(.26,1.,platform));
          deepT*=1.-.61*lagoon*smoothstep(.4,4.3,drop);
        #endif
      }
    #endif
    float t = uTime * max(uWaveSpeed, 0.15);
    vec2 samplePos = vWorldPos.xz - uFlow * uTime;
    #ifdef POOL_RIPPLES
      // Analytic, band-limited slopes. A few millimetres of chop cannot
      // produce the open-ocean normals that alias across a foreshortened pool.
      vec2 axis = normalize(uWaveDir + vec2(0.0001));
      vec2 side = vec2(-axis.y, axis.x);
      vec2 q = vec2(dot(axis, samplePos), dot(side, samplePos)) * uPoolWave.x;
      vec3 phase = vec3(q.x, 0.79*q.x + 0.57*q.y, 1.26*q.y - 0.45*q.x)
                 - vec3(1.8,1.45,2.6) * t;
      vec3 crests = cos(phase) * (1.0 - smoothstep(vec3(0.35),vec3(2.25),fwidth(phase)));
      vec2 slope = (axis * dot(crests, vec3(0.54,0.31,-0.06))
                  + side * dot(crests, vec3(0.0,0.24,0.18))) * uPoolWave.y;
      // Ripples run into the opposite rim and travel back. The small
      // crossing trains break up long, straight reflections.
      vec3 returned = vec3(2.43*q.y-.31*q.x, 1.67*q.x+2.53*q.y, 3.73*q.x-1.24*q.y)
                    + vec3(9.1,11.6,-13.8)*t;
      vec3 ripples = sin(returned+1.43*crests)*(1.-smoothstep(vec3(.36),vec3(2.63),fwidth(returned)));
      slope += (axis*dot(ripples,vec3(-.045,.18,.235))
              + side*dot(ripples,vec3(.32,.21,-.064))) * uPoolWave.y;
      slope *= 1.3;
    #else
    float eps = 0.08 / max(uWaveScale, 0.2);
    #ifdef LONG_WAVES
      vec3 band = vWave;
      vec4 flow = vFlow;
      #ifndef NEAR_SEA
        // On the shared edge of both passes the varying is identical.
        // Blend back to pixel shading as grid spacing increases. The
        // same blend also works with the entire grid in a single pass.
        float farBand = smoothstep(${nearSeaRadius}.0,${nearSeaRadius + 7}.0,length(vLocalXZ));
        band = mix(band, waveGradient(samplePos,t,eps), farBand);
        flow = mix(flow, longCurrents(vWorldPos,uTime), farBand);
      #endif
    #else
      vec3 band = waveGradient(samplePos,t,eps);
    #endif
    float h0 = band.x;
    float distAtten = 1.0 - smoothstep(22.0, 140.0, camDist) * 0.72;
    float baseSlope = uWaveSpeed < 0.25 ? 0.008 : mix(0.028, 0.14, clamp(uRoughness * 1.2, 0.0, 1.0));
    vec2 slope = band.yz * (baseSlope * distAtten / eps);
    #ifdef CONTACT_SHORE
      // Independent swell and wind directions, with advancing, band-limited
      // crests. Decay unresolved ripples instead of leaving rows of glints.
      vec2 axis = normalize(uWaveDir + vec2(0.0001));
      vec2 side = vec2(-axis.y, axis.x);
      vec2 p = vec2(dot(samplePos,side), dot(samplePos,axis));
      float warp = 4.4 * h0 + 3.5 * fieldNoise(p * 0.73 - vec2(0.08,t * 0.41));
      vec4 phase = p.y * vec4(6.7, 11.3, 21.4, 34.1) + p.x * vec4(4.1,-5.9,-2.9,12.6)
                 - t * vec4(3.2, 4.4, 6.3, 8.9);
      vec4 waves = cos(phase + warp * vec4(1.0,1.8,-2.2,2.6))
                 * (1.0 - smoothstep(vec4(0.5),vec4(2.8), fwidth(phase)));
      vec2 capillary = waveBand(samplePos,t,normalize(axis+.41*side),15.5,vec2(.09,.35));
      capillary += .8*waveBand(samplePos,t,normalize(axis-.95*side),23.4,vec2(.37,.591));
      slope += capillary*(.38 * (1.0 - smoothstep(8.0,38.0,camDist)));
      slope += axis * dot(waves,vec4(0.016,0.019,0.023,0.028))
             + side * dot(waves,vec4(0.012,-0.013,-0.009,0.015));
    #endif
    #endif
    #ifdef CONTACT_SHORE
      // Short wind ripples ride the longer crests. Combine crossing
      // quadratures in metres. Rectangular value-noise cells show up as
      // ladders in the specular path when viewed from a high window.
      vec2 q = samplePos + .23*slope;
      vec2 chop = waveBand(q,t,normalize(axis*.83+side*.56),36.,vec2(.88,.191));
      chop += .83*waveBand(q,t,normalize(axis*.69-side*.72),71.,vec2(.181,.18));
      // A finite bundle of transmitted rays integrates the highest
      // frequencies, while a specular point can still catch a single
      // ripple. Keep both lobes in phase without boiling the seabed.
      vec2 ripple = chop*uOffshore.y*(2.5+deepT*.98);
      slope += ripple*.54;
      float growth = .78 + deepT * min(.44,uOffshore.x*.9);
      float swell = sqrt(uSwellScale)*growth;
      slope = slope * swell + vSwellSlope;
    #endif
    float footprint = max(length(dFdx(vWorldPos.xz)),length(dFdy(vWorldPos.xz)));
    slope += rainRipples(vWorldPos.xz,footprint,uTime);
    #ifdef CONTACT_SHORE
      #ifdef LONG_WAVES
        vec2 offshoreWaves = shortCurrent(vWorldPos,uTime,uSwellScale,flow);
      #else
        vec2 offshoreWaves = offshoreSlope(vWorldPos,uTime,uSwellScale);
      #endif
      float reach = smoothstep(18.,98.,camDist);
      slope = mix(slope,.43*offshoreWaves,reach);
      slope += offshoreWaves * (.135+.33*deepT)*(1.-reach);
    #endif
    vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
    #ifdef CONTACT_SHORE
      vec2 fine = slope + ripple*(.46*swell*(1.-reach));
      vec3 specNormal = normalize(vec3(fine.x,1.,fine.y));
    #else
      vec3 specNormal = N;
    #endif

    float NdotV = max(dot(N, V), 0.001);
    float fresnel = (uWaveSpeed < 0.25 ? 0.16 : 0.025) + (uWaveSpeed < 0.25 ? 0.76 : 0.84) * pow(1.0 - NdotV, 4.4);
    fresnel = clamp(fresnel, 0.0, uWaveSpeed < 0.25 ? 0.88 : 0.74);

    vec3 R = reflect(-V, N);
    // Reflecting the exact horizon over a whole back-facing facet
    // traces thin contours. Soften grazing rays into sky irradiance.
    float aboveHorizon = smoothstep(0.02, 0.24, R.y);
    R.y = max(R.y, 0.03);
    #if defined(HAVE_DOME) && defined(LONG_WAVES)
      // The dynamic dome below already carries sky detail. The small
      // broad reflection underneath it only needs the sky gradient.
      vec3 refl=uSkyTint*mix(vec3(.377,.517,.702),vec3(.11,.30,.68),clamp(R.y,.0,1.));
      #ifndef NEAR_SEA
        if (uHasEnvPano>.5) refl=mix(refl,samplePanorama(normalize(R)),farBand);
      #endif
    #else
      vec3 refl = uHasEnvPano > 0.5 ? samplePanorama(normalize(R)) : (uSkyTint * vec3(0.28, 0.42, 0.62));
    #endif

    #ifdef CONTACT_SHORE
      vec3 sky = vec3(0.09,0.20,0.41) * uSkyTint;
      refl = mix(sky * (0.78 + 0.55 * smoothstep(-0.20,0.24,dot(N,V))), refl, aboveHorizon * 0.53);
    #endif

    #ifdef HAVE_DOME
      float rough = mix(.7,3.,smoothstep(.036,.32,footprint));
      vec3 skyRay = R;
      #ifdef CONTACT_SHORE
        // Spread sky detail over wavelet groups. Keep the reflection
        // above the horizon when a back face reflects the water itself.
        float blend = smoothstep(.06,.51,uSunDir.y) * (.56-.34*smoothstep(.27,.82,V.y));
        skyRay = mix(R, vec3(-V.x, V.y, -V.z), blend);
      #endif
      vec3 glow = skyRadiance(normalize(skyRay),rough);
      float up = smoothstep(.02,.21,R.y);
      refl = mix(refl,glow,mix(.29,.81,up));
    #endif

    #ifdef CONTACT_SHORE
      // An unresolved group of facets reflects less of the bright sky
      // than its steepest face. Use the mean interface at grazing angles.
      float roughness = (1. - smoothstep(.0,.76,V.y)) * smoothstep(.06,.48,uSunDir.y);
      fresnel = mix(fresnel, .025+.64*pow(1.-clamp(V.y,.0,1.),5.1),roughness*.60);
      refl *= 1.-roughness*vec3(.31,.30,.195);
    #endif
    #ifdef ISLAND_REFLECTION
      vec3 coastRay = mix(vec3(-V.x,V.y,-V.z), R,.27);
      vec3 tint = max(uSkyTint,vec3(.002,.005,.011)+uMoonLight*.05);
      refl = mirrorIsland(refl,vWorldPos,coastRay,tint,2.4+smoothstep(.02,.11,footprint));
    #endif
    vec2 shelter = skyVisibility(vWorldPos,R);
    #if defined(CONTACT_SHORE) && defined(ROOM_LIGHT)
      float surfaceSun = glintVisibility(vWorldPos);
    #else
      float surfaceSun = sunVisibility(vWorldPos);
    #endif
    float sunlight = surfaceSun;
    #ifdef ROOM_MIRROR
      vec4 room = roomInPool(vWorldPos,V,R,footprint);
      float openWater = 1.-room.a;
      // The sky above a pool is brightest near the horizon. Preserve
      // stars and cloud reflections when adding low night-time scatter.
      float dusk=1.-smoothstep(.012,.17,uSkyTint.g);
      vec3 nightSky=vec3(.015,.033,.071)*(.32+1.47*pow(1.-min(1.,R.y),1.8))+.029*uMoonLight;
      refl = (refl*(1.+.72*dusk)+nightSky*dusk)*openWater + room.rgb;
    #else
      refl *= shelter.y;
    #endif
    vec3 scatterCol = mix(uWaterColor, uDeepColor, deepT) * uSkyTint;

    // Water body + optional shallow bed & caustics
    vec3 body = scatterCol;
    if (uHasBedTex > 0.5) {
      #ifdef CONTACT_SHORE
        vec3 T = refract(-V,N,1./1.333);
      #endif
      vec2 bedUv;
      if (uBedTile > 0.0) {
        #ifdef CONTACT_SHORE
          // Follow the transmitted ray through the sloping shelf in metres.
          // Both eyes intersect the same submerged point on a flat facet.
          vec2 dx = T.xz * (uBedDepth/max(.54,-T.y));
          float c = cos(uEnvYaw), s = sin(uEnvYaw);
          // Keep the secondary wind distortion small so refracted
          // bundles do not stretch into threads on a shallow shelf.
          dx = mat2(c,-s,s,c) * (dx - N.xz * uOffshore.z * .017);
          bedUv = (vLocalXZ + dx) / uBedTile;
        #else
          bedUv = (vLocalXZ + N.xz * (0.16 + uBedDepth * 1.26)) / uBedTile;
        #endif
      } else {
        vec2 span = max(uBedExtent.zw - uBedExtent.xy, vec2(0.01));
        bedUv = clamp((vLocalXZ - uBedExtent.xy + N.xz * 0.06) / span, 0.0, 1.0);
      }
      #ifdef CONTACT_SHORE
      float relief;
      vec4 bedSample = lagoonBed(bedUv, vLocalXZ, deepT, relief);
      #else
      vec4 bedSample = texture2D(uBedTex, bedUv);
      #endif
      // The bed texture is already decoded from sRGB by the sampler.
      vec3 bedCol = bedSample.rgb * uSkyTint;
      #ifdef CONTACT_SHORE
        bedCol *= vec3(.449,.567,.619);
      #endif
      float depth = mix(max(0.04, uBedDepth), max(uBedDepth, uDeepDepth), deepT);
      #ifdef CONTACT_SHORE
        depth = mix(uBedDepth,depth,.84+.16*deepT);
        depth += min(length(vLocalXZ)*uOffshore.w,.33) + uRelief*(.5-bedSample.g);
        depth += relief;
      #endif
      #ifdef BANK
        float rockBase=(1.-littoral.y)*(1.-smoothstep(.06,2.11,margin+.36*(bedSample.g-.41)));
        bedCol=mix(bedCol,vec3(.412,.592,.535)*uSkyTint,.91*carbonate);
        float damp=.36+.64*bedSample.g;
        bedCol*=1.-.38*apron*(1.-carbonate)*damp;
        bedCol=mix(bedCol,vec3(.07,.30,.218)*uSkyTint,.53*apron*(1.-carbonate));
        bedCol*=1.-rockBase*.73;
        depth=mix(depth,.28+.27*margin,carbonate);
      #endif
      #if defined(CONTACT_SHORE) && defined(ROOM_LIGHT)
        sunlight=shelfVisibility(vWorldPos,T,uSunDir,depth);
      #endif
      // Snell refraction bounds the underwater path even at grazing angles.
      float transmittedCos = sqrt(1.0 - (1.0 - NdotV * NdotV) / (1.333 * 1.333));
      vec3 trans = exp(-uAbsorption * depth * (1.0 + 1.0 / transmittedCos));
      if (uCaustics > 0.01) {
        #ifdef LIGHT_FOCUS
        vec2 ca = bedUv*uBedTile;
        vec2 lens=vec2(fieldNoise(ca*.44),fieldNoise(ca*.51+9.73));
        float blur=clamp(log2(max(.01,footprint)*69.),.71,5.);
        float energy = textureLod(uIrradiance,(ca+.28*lens)/5.6,blur).r*9.52;
        float fill = uCaustics*sunlight*(1.-deepT)*smoothstep(.04,.54,uSunDir.y)*(1.-uStorm);
        // Integrate over the pixel footprint. Narrow focal lines alias into
        // a periodic net over bright sand when the bank is viewed from afar.
        fill*=1.-.84*smoothstep(5.5,19.,camDist);
        float beam = clamp(energy-1.,-.67,5.);
        float focus = .60 + .94*smoothstep(.69,4.17,beam);
        bedCol *= 1. + fill*beam*focus;
        bedCol += vec3(.087,.134,.142)*max(0.,beam)*fill*focus*uSkyTint;
        #elif defined(ROOM_MIRROR)
        // The projected area of a beam contracts at a caustic. Use
        // the Jacobian of the same wave field as the reflected room.
        vec3 beam=refract(-uSunDir,N,1./1.333);
        vec2 hit=vWorldPos.xz+beam.xz*min(uBedDepth,1.4)/max(.46,-beam.y);
        float source=abs(determinant(mat2(dFdx(vWorldPos.xz),dFdy(vWorldPos.xz))));
        float target=abs(determinant(mat2(dFdx(hit),dFdy(hit))));
        float lens=source/max(1e-10,target+.25*source);
        float sun=smoothstep(.08,.47,uSunDir.y)*sunlight*(1.-uStorm);
        float band=1.-smoothstep(.006,.042,footprint);
        float beamGain=clamp(lens*1.24-.96,-.56,1.86);
        bedCol += vec3(.16,.25,.27)*uSkyTint*max(-.06,beamGain)*band*sun*uCaustics;
        #else
        float c1 = fieldNoise(samplePos * 1.6 + vec2(t * 0.35, -t * 0.25));
        float c2 = fieldNoise(samplePos * 2.9 - vec2(t * 0.3, t * 0.4));
        float caust = pow(clamp(1.0 - abs(c1 - c2) * 2.4, 0.0, 1.0), 3.0);
        bedCol += vec3(0.65, 0.95, 1.0) * caust * uCaustics * 0.88 * (1.0 - deepT) * max(0.0, uSunDir.y + 0.08) * uSkyTint;
        #endif
      }
      #ifdef CONTACT_SHORE
        // The exposed lip is scoured to pale carbonate. Deep pockets and
        // shaded rock receive very little bounce. In lee water shorten
        // the red range and keep the scattering cyan.
        float bounce=smoothstep(.21,.57,bedSample.g)*(1.-smoothstep(.005,.22,deepT));
        bedCol += vec3(.12,.054,.021)*bounce*sunlight*windward*uSkyTint;
        bedCol *= mix(vec3(.84,1.,1.055),vec3(1.),windward);
      #endif
      body = mix(scatterCol, bedCol, clamp(trans, 0.0, 0.88));
    }

    body *= mix(vec3(.28,.43,.53),vec3(1.),sunlight)*shelter.x;
    #ifdef ROOM_MIRROR
      vec3 fill=vec3(.006,.012,.022)*dusk;
      body+=fill*(.46+.54*shelter.x)*(.78+.22*openWater);
    #endif
    vec3 color = mix(body, refl, clamp(fresnel * 0.86 + 0.08, 0.0, 0.86));

    #ifdef CONTACT_SHORE
      // Atmospheric perspective ties the far water to the low sky.
      float horizon = 1.0 - smoothstep(0.0, 0.19, abs(V.y));
      vec3 haze = vec3(.106,.159,.226) * uSkyTint;
      // Slightly desaturate the distant, wind-roughened sea.
      color += vec3(.031,.054,.039) * deepT*uSkyTint * (.58+.42*sunlight);
      color += vec3(.034,.042,.047)*smoothstep(.002,.025,deepT)*(1.-deepT)*uSkyTint;
      color *= 1. - deepT*vec3(.175,.215,.225);
      color = mix(color, vec3(dot(color,vec3(.26,.62,.12))), .145*deepT);
      color = mix(color, haze, horizon * 0.53);
      // At the shelf edge, faces tilted away from the eye return a
      // broader strip of pale sky. Use the longer swell to break up
      // the strip, but not the capillary slopes reserved for sun glints.
      vec2 facet = slope*.62 + offshoreWaves*.44;
      float skyFacing = .16*dot(uSunDir.xz,N.xz) - dot(facet,V.xz);
      float strip = .68*smoothstep(.01,.186,skyFacing)+clamp(1.7*skyFacing,-.39,.33)-.155;
      float openShelf = smoothstep(.26,.93,deepT)*(1.-smoothstep(9.,40.,camDist))
                    * smoothstep(.016,.226,V.y)*smoothstep(-.115,.115,uSunDir.y);
      color += vec3(.049,.081,.094)*strip*openShelf*uSkyTint;
      color = offshore(color,V,camDist,uSkyTint,offshoreWaves);
      color += clamp(dot(V.xz,offshoreWaves),-.3,.3)*vec3(.14,.19,.20)*horizon*(1.-horizon*.88)*uSkyTint;
      float hazeBand=1.-smoothstep(.012,.105,abs(V.y));
      color += vec3(.026,.020,.013) * uSkyTint * horizon * hazeBand;
      // A narrow air-light band at sea level, below the visible clouds.
      color = mix(color,vec3(.299,.395,.49)*uSkyTint,.21*(1.-smoothstep(.0,.024,abs(V.y))));
      color += vec3(0.064,0.088,0.128) * (1.0 - smoothstep(0.0,0.3,uSunDir.y))
             * smoothstep(-0.16,0.0,uSunDir.y) * (0.5 + fresnel);
      color += vec3(0.009, 0.015, 0.028) * (1.0 - smoothstep(0.0, 0.12, uSkyTint.g))
             * (0.56 + 0.44 * fresnel + 1.6 * slope.y);
    #endif

    // Solar / lunar specular glint
    if (uSunGlint > 0.01 && uSunDir.y > -0.05) {
      vec3 L = normalize(uSunDir);
      vec3 H = normalize(L + V);
      float specExp = mix(240.0, 32.0, clamp(uRoughness, 0.0, 1.0));
      #ifdef CONTACT_SHORE
        specExp *= 6.0;
      #endif
      float spread = 1.+specExp*.23*min(.1,dot(fwidth(specNormal),fwidth(specNormal)));
      float spec = pow(max(dot(specNormal, H), 0.0), specExp/spread) / spread;
      float elevFade = smoothstep(-0.04, 0.12, L.y);
      #ifdef CONTACT_SHORE
        float gold = (1.-smoothstep(.03,.26,L.y))*smoothstep(-.01,.035,L.y);
        float path = pow(max(0.,dot(vec3(-V.x,V.y,-V.z),L)),14.);
        color += gold*uSunColor*vec3(.34,.21,.097)*path*(.31+.69*fresnel)*surfaceSun;
        spec *= 1.+gold*3.35;
      #endif
      color += uSunColor * spec * uSunGlint * 1.4 * elevFade * surfaceSun;
    }

    #ifdef ROOM_MIRROR
      color += openWater * nightReflection(R,V,N,uTime);
    #else
      color += nightReflection(R,V,N,uTime);
    #endif
    color = seaMist(color,camDist,uSkyTint);
    // Optional bioluminescent water glow
    if (uGlowStrength > 0.01) {
      float pulse = 0.65 + 0.35 * sin(uTime * 2.0 * PI * max(uGlowPulseHz, 0.05));
      float gWave = fieldNoise(samplePos * 0.45 + vec2(t * 0.15, -t * 0.12));
      float sparkle = pow(fieldNoise(samplePos * 3.8 + vec2(t * 0.7, t * 0.5)), 6.0) * uGlowSparkle;
      color += uGlowColor * (smoothstep(0.42, 0.85, gWave) * 0.55 + sparkle * 1.4) * uGlowStrength * pulse;
    }

    #ifdef NEAR_SEA
    float alpha = 1.;
    #else
    float alpha = 0.96 * maskAlpha;
    if (uIsDisc > 0.5) {
      float rNorm = length(vLocalXZ) / max(uRadius, 1.0);
      #ifdef CONTACT_SHORE
        // The dry land writes depth. Only feather the optical horizon.
        alpha = maskAlpha * (1.0 - smoothstep(0.72, 0.99, rNorm));
      #else
        if (uHorizonSkirt > 0.5 && uHasEnvPano > 0.5) {
          vec3 panoSea = samplePanorama(-V);
          float farMatch = max(smoothstep(0.18, 0.72, rNorm), smoothstep(0.02, 0.72, horizonEdgeProx));
          color = mix(color, panoSea, farMatch);
          alpha *= (1.0 - smoothstep(0.68, 0.98, rNorm)) * (1.0 - smoothstep(0.65, 0.98, horizonEdgeProx));
        } else {
          alpha *= 1.0 - smoothstep(0.58, 0.98, rNorm);
        }
      #endif
    }

    #endif
    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export async function createWaterRegion(
  region: WaterRegionSpec,
  options: {
    envPano: THREE.Texture | null;
    envYaw: number;
    sunDir: Vec3;
    sunColor: Vec3;
    skyTint: Vec3;
    cut?: WaterCut | null;
    renderOrder?: number;
    small?: boolean;
  },
): Promise<WaterInstance> {
  const coverage = region.contactCalibration?.waterCoverageUrl;
  const isDisc = region.shape === 'disc';
  const horizonSkirt = Boolean(region.blend?.horizonSkirt);
  const [rawSx, rawSz] = region.sizeMeters;
  // When horizonSkirt is authored on a View disc, extend smoothly toward the optical horizon so no inner rim cuts across open water
  const sx = isDisc && horizonSkirt ? Math.max(rawSx, coverage ? 3200 : 420) : rawSx;
  const sz = isDisc && horizonSkirt ? Math.max(rawSz, 420) : rawSz;
  const radius = isDisc ? sx * 0.5 : Math.max(sx, sz) * 0.5;
  const geo = coverage && isDisc ? oceanGrid(radius) :
    new THREE.PlaneGeometry(sx,isDisc ? sx : sz,1,1).rotateX(-Math.PI / 2);

  let bedTex: THREE.Texture | null = null;
  if (region.bed?.albedoUrl) {
    try {
      bedTex = await loadTexture(region.bed.albedoUrl, {
        srgb: true,
        repeat: Boolean(region.bed.tileMeters),
        mipmaps: true,
      });
    } catch {
      bedTex = null;
    }
  }

  let panoMaskTex: THREE.Texture | null = null;
  const maskUrl = coverage ?? region.blend?.panoramaMaskUrl;
  if (maskUrl) {
    try {
      panoMaskTex = await loadTexture(maskUrl, {
        srgb: false,
        repeat: false,
        mipmaps: false,
      });
    } catch {
      panoMaskTex = null;
    }
  }

  const surf = region.surface ?? {};
  const opt = region.optics ?? {};
  const deep = region.bed?.deepening;
  const dirRad = ((surf.directionDegrees ?? 0) * Math.PI) / 180;
  const waveLen = Math.max(0.35, surf.waveLengthMeters ?? 14);
  const waveScale = Math.min(8.0, Math.max(0.18, 6.0 / waveLen));

  const fallbackTex = new THREE.DataTexture(new Uint8Array([12, 24, 34, 255]), 1, 1);
  fallbackTex.needsUpdate = true;

  const isStillPool = surf.motion === 'still' || Math.max(sx, sz) <= 16;
  const lattice = scalarField();
  const material = new THREE.ShaderMaterial({
    defines: coverage ? { CONTACT_SHORE: 1 } : isStillPool ? { POOL_RIPPLES: 1 } : {},
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: !isDisc,
    side: THREE.FrontSide,
    uniforms: {
      uLattice: { value: lattice },
      uTime: { value: 0 },
      uSwellScale: { value: 1 }, uHeave: { value: surf.waveHeightMeters ?? .04 },
      uMoonRay: { value: new THREE.Vector3(0,-1,0) }, uMoonLight: { value: new THREE.Vector3() },
      uAurora: { value: 0 }, uStorm: { value: 0 }, uRain: { value: 0 },
      uWaterColor: { value: new THREE.Color(...(opt.color ?? [0.02, 0.11, 0.16])) },
      uAbsorption: { value: new THREE.Vector3(...(opt.absorptionPerMeter ?? [0.95, 0.28, 0.08])) },
      uRoughness: { value: isStillPool ? Math.min(0.08, surf.roughness ?? 0.06) : (surf.roughness ?? 0.16) },
      uWaveSpeed: { value: isStillPool ? 0.14 : (surf.waveSpeed ?? 0.8) },
      uWaveScale: { value: waveScale },
      uPoolWave: { value: new THREE.Vector2(2 * Math.PI / waveLen,
        Math.min(0.038, Math.PI * (surf.waveHeightMeters ?? 0.004) / waveLen)) },
      uWaveDir: { value: new THREE.Vector2(Math.sin(dirRad), Math.cos(dirRad)) },
      uFlow: { value: new THREE.Vector2(...(surf.flowMetersPerSecond ?? [0, 0])) },
      uSunGlint: { value: opt.sunGlint ?? 1.0 },
      uSunDir: { value: new THREE.Vector3(...options.sunDir) },
      uSunColor: { value: new THREE.Vector3(...options.sunColor) },
      uSkyTint: { value: new THREE.Vector3(...options.skyTint) },
      uEnvPano: { value: options.envPano ?? fallbackTex },
      uHasEnvPano: { value: options.envPano ? 1.0 : 0.0 },
      uEnvYaw: { value: options.envYaw },
      uBedTex: { value: bedTex ?? fallbackTex },
      uHasBedTex: { value: bedTex ? 1.0 : 0.0 },
      uBedExtent: { value: new THREE.Vector4(...(region.bed?.extentMeters ?? [-10, -10, 10, 10])) },
      uBedTile: { value: region.bed?.tileMeters ?? 0 },
      uBedDepth: { value: region.bed?.depthMeters ?? 1.2 },
      uCaustics: { value: region.bed?.caustics ?? 0 },
      uOffshore: { value: new THREE.Vector4(deep?.rmsSlope ?? .12, deep?.chopSlope ?? .06, deep?.waveSlopeScale ?? 1, deep?.shoreSlope ?? 0) },
      uRelief: { value: region.bed?.reliefMeters ?? 0 },
      uDeepStart: { value: deep?.startMeters ?? 0 },
      uDeepEnd: { value: deep?.endMeters ?? 0 },
      uDeepDepth: { value: deep?.depthMeters ?? (region.bed?.depthMeters ?? 1.2) },
      uDeepColor: { value: new THREE.Color(...(deep?.color ?? opt.color ?? [0.01, 0.06, 0.14])) },
      uPanoMask: { value: panoMaskTex ?? fallbackTex },
      uHasPanoMask: { value: panoMaskTex ? 1.0 : 0.0 },
      uIsDisc: { value: isDisc ? 1.0 : 0.0 },
      uRadius: { value: radius },
      uHorizonSkirt: { value: horizonSkirt ? 1.0 : 0.0 },
      uKeepOutEnabled: { value: options.cut ? 1.0 : 0.0 },
      uKeepOutBox: { value: options.cut?.box ?? new THREE.Vector4() },
      uFoundation: { value: options.cut?.texture ?? null },
      uGlowStrength: { value: region.glow?.strength ?? 0 },
      uGlowColor: { value: new THREE.Color(...(region.glow?.color ?? [0.1, 0.85, 1.0])) },
      uGlowPulseHz: { value: region.glow?.pulseHz ?? 0.2 },
      uGlowSparkle: { value: region.glow?.sparkle ?? 0.8 },
    },
  });

  const focus = coverage && bedTex && (region.bed?.caustics ?? 0) > .01
    ? new RefractedLight(material,!!options.small) : undefined;
  const mesh: THREE.Mesh = new THREE.Mesh(geo, material);
  mesh.name = `LocusWater_${region.id}`;
  mesh.renderOrder = options.renderOrder ?? 2;

  if (region.pose?.translationMeters) {
    mesh.position.set(...region.pose.translationMeters);
  }
  if (region.pose?.orientationXYZW) {
    mesh.quaternion.set(...region.pose.orientationXYZW);
  }

  let depthPass: WaterInstance['depthPass'];
  let solid: THREE.ShaderMaterial | undefined;
  if (coverage && isDisc && horizonSkirt) {
    const reach = partitionSea(geo, radius);
    // A 22 cm vertex spacing near the Room resolves the long crests.
    // Keep capillaries, raindrops and glints per-pixel on both eyes.
    if (options.small && waveScale <= .27) material.defines.LONG_WAVES = 1;
    // The island, wave spectrum and reflection map are attached after
    // staging. Both passes intentionally share uniforms and defines.
    solid = new THREE.ShaderMaterial({
      vertexShader: material.vertexShader,
      fragmentShader: '#define NEAR_SEA\n' + material.fragmentShader,
      defines: material.defines, uniforms: material.uniforms,
    });
    const passes = [solid, material];
    depthPass = (eye, stereo) => {
      mesh.updateWorldMatrix(true, false);
      const u = material.uniforms;
      mesh.material = seaIsOpaque(mesh.matrixWorld, reach, u.uHeave.value * u.uSwellScale.value, eye, stereo)
        ? passes : material;
    };
  }

  return {
    mesh, material, focus, depthPass,
    dispose: () => {
      solid?.dispose();
      focus?.dispose();
      geo.dispose();
      material.dispose();
      lattice.dispose();
      bedTex?.dispose();
      panoMaskTex?.dispose();
      fallbackTex.dispose();
    },
  };
}
