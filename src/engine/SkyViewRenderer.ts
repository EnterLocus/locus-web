import { islandColumns } from './IslandLight';
import { buildBackshore } from './Cay';
import type { FieldTransfer, OpenModel } from '../core/ModelTransfers';
import { lightFrostedTrees, shadeCanopy, shadeTidalLandscape } from './CanopyLight';
import { anchorToSky, landscapeMotion, unitRoot, type LandscapeMotion } from './LandscapeMotion';
import { lightTerrain } from './TerrainLight';
import { plantSward } from './Sward';
import { terrainRange } from './TerrainRange';
import { GrassFootprint, grassDensity, lightBlades } from './Grass';
import { gradeCoast, coastParallax } from './Coast';
import { finishMeadow } from './Meadow';
import { GroundFit } from './GroundFit';
import { addCloudDeck, cloudDeckGLSL } from './CloudDeck';
import { loadMotionField } from './MotionField';
import { PanoramaMotion, panoramaMotionGLSL } from './PanoramaMotion';
import { RouteScenery } from './RouteScenery';
import { reliefProfile, splitSkyTexture } from './SkyMask';
import { Pyrotechnics, displayGLSL } from './Pyrotechnics';
import { showSeconds } from '../core/fireworks';
import * as THREE from 'three';
import { seaSlope } from './SeaSpectrum';
import type { RoomManifest, Vec3, ViewManifest, SkyMaps } from '../types/catalog';
import {
  azElToDirection,
  computeViewGroundY,
  computeViewRootYawRadians,
  roomSunsetAzimuth,
  evaluateSunPath,
  lowSunHour,
  ridgeHeight,
  needsWaterCutout,
  rotateYawY,
  type EvaluatedSunState,
} from '../core/coordinates';
import { cdnUrl, disposeObject3D, loadSkyPlate, loadTexture, sharedGltfLoader } from '../core/assets';
import { eclipseOffset, solarDimming, originalAir, type Atmosphere } from '../core/atmosphere';
import { atmosphereGLSL } from './AtmosphereShader';
import { marineClouds } from './MarineClouds';
import { Aurora } from './Aurora';
import { SkyReflection } from './SkyReflection';
import { filterStarfield, loadOrbit } from './BlackHole';
import type { DiscSettings } from '../core/state';
import { orbitFragment } from './OrbitShader';
import { lightingFromPanorama } from './EnvironmentMap';
import { SkyArt } from './SkyArt';
import { distantGroves, groveTextureWidth } from './DistantGroves';
import { createSandbar, createShore } from './ShoreRenderer';
import { createWaterRegion, type WaterInstance } from './WaterAndFire';

// A headset can keep a shorter far plane than requested (1 km on visionOS
// with a 1.6 km panorama). Only the painted sky and its distant lights are
// at infinity. Keep XY/W from each eye, depth-test against real geometry
// and leave the depth buffer untouched for transparent foreground passes.
const SKY_DEPTH = 'gl_Position.z = gl_Position.w;';

const SKY_VERT = /* glsl */ `
  varying vec3 vLocalDir;
  void main() {
    vLocalDir = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    ${SKY_DEPTH}
  }
`;

const SKY_FRAG = /* glsl */ `
  precision highp float;

  ${panoramaMotionGLSL}
  uniform sampler2D uPanoDay;
  uniform float uContactEyeOffset;
  uniform sampler2D uPanoNight;
  uniform float uHasNightPano;
  uniform sampler2D uSkyMask;
  uniform float uHasSkyMask;
  uniform sampler2D uSunMask;
  uniform float uHasSunMask;
  uniform sampler2D uCloudsMask;
  uniform sampler2D uCloudsFill;
  uniform float uHasClouds;

  uniform float uTime;
  uniform float uPainted;
  uniform float uSkyGain;
  uniform float uContrast;
  uniform float uSaturation;
  uniform float uHorizonPitchRad;

  uniform vec3 uPanoramaGrade;
  uniform vec3 uNightGrade;
  uniform float uNightBlend;
  uniform float uNightSkyVis;
  #ifdef SURVEYED_SEA
    uniform vec2 uSeaward;
  #endif
  uniform float uHasDaySky;
  uniform float uDaySkyIntensity;
  uniform float uDaySkyHaze;
  uniform float uDaySkyExposure;

  uniform float uHasSunDisc;
  uniform vec3 uSunDir;
  uniform float uSunDiscRad;
  uniform float uSunDiscIntensity;

  uniform float uHasStars;
  uniform float uStarBrightness;
  uniform float uStarTwinkle;
  uniform float uMilkyWayBrightness;
  uniform float uHasAurora;
  uniform float uAuroraIntensity;
  uniform float uAuroraNorthRad;
  uniform float uAuroraPalette;
  uniform float uHasMoon;
  uniform vec3 uMoonDir;
  uniform float uMoonRad;
  uniform float uMoonBrightness;
  uniform float uCloudsSpeed;
  uniform float uCloudsAngleRad;

  varying vec3 vLocalDir;

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;

  vec3 toLinear(vec3 srgb) {
    return sRGBTransferEOTF(vec4(srgb,1.)).rgb;
  }

  // The photographic highlights already have a display shoulder. Rebuild
  // their scene values before adding sun and sky light, so the display
  // transform does not flatten the detail inside a moving cloud. Invert the
  // fitted ACES curve at the reference exposure, retaining some headroom
  // for the silver lining. Reflections see the very same radiance.
  vec3 cloudRadiance(vec3 c) {
    const mat3 toAP1 = mat3(.643038,.059269,.005962,
      .311187,.931436,.063929,.045775,.009295,.930118);
    const mat3 fromAP1 = mat3(1.764741,-.147028,-.036337,
      -.675778,1.160252,-.162436,-.088963,-.013224,1.198773);
    vec3 y=toAP1*c;
    vec3 over=max(y-.90,0.);
    y-=over*over*3.6;
    vec3 a=1.-.983729*y;
    vec3 b=.432951*y-.0245786;
    vec3 k=.238081*y+.000090537;
    vec3 x=.3125*(b+sqrt(b*b+4.*a*k))/a;
    return max(fromAP1*x,vec3(0.));
  }

  vec3 applyColorGrade(vec3 c) {
    if (uContrast == 1. && uSaturation == 1.) return c;
    vec3 s = sRGBTransferOETF(vec4(max(c, vec3(0.)),1.)).rgb;
    s = (s - 0.5) * uContrast + 0.5;
    float luma = dot(s, vec3(0.2126, 0.7152, 0.0722));
    s = mix(vec3(luma), s, uSaturation);
    return sRGBTransferEOTF(vec4(max(s,vec3(0.)),1.)).rgb;
  }

  uniform float uObscurity, uDetached, uLowSun, uPhaseSun, uAmber;
  vec3 proceduralDaySky(vec3 dir, vec3 sunDir) {
    float up = max(dir.y, 0.0);
    float sunElev = uPhaseSun;
    float dayT = smoothstep(-0.12, 0.30, sunElev);
    float warmth = (sunElev - 0.025) / 0.13;
    float goldenT = exp(-warmth * warmth);
    // Keep the warm band low. Only the sky around the solar azimuth
    // approaches orange, leaving blue overhead and across the horizon.
    float mu = max(dot(dir, sunDir), 0.0);
    float haze = clamp(uDaySkyHaze, 0.0, 1.0);
    vec3 blue = mix(vec3(0.132,0.233,0.389), vec3(0.076,0.204,0.60), dayT);
    vec3 horizon = mix(vec3(0.37,0.85,1.24), vec3(0.70,0.97,1.09), haze);
    vec3 amber = mix(vec3(0.96,0.84,0.60), vec3(1.65,0.36,0.09), mu*mu);
    horizon = mix(horizon, amber, goldenT);
    vec3 sky = mix(blue, horizon, exp(-up * (6.8 - haze * 2.0 + goldenT * 2.7)));
    float mie = pow(mu, 18.0) * (0.028 + haze * 0.075) + pow(mu, 170.0) * 0.65;
    sky += mix(vec3(1.0,0.38,0.08), vec3(1.0,0.9,0.74), dayT) * mie;
    // Warmth extends sideways from the sun along the dense, low horizon.
    // Preserve blue overhead and a quieter blue-violet anti-solar arc.
    float rim = exp(-up*5.4);
    float grazing = uAmber*rim*(.76+.24*dot(dir,sunDir));
    sky = mix(sky, mix(vec3(.68,.51,.26), vec3(1.1,.51,.21),mu),grazing*.57);
    sky *= mix(vec3(1.),vec3(.80,.75,.71),uAmber);
    return sky * mix(uDaySkyExposure,sqrt(uDaySkyExposure),dayT*.78);
  }

  ${atmosphereGLSL}
  ${displayGLSL}
  ${marineClouds}
  ${cloudDeckGLSL}

  #ifdef PAINTED_HORIZON
    // Exact linear clear-sky ramp authored under the painted cumulus skybox.
    // Measuring departure from this ramp isolates both sunlit and shadowed
    // cumulus banks (and distant silhouette peaks) in drifted plate space.
    vec3 paintedClearSky(float el) {
      if (el < 0.) return mix(vec3(.30,.62,.78), vec3(.66,.86,.93), clamp(el + 1., 0., 1.));
      if (el < 4.) return mix(vec3(.66,.86,.93), vec3(.50,.79,.93), el * .25);
      if (el < 10.) return mix(vec3(.50,.79,.93), vec3(.27,.62,.91), (el - 4.) / 6.);
      if (el < 24.) return mix(vec3(.27,.62,.91), vec3(.085,.37,.82), (el - 10.) / 14.);
      if (el < 50.) return mix(vec3(.085,.37,.82), vec3(.030,.20,.63), (el - 24.) / 26.);
      return mix(vec3(.030,.20,.63), vec3(.016,.125,.48), clamp((el - 50.) / 40., 0., 1.));
    }
  #endif

  void main() {
    #ifdef SKY_PROBE
      float az = (vLocalDir.x-.5)*TWO_PI;
      float el = vLocalDir.y*PI*.5;
      vec3 dir = vec3(sin(az)*cos(el),sin(el),-cos(az)*cos(el));
    #else
      vec3 dir = normalize(vLocalDir);
    #endif

    if (abs(uHorizonPitchRad) > 0.0001) {
      float cp = cos(uHorizonPitchRad);
      float sp = sin(uHorizonPitchRad);
      dir = normalize(vec3(dir.x, cp * dir.y - sp * dir.z, sp * dir.y + cp * dir.z));
    }

    float u = fract(0.5 + atan(dir.x, -dir.z) / TWO_PI);
    float v = clamp(0.5 + asin(clamp(dir.y, -1.0, 1.0)) / PI, 0.001, 0.999);
    vec2 uv = vec2(u, v);

    // The clean plate is on the 80 m calibration sphere. Its reference
    // eye sits above the centre. Sky masks are already in eye space.
    vec2 plateUV = uv;
    plateUV.y += asin(uContactEyeOffset * length(dir.xz)) / PI;
    #ifdef PAINTED_HORIZON
      // The low island and painted sea stay registered with the track.
      // Move only the cloud tier above it. Wind is periodic so the tiny
      // parallax shear at cloud base never accumulates into a streak.
      float airMask = smoothstep(.062,.16,dir.y);
      plateUV.x += airMask*(.008*sin(uTime*.014)+.003*sin(uTime*.031));
    #endif
    vec3 plate = texture2D(uPanoDay, plateUV).rgb;
    #ifdef PATCH_COUNT
      plate = patches(plate,plateUV);
    #endif
    vec3 dayCol = toLinear(plate) * uPanoramaGrade;
    vec3 baseCol = dayCol;

    if (uHasNightPano > 0.5 && uNightBlend > 0.001) {
      vec3 nightCol = toLinear(texture2D(uPanoNight, uv).rgb) * uNightGrade;
      baseCol = mix(dayCol, nightCol, uNightBlend);
    }

    if (uHasClouds > 0.5) {
      float cMask = texture2D(uCloudsMask, uv).r;
      // Keep cloud drift strictly above the horizon band so it never tears across terrain/cloud-sea edges
      float upperFeather = smoothstep(0.015, 0.095, dir.y);
      float driftWeight = cMask * upperFeather;
      if (driftWeight > 0.01) {
        vec3 cleanSky = toLinear(texture2D(uCloudsFill, uv).rgb) * uPanoramaGrade;
        float horizVel = cos(uCloudsAngleRad) * uCloudsSpeed * 0.0014;
        float phaseA = fract(uTime * 0.012);
        float phaseB = fract(phaseA + 0.5);
        float wB = abs(phaseA * 2.0 - 1.0);
        vec2 uvA = vec2(fract(uv.x + horizVel * (phaseA - 0.5) * 14.0), uv.y);
        vec2 uvB = vec2(fract(uv.x + horizVel * (phaseB - 0.5) * 14.0), uv.y);
        float mA = texture2D(uCloudsMask, uvA).r;
        float mB = texture2D(uCloudsMask, uvB).r;
        vec3 cA = toLinear(texture2D(uPanoDay, uvA).rgb) * uPanoramaGrade;
        vec3 cB = toLinear(texture2D(uPanoDay, uvB).rgb) * uPanoramaGrade;
        vec3 drifted = mix(mix(cleanSky, cA, mA), mix(cleanSky, cB, mB), wB);
        baseCol = mix(baseCol, drifted, driftWeight * 0.85);
      }
    }

    #ifdef PROFILE_HORIZON
      vec2 heightCode = texture2D(uSkyMask,vec2(uv.x,.5)).rg;
      float above = uv.y-dot(heightCode,vec2(256.,1.)/257.);
      float edgeWidth = max(.00004,.54*fwidth(above));
      float skyMask = smoothstep(-edgeWidth,edgeWidth,above);
    #else
      float skyMask = uHasSkyMask > 0.5 ? texture2D(uSkyMask, uv).r : 0.0;
    #endif
    #ifdef PAINTED_HORIZON
      // Separate illuminated & shadowed cumulus (plus distant coastal peaks)
      // from the analytic clear-sky wash so stars, sunset glow, and the solar
      // disc stay physically behind every cloud bank.
      vec3 linPlate = toLinear(plate);
      float elDeg = asin(clamp(dir.y, -1., 1.)) * (180. / PI);
      vec3 clearRef = paintedClearSky(elDeg);
      float plateDiff = max(abs(linPlate.r - clearRef.r),
        max(abs(linPlate.g - clearRef.g), abs(linPlate.b - clearRef.b)));
      float cloud = smoothstep(.026, .072, plateDiff) * smoothstep(.0, .008, dir.y);
      float upper = smoothstep(.008, .032, dir.y);
      skyMask = upper * (1. - cloud);
      float facing = max(0.,dot(dir,uSunDir));
      float setting = uAmber*(.34+.66*pow(facing,3.));
      float duskRim = exp(-abs(dir.y)*4.5);
      vec3 vapour = mix(vec3(.38,.114,.086),vec3(.75,.30,.067),facing);
      baseCol += setting*(.15+.82*duskRim)*vapour*(.5+.61*cloud);
      // Favour cool shadow and warm, grazing light on the cloud edges.
      baseCol *= mix(vec3(1.),vec3(1.16,.87,.82),setting*cloud);
    #endif
    // Only replace masked daytime pixels when sunPath.daySky is actually authored;
    // sunPath Views without daySky (e.g. underwater/graded panoramas) retain their graded panorama by day
    // and reveal procedural night sky only as uNightSkyVis rises.
    // Soft moonlight on cloud silhouettes above the skyline, preserving
    // the original foreground and transparent gaps in the sky mask.
    #ifdef PAINTED_HORIZON
    if (uNightSkyVis > .001 && dir.y > .014) {
      vec3 night = proceduralNightSky(dir,u);
      baseCol += uNightSkyVis*cloud*vec3(.013,.018,.031);
      baseCol = mix(baseCol,night,uNightSkyVis*skyMask);
    }
    #else
    if (uHasDaySky > .5 && uNightSkyVis > .05 && dir.y > .04) {
      vec3 scatter = vec3(.016,.027,.054) * (.58+.64*dayCol.b);
      baseCol += scatter * smoothstep(.04,.22,dir.y)*uNightSkyVis;
    }
    float skyReplace = uHasDaySky > 0.5 ? skyMask : (skyMask * uNightSkyVis);
    if (skyReplace > 0.005) {
      vec3 procSky = vec3(0.0);
      if (uHasDaySky > 0.5 && uDaySkyIntensity > 0.005) {
        procSky += proceduralDaySky(dir, normalize(uSunDir)) * uDaySkyIntensity;
      }
      if (uNightSkyVis > 0.005) {
        procSky += proceduralNightSky(dir, u) * uNightSkyVis;
      }
      baseCol = mix(baseCol, procSky, skyReplace);
    }
    #endif
    float cloudCover = 0.;
    #ifdef PAINTED_HORIZON
      cloudCover = cloud;
    #endif
    #ifdef CLOUD_STEPS
      baseCol=cloudBank(dir,baseCol,cloudCover);
    #endif

    if (uDetached>.5 && skyMask>.001 && dir.y>.0) {
      // Angular transport keeps the two eyes in register and the seam periodic.
      float wind = .000062*uTime*uCloudsSpeed;
      float shift = fract(wind);
      vec2 advected = vec2(fract(uv.x-shift),uv.y);
      cloudCover = texture2D(uSkyMask,advected).g * smoothstep(0.,.03,dir.y);
      if (cloudCover > .002) {
        vec3 clouds = toLinear(texture2D(uPanoDay,vec2(advected.x,plateUV.y)).rgb);
        // At grazing incidence, optical depth grows fastest below the cloud
        // bank. Direct light still catches the crowns above the blue shade.
        float direct = smoothstep(.24,.9,uPanoramaGrade.g)*(1.-.84*uStorm);
        vec3 lit = mix(clouds*(1.+.5*uDaySkyIntensity),cloudRadiance(clouds),direct)*uPanoramaGrade;
        float thickness = 1.-smoothstep(.006,.53,dir.y);
        lit *= mix(vec3(1.),mix(vec3(1.03,.72,.54),vec3(1.05,.53,.29),thickness),uAmber);
        lit += uNightSkyVis*vec3(.012,.023,.052)*(.36+.8*clouds.b);
        float veil = (1.-.7*uNightSkyVis)*(1.-.45*uStorm);
        baseCol = mix(baseCol,lit,cloudCover*veil*skyMask);
      }
    }
    #ifdef MARINE_CLOUDS
      if(skyMask>.001) {
        vec4 coastalSky = fairWeather(dir);
        cloudCover = max(cloudCover,coastalSky.a*skyMask);
        baseCol = mix(baseCol,coastalSky.rgb,coastalSky.a*skyMask);
      }
    #endif
    if (uAmber>.0001) {
      // Snow receives light from the horizon on both sides of the valley.
      // Avoid a white, cold opposing ridge as the sun clears the summit.
      float luminance = dot(baseCol,vec3(.2126,.7152,.0722));
      float bright = smoothstep(.012,.32,luminance);
      vec3 warmth = mix(vec3(.98,.85,.81),vec3(1.09,.66,.48),bright);
      baseCol *= mix(vec3(1.),warmth,uAmber*(1.-skyMask));
      // Path radiance fills distant crevices even when the peak is in
      // direct sun. Apply to the land plate before adding the sky veil.
      baseCol += uAmber*(1.-skyMask)*vec3(.023,.018,.008)*(.64+.36*bright);
    }
    if (uLowSun>.0001) {
      // Two angular scales: a broad atmospheric veil, and forward
      // scattering at the silver lining of an optically thin cloud.
      float cone = max(0.,dot(uSunDir,dir));
      float scatter = pow(cone,5.);
      float aureole = pow(cone,49.);
      float warm = uLowSun*scatter;
      float luma = dot(baseCol,vec3(.2126,.7152,.0722));
      float high = smoothstep(0.,1.,luma);
      vec3 alpenglow = mix(vec3(.82,.68,.72),vec3(1.16,.87,.57),high);
      baseCol *= mix(vec3(1.),mix(alpenglow,vec3(.95,.67,.51),skyMask),warm);
      float veil = smoothstep(-.23,.05,dir.y);
      baseCol += uLowSun*veil*(vec3(.21,.078,.031)*scatter+
        vec3(.63,.204,.033)*aureole)*mix(.24,1.,skyMask);
      baseCol += vec3(1.53,.49,.11)*uLowSun*aureole*cloudCover*(1.-cloudCover);
    }
    if (uHasSunDisc > .5 && uSunDir.y > -.04) {
      float terrainVis = uDetached > .5 ? skyMask :
        uHasSunMask > .5 ? texture2D(uSunMask, uv).r : skyMask;
      #ifdef PAINTED_HORIZON
        terrainVis = smoothstep(.002, .018, dir.y);
      #endif
      float cloudOcc = cloudCover;
      #ifdef MARINE_CLOUDS
        // MarineClouds caps its alpha at 0.93; normalize so dense cumulus
        // cores reach full optical depth for the sharp solar disc.
        cloudOcc = max(cloudOcc, min(1., cloudCover / .88));
      #endif
      float discCloud = 1. - smoothstep(.10, .62, cloudOcc);
      float glowCloud = 1. - .80 * smoothstep(.04, .92, cloudOcc);
      float discStorm = 1. - smoothstep(.06, .36, uStorm);
      float glowStorm = 1. - .82 * smoothstep(.08, .72, uStorm);
      float discTrans = terrainVis * discCloud * discStorm;
      float glowTrans = terrainVis * glowCloud * glowStorm;
      baseCol = solarDisc(baseCol, dir, discTrans, glowTrans);
    }
    // On a voyage the sky is painted right down to the horizon and has
    // no separate mask. A rain ceiling should also shade those clouds.
    float envelope = uPainted>.5 ? .99*smoothstep(.03,.23,dir.y) : skyMask;
    // The umbra covers the zenith, while the horizon in every direction
    // is still lit beyond its edge. It must survive the day/night crossfade.
    if (uSolar>.5 && uObscurity>.87) {
      float altitude=max(dir.y,0.);
      float rim=smoothstep(.87,1.,uObscurity)*smoothstep(-.12,.0,dir.y);
      vec3 penumbra=vec3(.33,.119,.032)*exp(-altitude*11.)+
        vec3(.038,.065,.084)*exp(-altitude*5.9);
      baseCol+=rim*penumbra*envelope*(1.-.51*cloudCover);
    }
    #ifdef SURVEYED_SEA
      // Continue the grazing reflection from the last animated swell
      // to the horizon on the distant plate. The night grade on the
      // photographic sea alone would leave a black band at higher seats.
      float offshore=smoothstep(.02,.31,dot(dir.xz,uSeaward));
      float throughMist=smoothstep(-.165,-.063,dir.y)*(1.-smoothstep(.0,.009,dir.y));
      vec3 moonHaze=mix(vec3(.015,.029,.056),vec3(.017,.033,.064),
                        smoothstep(.001,.036,-dir.y))*uNightSkyVis;
      baseCol=mix(baseCol,max(baseCol,moonHaze),offshore*throughMist);
    #endif
    baseCol = weatherSky(baseCol,dir,envelope,plate);

    baseCol *= uSkyGain;
    baseCol = applyColorGrade(baseCol);

    #ifndef PAINTED_HORIZON
    if (uHasDaySky>.5) {
      // The panorama is a graded SDR plate. A second contrast curve on
      // a distant, glaciated slope closes up the blue channels of rock.
      float daylight = (1.-skyMask)*uDaySkyIntensity*(1.-uStorm)*(1.-uAmber*.72);
      float luma = dot(baseCol,vec3(.213,.715,.072));
      float whites = smoothstep(.39,.88,luma);
      float shadow = (1.-smoothstep(.044,.34,luma));
      vec3 high = mix(baseCol,vec3(luma),.17+.16*whites)*(.99+.62*whites);
      vec3 airlight = vec3(.016,.015,.026) * shadow;
      baseCol = mix(baseCol,high+airlight,daylight);
    }
    #endif
    if (uPainted>.5) {
      // The mural starts beyond the last moving island.
      float damp = uStorm * (.76-.59*smoothstep(.0,.38,abs(dir.y)));
      vec3 veil = mix(vec3(.214,.29,.386),vec3(.36,.42,.49),uSnow);
      baseCol = mix(baseCol,veil*mix(vec3(1.),uPanoramaGrade,uNightSkyVis),damp);
      // Authored SDR cloud whites use the same transfer as the prelit coast.
      baseCol.g *= 1.-.105*max(0.,1.-baseCol.r);
      baseCol = mix(baseCol,vec3(dot(baseCol,vec3(.213,.715,.072))),.08);
    }
    if (uFireworks>.5 && dir.y>0. && dir.z<0.) {
      float horizon=uPainted>.5 ? smoothstep(.0,.025,dir.y) : skyMask;
      baseCol+=horizon*firelight(dir);
    }
    #ifdef SKY_PROBE
      // Power encoding in RGBA8 keeps the moonlit water out of the first
      // few code values on devices without half-float render targets.
      gl_FragColor = vec4(sqrt(clamp(baseCol*.4,0.,1.)),1.);
      return;
    #endif
    gl_FragColor = vec4(baseCol, 1.0);
    // Bounded, display-referred video regions and their photographic
    // surroundings share a transfer curve. Applying ACES a second time
    // to SDR footage crushes shadow detail, especially inside grottos.
    #ifndef PATCH_COUNT
    if (uPainted < .5) {
      #include <tonemapping_fragment>
    }
    #endif
    #include <colorspace_fragment>
  }
`;

const CELESTIAL_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CELESTIAL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uDayTex;
  uniform sampler2D uNightTex;
  uniform float uHasNight;
  uniform float uNightGain;
  uniform vec3 uSunDir;
  uniform vec3 uAtmoColor;
  uniform float uAtmoStrength;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float ndotl = dot(N, L);
    float dayTerm = smoothstep(-0.14, 0.18, ndotl);
    float diffuse = max(ndotl, 0.0);

    vec3 dayCol = toLinear(texture2D(uDayTex, vUv).rgb) * (0.018 + pow(diffuse, 0.85) * 1.55);
    vec3 col = dayCol;

    if (uHasNight > 0.5) {
      vec3 nightCol = toLinear(texture2D(uNightTex, vUv).rgb) * uNightGain * 1.35;
      col += nightCol * (1.0 - dayTerm);
    }

    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.1);
    float atmoLit = smoothstep(-0.22, 0.35, ndotl);
    col += uAtmoColor * rim * uAtmoStrength * (0.12 + 1.45 * atmoLit);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const CLOUD_SHELL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uCloudTex;
  uniform vec3 uSunDir;
  varying vec2 vUv;
  varying vec3 vWorldNormal;

  void main() {
    vec4 tex = texture2D(uCloudTex, vUv);
    float luma = max(tex.r, max(tex.g, tex.b));
    float alpha = (tex.a < 0.995 ? tex.a : luma) * 0.92;
    if (alpha < 0.015) discard;
    vec3 N = normalize(vWorldNormal);
    float ndotl = dot(N, normalize(uSunDir));
    float lit = smoothstep(-0.18, 0.25, ndotl) * max(ndotl, 0.12);
    vec3 cloudAlb = mix(vec3(0.95, 0.97, 1.0), pow(max(tex.rgb, vec3(0.0)), vec3(2.2)), step(tex.a, 0.995));
    vec3 col = cloudAlb * (0.012 + lit * 1.35);
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface StagedView {
  ridge?: Float32Array;
  ground?: GroundFit;
  coasts?: ReturnType<typeof coastParallax>[];
  reflection?: SkyReflection;
  orbit?: Awaited<ReturnType<typeof loadOrbit>>;
  aurora?: Aurora;
  display?: Pyrotechnics;
  floatTargets?: boolean;
  compact: boolean;
  view: ViewManifest;
  viewYaw: number;
  sunsetAzimuth: number;
  viewGroundY: number;
  field?: Awaited<ReturnType<typeof loadMotionField>>;
  skyStageGroup: THREE.Group;
  worldStageGroup: THREE.Group;
  skyMat: THREE.ShaderMaterial;
  textures: THREE.Texture[];
  activeEnvPano: THREE.Texture;
  iblTexture: THREE.Texture | null;
  sunState: EvaluatedSunState | null;
  celestialBody: THREE.Mesh | null;
  celestialClouds: THREE.Mesh | null;
  celestialRotSpeed: number;
  celestialCloudDrift: number;
  midgroundMixer: THREE.AnimationMixer | null;
  route: RouteScenery | null;
  motion?: PanoramaMotion;
  landscape?: LandscapeMotion;
  groves?: ReturnType<typeof distantGroves>;
  ranges?: ReturnType<typeof terrainRange>;
  sward?: ReturnType<typeof plantSward>;
  waterInstances: WaterInstance[];
  firefliesPoints: THREE.Points | null;
  pointLightsGroup: THREE.Points | null;
  upgrade8kUrl: string | null;
  dispose: () => void;
}

export class SkyViewRenderer {
  public readonly skyGroup = new THREE.Group();
  public readonly worldGroup = new THREE.Group();

  private active: StagedView | null = null;
  private swimTime = 0;
  private readonly fallbackBlackTex: THREE.DataTexture;
  private upgradeGen = 0;
  private readonly art = new SkyArt();

  constructor() {
    this.skyGroup.name = 'LocusViewSkyGroup';
    this.worldGroup.name = 'LocusViewWorldGroup';
    this.fallbackBlackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.fallbackBlackTex.needsUpdate = true;
  }

  /**
   * Prepares a full View off-scene into an isolated StagedView without clearing the active View.
   */
  public async prepare(
    view: ViewManifest,
    room: RoomManifest,
    options: {
      sharedSky?: SkyMaps;
      air?: Atmosphere;
      floatTargets?: boolean;
      maxTextureSize: number;
      maxAnisotropy: number;
      isMobileOrXR: boolean;
      sunHour: number | null;
      openModel?: OpenModel;
      fieldTransfer?: FieldTransfer;
      isCancelled?: () => boolean;
    },
  ): Promise<StagedView> {
    const viewYaw = computeViewRootYawRadians(room, view);
    const viewGroundY = computeViewGroundY(room);
    const sunsetAzimuth = options.air?.sunsetAzimuth ?? roomSunsetAzimuth(room,view);
    const ground = new GroundFit(room, viewGroundY);
    const coasts: ReturnType<typeof coastParallax>[] = [];

    const skyStageGroup = new THREE.Group();
    skyStageGroup.name = `ViewSkyStage_${view.id}`;
    const worldStageGroup = new THREE.Group();
    worldStageGroup.name = `ViewWorldStage_${view.id}`;

    const textures: THREE.Texture[] = [];
    const waterInstances: WaterInstance[] = [];
    let iblTexture: THREE.Texture | null = null;
    let route: RouteScenery | null = null;
    let motion: PanoramaMotion | undefined;
    let reflection: SkyReflection | undefined;
    let aurora: Aurora | undefined;
    let midgroundMixer: THREE.AnimationMixer | null = null;

    let groves: StagedView['groves'];
    const cleanupPartial = () => {
      groves?.dispose();
      ground.dispose();
      motion?.dispose();
      route?.dispose();
      reflection?.dispose();
      aurora?.dispose();
      if (midgroundMixer) {
        midgroundMixer.stopAllAction();
        midgroundMixer = null;
      }
      for (const w of waterInstances) {
        worldStageGroup.remove(w.mesh);
        w.dispose();
      }
      waterInstances.length = 0;
      disposeObject3D(skyStageGroup, this.art.retained);
      disposeObject3D(worldStageGroup);
      for (const t of textures) t.dispose();
      textures.length = 0;
      if (iblTexture) {
        iblTexture.dispose();
        iblTexture = null;
      }
    };

    try {
      const contactSrcUrl = view.water?.regions?.[0]?.contactCalibration?.sourcePanoramaUrl;
      const basePanoPath = view.celestial?.backgroundPanoramaUrl ?? contactSrcUrl ?? view.panorama.url;

      // Load the surveys up front for night links, including eclipses. A
      // daytime visit should not compete with four megabytes of star maps.
      const sp = view.environment.sunPath;
      const air = options.air ?? originalAir;
      const daylight = sp && air.sky === 'original' &&
        evaluateSunPath(sp, options.sunHour ?? sp.startHour ?? 9, air.arc).elevationDegrees > 18;
      this.art.prepare(Boolean(view.sky && !daylight), options.sharedSky);
      const [plate, orbitData, horizon] = await Promise.allSettled([
        loadSkyPlate(basePanoPath, 'preview'),
        view.blackHole ? loadOrbit(view.blackHole, !!options.isMobileOrXR, textures) : undefined,
        view.sky?.skylineUrl ? fetch(cdnUrl(view.sky.skylineUrl)).then(response=>{
          if (!response.ok) throw new Error('Could not load skyline');
          return response.arrayBuffer();
        }) : undefined,
      ]);
      if (plate.status === 'rejected') throw plate.reason;
      const panoDay = plate.value;
      textures.push(panoDay);
      if (orbitData.status === 'rejected') throw orbitData.reason;
      const orbit = orbitData.value;
      if (orbit) filterStarfield(panoDay);
      if (horizon.status === 'rejected') throw horizon.reason;
      const profile = horizon.value ? reliefProfile(new Uint8Array(horizon.value), options.maxTextureSize) : null;
      if (profile) textures.push(profile.texture);
      if (options.isCancelled?.()) {
        throw new Error('Cancelled');
      }

      const [panoNight, skyMask, sunMask, cloudsMask, cloudsFill, loadedIbl] = await Promise.all([
        view.environment.sunPath?.panoramaBlend?.url
          ? loadTexture(view.environment.sunPath.panoramaBlend.url, { srgb: false, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
        view.sky?.maskUrl
          ? loadTexture(view.sky.maskUrl, { srgb: false, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
        view.environment.sunPath?.disc?.skyMaskUrl
          ? loadTexture(view.environment.sunPath.disc.skyMaskUrl, { srgb: false, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
        view.clouds?.maskUrl
          ? loadTexture(view.clouds.maskUrl, { srgb: false, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
        view.clouds?.fillUrl
          ? loadTexture(view.clouds.fillUrl, { srgb: false, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
        view.environment.iblUrl
          ? loadTexture(view.environment.iblUrl, { srgb: true, mipmaps: false }).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (options.isCancelled?.()) {
        [panoNight, skyMask, sunMask, cloudsMask, cloudsFill, loadedIbl].forEach((t) => t?.dispose());
        throw new Error('Cancelled');
      }

      for (const t of [panoNight, skyMask, sunMask, cloudsMask, cloudsFill]) {
        if (t) textures.push(t);
      }
      // A slow night survey should not delay entering the room.
      // If late, warm() installs them together after commit.
      const art = this.art.available;
      iblTexture = loadedIbl ?? lightingFromPanorama(panoDay);
      const split = skyMask && view.environment.sunPath?.daySky
        ? splitSkyTexture(skyMask,!cloudsMask) : null;
      const layers = split?.layers, ridge=profile?.ridge ?? split?.ridge;
      if (layers) textures.push(layers);

      // Support full Locus skyRadiusMeters up to 1600m cleanly
      const radius = Math.min(1600, Math.max(180, view.skyRadiusMeters || 500));
      const skyGeo = new THREE.SphereGeometry(radius, 64, 40);
      const paletteMap: Record<string, number> = { classic: 0, storm: 1, 'low-latitude': 2 };

      const contact = view.water?.regions.find(r => r.contactCalibration?.landMeshUrl)?.contactCalibration;
      const skyMat = new THREE.ShaderMaterial({
        defines: view.sky?.paintedHorizon ? { PAINTED_HORIZON: 1 } : {},
        vertexShader: SKY_VERT,
        fragmentShader: orbit ? orbitFragment : SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uNoise: { value: this.art.noise },
          uSurvey: { value: art?.survey ? 1 : 0 },
          uNightDetail: { value: art ? 1 : 0 },
          uMilkyMap: { value: art?.galaxy ?? this.art.noise },
          uStars: { value: art?.stars ?? this.art.noise },
          uLuna: { value: art?.moon ?? this.art.noise },
          uDiscDetail: { value: this.art.noise },
          uFireworks: { value: 0 },
          uTerrainMix: { value: 0 },
          uGalaxy: { value: new THREE.Matrix3() },
          uSidereal: { value: 0 },
          uSolar: { value: 0 },
          uLunar: { value: 0 },
          uTransit: { value: 0 },
          uObscurity: { value: 0 },
          uLowSun: { value: 0 },
          uPhaseSun: { value: 1 },
          uAmber: { value: 0 },
          uPhase: { value: 1 },
          uStorm: { value: 0 },
          uSnow: { value: 0 },
          uArcHeight: { value: new THREE.Vector3(0,1,2).set(
            ...([0,1,2].map(i => THREE.MathUtils.degToRad(view.sky?.aurora?.arcs?.[i]?.elevationDegrees ?? [29,14,56][i])) as Vec3)
          ) },
          uArcBrightness: { value: [0,1,2].map(i => view.sky?.aurora?.arcs?.[i]?.brightness ?? [1.05,.67,.34][i]) },
          uPanoDay: { value: panoDay },
          uContactEyeOffset: { value: contact
            ? ((contact.referenceEyeHeightMeters ?? 0) - (contact.referenceSkyCenterMeters?.[1] ?? 0)) / 80
            : 0 },
          uPanoNight: { value: panoNight ?? this.fallbackBlackTex },
          uHasNightPano: { value: panoNight ? 1.0 : 0.0 },
          uDetached: { value: layers ? 1 : 0 },
          uSkyMask: { value: profile?.texture ?? layers ?? skyMask ?? this.fallbackBlackTex },
          uHasSkyMask: { value: skyMask ? 1.0 : 0.0 },
          uSunMask: { value: sunMask ?? this.fallbackBlackTex },
          uHasSunMask: { value: sunMask ? 1.0 : 0.0 },
          uCloudsMask: { value: cloudsMask ?? this.fallbackBlackTex },
          uCloudsFill: { value: cloudsFill ?? this.fallbackBlackTex },
          uHasClouds: { value: cloudsMask && cloudsFill ? 1.0 : 0.0 },

          uTime: { value: 0 },
          uPainted: { value: 0 },
          uSkyGain: { value: Math.pow(2, view.environment.skyGainEV ?? 0) },
          uContrast: { value: view.environment.colorGrade?.contrast ?? 1.0 },
          uSaturation: { value: view.environment.colorGrade?.saturation ?? 1.0 },
          uHorizonPitchRad: { value: ((view.environment.horizonPitchDegrees ?? 0) * Math.PI) / 180 },

          uPanoramaGrade: { value: new THREE.Vector3(1, 1, 1) },
          uNightGrade: { value: new THREE.Vector3(...(view.environment.sunPath?.panoramaBlend?.nightGrade ?? [1, 1, 1])) },
          uNightBlend: { value: 0 },
          uNightSkyVis: { value: view.sky && !view.environment.sunPath ? 1.0 : 0.0 },
          uHasDaySky: { value: view.environment.sunPath?.daySky ? 1.0 : 0.0 },
          uDaySkyIntensity: { value: 0 },
          uDaySkyHaze: { value: view.environment.sunPath?.daySky?.haze ?? 0.3 },
          uDaySkyExposure: { value: view.environment.sunPath?.daySky?.exposure ?? 1.0 },

          uHasSunDisc: { value: view.environment.sunPath?.disc ? 1.0 : 0.0 },
          uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
          uSunDiscRad: { value: (((view.environment.sunPath?.disc?.angularSizeDegrees ?? 0.55) * 0.5) * Math.PI) / 180 },
          uSunDiscIntensity: { value: view.environment.sunPath?.disc?.intensity ?? 1.0 },

          uHasStars: { value: view.sky ? 1.0 : 0.0 },
          uStarBrightness: { value: view.sky?.stars?.brightness ?? 1.0 },
          uStarTwinkle: { value: view.sky?.stars?.twinkle ?? 0.8 },
          uMilkyWayBrightness: { value: view.sky?.stars?.milkyWay ? (view.sky.stars.milkyWay.brightness ?? 1.0) : 0.3 },
          uHasAurora: { value: view.sky?.aurora ? 1.0 : 0.0 },
          uAuroraIntensity: { value: view.sky?.aurora?.intensity ?? 1.0 },
          uAuroraNorthRad: { value: ((view.sky?.aurora?.northAzimuthDegrees ?? 0) * Math.PI) / 180 },
          uAuroraPalette: { value: paletteMap[view.sky?.aurora?.palette ?? 'classic'] ?? 0 },
          uHasMoon: { value: view.sky?.moon ? 1.0 : 0.0 },
          uLunarRadiance: { value: new THREE.Vector3() },
          uWorldMoon: { value: new THREE.Vector3(0,-1,0) },
          uMoonDir: {
            value: new THREE.Vector3(
              ...azElToDirection(view.sky?.moon?.azimuthDegrees ?? 30, view.sky?.moon?.elevationDegrees ?? 28),
            ),
          },
          uMoonRad: {
            value:
              (((view.sky?.moon?.drawnDiameterDegrees ?? 0.55 * (view.sky?.moon?.sizeScale ?? 2.2)) * 0.5) * Math.PI) /
              180,
          },
          uMoonBrightness: { value: view.sky?.moon?.brightness ?? 1.0 },
          uCloudsSpeed: { value: view.clouds?.windMetersPerSecond ?? 3.0 },
          uCloudsAngleRad: { value: ((view.clouds?.windTowardDegrees ?? 0) * Math.PI) / 180 },
          ...orbit?.uniforms,
        },
      });

      const skyMesh = new THREE.Mesh(skyGeo, skyMat);
      skyMesh.name = 'LocusSkyDome';
      // Late-opaque renderOrder: drawn AFTER opaque Room walls/floors (Adreno Early-Z / LRZ), BEFORE transparent glass/water
      skyMesh.renderOrder = 100;
      skyMesh.frustumCulled = false;
      if (view.shore?.bed) {
        const axis=THREE.MathUtils.degToRad(view.shore.frame?.yawDegrees??0);
        skyMat.defines.SURVEYED_SEA=1;
        skyMat.uniforms.uSeaward={value:new THREE.Vector2(Math.sin(axis),-Math.cos(axis))};
      }
      if (profile) skyMat.defines.PROFILE_HORIZON=1;
      if (view.weatherCloudsDefaultVisible && !view.clouds && !view.cloudSea) {
        skyMat.defines.MARINE_CLOUDS = 1;
      }
      if (options.isMobileOrXR && !cloudsMask && options.maxTextureSize>=2048) {
        skyMat.defines.PACKED_WEATHER=1;
      }
      if (view.cloudSea) addCloudDeck(view.cloudSea,skyMat,viewYaw,viewGroundY,textures);
      skyStageGroup.add(skyMesh);

      const sunState = this.applySunToMat(view, skyMat, waterInstances, viewYaw, options.sunHour, ridge, sunsetAzimuth, air);

      // 3D Celestial Body
      let celestialBody: THREE.Mesh | null = null;
      let celestialClouds: THREE.Mesh | null = null;
      let celestialRotSpeed = 0;
      let celestialCloudDrift = 1.0;

      if (view.celestial?.dayTextureUrl) {
        const celResult = await this.buildCelestialInto(view, viewYaw, skyStageGroup, textures, options.isCancelled);
        if (celResult) {
          celestialBody = celResult.body;
          celestialClouds = celResult.clouds;
          celestialRotSpeed = celResult.rotSpeed;
          celestialCloudDrift = celResult.cloudDrift;
        }
      }

      // 3D Midground GLB
      let landscape: LandscapeMotion | undefined;
      let ranges: StagedView['ranges'];
      let sward: StagedView['sward'];
      let coast: ReturnType<typeof shadeTidalLandscape> | undefined;

      if (view.midground?.glbUrl) {
        const mgResult = await this.buildMidgroundInto(
          view,
          room,
          ground,
          viewYaw,
          viewGroundY,
          worldStageGroup,
          skyStageGroup,
          skyMat,
          textures,
          options.isMobileOrXR,
          options.maxTextureSize,
          options.maxAnisotropy,
          options.isCancelled,
          options.openModel,
        );
        if (mgResult) {
          midgroundMixer = mgResult.mixer;
          route = mgResult.route;
          route?.bindLight(iblTexture,viewYaw,room.lighting.headlamp);
          if (route) skyMat.uniforms.uPainted.value = 1;
          landscape = mgResult.landscape;
          groves = mgResult.groves;
          ranges = mgResult.ranges;
          sward = mgResult.sward;
          coast = mgResult.coast;
        }
      }

      if (view.shore) {
        const surf = await createShore(view.shore, viewYaw, ground.water, false, options.isMobileOrXR);
        waterInstances.push(surf);
        if (coast) {
          surf.material.defines.COAST_RELIEF = 1;
          if (coast.cliffs) {
            textures.push(coast.cliffs);
            surf.material.defines.CLIFF_PROFILE = 1;
            surf.material.uniforms.uCliffProfile = {value:coast.cliffs};
          }
          Object.assign(surf.material.uniforms,{
            uCoast: {value:coast.map},
            uCoastSpan: {value:coast.span},
            uCoastFloor: {value:viewGroundY},
          });
        }
        if (options.isCancelled?.()) throw new Error('Cancelled');
        worldStageGroup.add(surf.mesh);
        const light = view.shore.light;
        if (light.follow === 'moon' && view.sky?.moon) {
          const moon = view.sky.moon;
          const dir = azElToDirection(moon.azimuthDegrees ?? 30, moon.elevationDegrees ?? 28);
          surf.material.uniforms.uSunDir.value.set(...rotateYawY(dir, viewYaw));
          surf.material.uniforms.uSunColor.value.multiplyScalar(moon.brightness ?? 1);
        } else if (light.follow === 'sun') {
          this.applySunToMat(view, skyMat, waterInstances, viewYaw, options.sunHour, ridge, sunsetAzimuth, air);
        }
      }

      // View Water regions (uSunDir must be in world space matching WATER_FRAG's world-space V/N!)
      if (view.water?.regions?.length) {
        const direct = view.environment.directSun;
        const localSunDir: Vec3 = sunState
          ? sunState.directionToSun
          : direct?.enabled
            ? azElToDirection(direct.azimuthDegrees ?? 45, direct.elevationDegrees ?? 25)
            : [0.3, 0.5, -0.8];
        const worldSunDir = rotateYawY(localSunDir, viewYaw);
        const sunColor: Vec3 = sunState ? sunState.sunLightColor : [1.0, 0.95, 0.85];
        const skyGainScale = Math.pow(2, view.environment.skyGainEV ?? 0);
        const rawTint: Vec3 = sunState ? sunState.panoramaGrade : [1, 1, 1];
        const skyTint: Vec3 = [rawTint[0] * skyGainScale, rawTint[1] * skyGainScale, rawTint[2] * skyGainScale];
        for (const reg of view.water.regions) {
          const plate = reg.contactCalibration?.reflectionPanoramaUrl;
          const reflection = plate
            ? await loadTexture(plate, { srgb: false, mipmaps: true, flipY: true })
            : panoDay;
          if (reflection !== panoDay) textures.push(reflection);
          const inst = await createWaterRegion(reg, {
            small:options.isMobileOrXR,
            envPano: reflection,
            envYaw: -viewYaw,
            sunDir: worldSunDir,
            sunColor,
            skyTint,
            cut: needsWaterCutout(room.bounds.min[1], viewGroundY, reg) ? ground.water : null,
            renderOrder: 1,
          });
          if (options.isCancelled?.()) {
            inst.dispose();
            throw new Error('Cancelled');
          }
          worldStageGroup.add(inst.mesh);
          const first=waterInstances.length;
          waterInstances.push(inst);
          const shore = reg.contactCalibration;
          if (shore?.waterCoverageUrl && reg.blend?.horizonSkirt) {
            inst.variant = 'lagoon';
            const sandbar = await createSandbar(viewYaw,ground.water);
            // Both coastal modes meet the same offshore sea.
            const offshore = seaSlope();
            offshore.anisotropy = 4;
            textures.push(offshore);
            inst.material.uniforms.uSwells = { value: offshore };
            sandbar.material.uniforms.uSwells = { value: offshore };
            sandbar.variant = 'surf';
            sandbar.mesh.visible = false;
            waterInstances.push(sandbar);
            worldStageGroup.add(sandbar.mesh);
          }
          if (shore?.landMeshUrl && shore.landTextureUrl) {
            // The baked atlas was authored together with the land cutout.
            // Let the opaque shore occlude the water, including from side seats.
            const land = (await sharedGltfLoader.loadAsync(cdnUrl(shore.landMeshUrl))).scene;
            worldStageGroup.add(land);
            land.position.copy(inst.mesh.position);
            land.rotation.y = -THREE.MathUtils.degToRad(shore.referenceYawDegrees ?? 0);
            const atlas = await loadTexture(shore.landTextureUrl, { flipY: false, anisotropy: options.maxAnisotropy });
            const material = new THREE.MeshBasicMaterial({
              map: atlas, side: THREE.DoubleSide, transparent: true, forceSinglePass: true,
            });
            material.onBeforeCompile = (shader) => {
              shader.uniforms.uShoreGrade = inst.material.uniforms.uSkyTint;
              shader.uniforms.uShoreMoon = inst.material.uniforms.uMoonLight;
              shader.uniforms.uShoreTime = inst.material.uniforms.uTime;
              shader.uniforms.uBreeze = inst.material.uniforms.uStorm;
              shader.uniforms.uScrub = {value: beach?.crown ?? null};
              shader.vertexShader = 'uniform float uShoreTime, uBreeze; varying vec3 vForeshore;\n' + shader.vertexShader.replace(
                '#include <begin_vertex>', `
                  #include <begin_vertex>
                  // Calibration proxies end at mean sea level. Bury just
                  // the toe so a passing trough cannot expose a sheer edge.
                  transformed.y -= .22*(1.-smoothstep(-.018,.15,position.y));
                  vForeshore = transformed;
                  // Flex only high crowns. Derive the phase from the ground
                  // position to keep a trunk and its leaves in step.
                  float tall=smoothstep(1.6,6.2,position.y);
                  float swish=.69*position.x+.51*position.z;
                  float gust=sin(swish*.23+uShoreTime*1.74)+.41*sin(swish-uShoreTime*2.43);
                  transformed.xz+=vec2(.052,-.025)*gust*tall*(1.+1.14*uBreeze);
                  transformed.y+=.017*tall*sin(uShoreTime*3.5+swish*1.26);
                `);
              shader.fragmentShader = `
                uniform vec3 uShoreGrade, uShoreMoon;
                uniform float uShoreTime, uBreeze;
                uniform highp sampler3D uScrub;
                varying vec3 vForeshore;
              ` + shader.fragmentShader.replace('#include <map_fragment>', `
                #include <map_fragment>
                vec2 p = vForeshore.xz;
                float fleck = texture(uScrub,vForeshore*.28).r-.5;
                float fleck2 = texture(uScrub,vForeshore*.048).r-.5;
                float roll = sin(p.x*.8+p.y*1.67-uShoreTime*.82);
                float wash = vForeshore.y - .036*roll-.035*fleck-.048*fleck2;
                float wet = 1.-smoothstep(.02,.32,wash);
                // Photo detail on shallow slopes is highly anisotropic.
                // Blend in the fine scale of the rear sand and let a
                // broken edge of wash follow the moving contact.
                float chalk = smoothstep(.16,.49,diffuseColor.g) * (1.-smoothstep(.37,.99,wash));
                vec3 sand = vec3(.658,.615,.558)*(1.+.18*fleck+.14*fleck2);
                diffuseColor.rgb=mix(diffuseColor.rgb,sand,.64*chalk);
                vec3 moonlit = vec3(.004,.009,.019)+uShoreMoon*vec3(.046,.052,.064);
                vec3 ambient = max(uShoreGrade,moonlit);
                // The sunlit plate includes direct shadows on the quartz.
                // Under a broad sky, recover the sand from its blue response
                // and keep the dark contact under roots and stones.
                float diffuseSky=max(smoothstep(.09,.88,uBreeze),1.-smoothstep(.02,.36,uShoreGrade.g));
                if (diffuseSky>.001) {
                  float beach=smoothstep(.052,.17,diffuseColor.b);
                  vec3 quartz=sand*vec3(.60,.68,.78)+.14*diffuseColor.rgb;
                  vec3 brush=diffuseColor.rgb*vec3(.44,.56,.61)+vec3(.005,.011,.011);
                  diffuseColor.rgb=mix(diffuseColor.rgb,mix(brush,quartz,beach),diffuseSky);
                }
                diffuseColor.rgb *= mix(vec3(1.),vec3(.47,.60,.68),wet);
                diffuseColor.rgb+=vec3(.22,.25,.27)*chalk*smoothstep(.08,.46,fleck+roll*.41)*
                  (1.-smoothstep(.004,.044,abs(wash-.085)));
                diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.018,.145,.182),
                  .85*(1.-smoothstep(-.46,-.025,vForeshore.y)));
                float surf = smoothstep(-.075,.115,wash);
                diffuseColor.rgb *= ambient;
                diffuseColor.a *= surf;
                if(diffuseColor.a<.004) discard;
              `);
            };
            let survey: ReturnType<typeof gradeCoast>;
            let strand: ReturnType<typeof islandColumns>;
            land.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                survey = gradeCoast(obj.geometry, shore.referenceEyeHeightMeters);
                if (survey) strand = islandColumns(obj.geometry, survey.toe);
                obj.material.dispose();
                obj.material = material;
                // Blend the shallow intertidal edge against the actual
                // sea instead of exposing the faceted proxy bottom.
                obj.renderOrder = 1.25;
              }
            });
            const follow=coastParallax(land,viewYaw);
            const beach=survey && buildBackshore(survey,inst.material,options.isMobileOrXR);
            if (beach) {
              land.add(beach.mesh);
              const {map,uv}=beach.shelf;
              textures.push(map,beach.crown);
              if (strand) {
                textures.push(strand.columns);
                inst.material.defines.ISLAND_REFLECTION=1;
                Object.assign(inst.material.uniforms,{
                  uIslandAtlas: {value:atlas}, uIslandProfile: {value:strand.columns},
                  uCrownRadius: {value:strand.radius}, uTideY: {value:land.position.y},
                });
              }
              const c=Math.cos(viewYaw), s=Math.sin(viewYaw);
              const bearing=land.rotation.y+viewYaw;
              const shift=new THREE.Vector4(0,0,Math.cos(bearing),Math.sin(bearing));
              for (const w of waterInstances.slice(first)) {
                w.material.defines.BANK=1;
                w.material.uniforms.uBank={value:map};
                w.material.uniforms.uBankUV={value:uv};
                w.material.uniforms.uBankPose={value:shift};
              }
              coasts.push(eye=>{
                follow(eye);
                shift.x=c*land.position.x + s*land.position.z;
                shift.y=c*land.position.z - s*land.position.x;
              });
            } else coasts.push(follow);
          }
        }
      }

      // Fireflies
      const firefliesPoints = view.fireflies?.length ? this.buildFirefliesInto(view, worldStageGroup) : null;

      // Sky point lights
      const pointLightsGroup = view.pointLights?.groups?.length
        ? this.buildPointLightsInto(view, radius * 0.96, skyStageGroup)
        : null;

      const upgrade8kUrl =
        !contactSrcUrl &&
        !view.celestial?.backgroundPanoramaUrl &&
        view.panorama.url8k &&
        options.maxTextureSize >= 8192 &&
        !options.isMobileOrXR
          ? view.panorama.url8k
          : null;

      if (view.media) {
        motion = await PanoramaMotion.bind(view.media,skyMat).catch(()=>undefined);
        if (options.isCancelled?.()) throw new Error('Cancelled');
      }
      const field = view.flexibleMotion ? await loadMotionField(view.flexibleMotion, room,
        worldStageGroup,viewYaw,viewGroundY,skyMat,textures,options.fieldTransfer,options.isCancelled) : undefined;
      if (options.floatTargets && view.sky) aurora = new Aurora(skyMat);
      if ((waterInstances.length || room.water?.regions?.length) && (view.sky || orbit)) {
        reflection = new SkyReflection(skyMat,waterInstances,viewYaw,options.isMobileOrXR);
      }
      const stage: StagedView = {
        reflection, orbit, aurora, groves, compact: !!options.isMobileOrXR,
        floatTargets: !!options.floatTargets,
        field,
        motion,
        view,
        viewYaw,
        sunsetAzimuth,
        viewGroundY,
        ground,
        coasts,
        skyStageGroup,
        worldStageGroup,
        skyMat, ridge,
        textures,
        activeEnvPano: panoDay,
        iblTexture,
        sunState,
        celestialBody,
        celestialClouds,
        celestialRotSpeed,
        celestialCloudDrift,
        midgroundMixer,
        route,
        landscape, ranges, sward,
        waterInstances,
        firefliesPoints,
        pointLightsGroup,
        upgrade8kUrl,
        dispose: () => {
          stage.display?.dispose();
          this.skyGroup.remove(skyStageGroup);
          this.worldGroup.remove(worldStageGroup);
          cleanupPartial();
        },
      };
      return stage;
    } catch (err) {
      cleanupPartial();
      throw err;
    }
  }

  /**
   * Atomically commits a prepared StagedView into the scene and disposes the previous View.
   */
  public commit(stage: StagedView, restartSwimmers = true): void {
    // Enter a composed reef on its opening beat, independent of time spent
    // elsewhere. Swapping only the Room keeps the current school in view.
    if (restartSwimmers) this.swimTime = 0;
    const prev = this.active;
    this.skyGroup.rotation.set(0, stage.viewYaw, 0);
    this.worldGroup.rotation.set(0, stage.viewYaw, 0);
    this.worldGroup.position.set(0, stage.viewGroundY, 0);

    this.skyGroup.add(stage.skyStageGroup);
    this.worldGroup.add(stage.worldStageGroup);
    // The first View-only frame can exchange the ground buffers and query
    // terrain ranges before render() would update the scene hierarchy.
    // Never measure these bounds in the detached preload coordinates.
    this.worldGroup.updateMatrixWorld(true);
    this.active = stage;
    if (prev && prev !== stage) {
      prev.dispose();
    }

    // Trigger non-blocking progressive 4K -> 8K desktop upgrade after commit
    const upGen = ++this.upgradeGen;
    if (stage.upgrade8kUrl) {
      loadSkyPlate(stage.upgrade8kUrl, 'panorama')
        .then((tex8k) => {
          if (upGen !== this.upgradeGen || this.active !== stage) {
            tex8k.dispose();
            return;
          }
          const prev4k = stage.activeEnvPano;
          if (stage.orbit) filterStarfield(tex8k);
          stage.textures.push(tex8k);
          stage.skyMat.uniforms.uPanoDay.value = tex8k;
          stage.activeEnvPano = tex8k;
          for (const w of stage.waterInstances) {
            const pano = w.material.uniforms.uEnvPano;
            if (pano && pano.value === prev4k) pano.value = tex8k;
          }
          this.onPanoramaUpgrade?.();
          if (prev4k && prev4k !== tex8k) {
            const idx = stage.textures.indexOf(prev4k);
            if (idx >= 0) stage.textures.splice(idx, 1);
            prev4k.dispose();
          }
        })
        .catch(() => {
          // Keep 4K texture silently
        });
    }
  }

  public onPanoramaUpgrade?: () => void;

  public lowSun(arc:Atmosphere['arc'], dusk:boolean):number {
    const path=this.active?.view.environment.sunPath;
    return path?.daySky ? lowSunHour(path,arc,this.active?.ridge,dusk,this.active?.sunsetAzimuth) : dusk ? 17.5 : 6.5;
  }

  public updateSunHour(hour: number | null, air: Atmosphere = originalAir): EvaluatedSunState | null {
    const st = this.active;
    if (!st) return null;
    st.reflection?.invalidate();
    for (const w of st.waterInstances) w.focus?.invalidate();
    st.sunState = this.applySunToMat(st.view, st.skyMat, st.waterInstances, st.viewYaw, hour, st.ridge, st.sunsetAzimuth, air);
    return st.sunState;
  }

  public setVista(enabled: boolean): void {
    if (!this.active) return;
    this.active.route?.setVista(enabled);
    this.active.field?.setVista(enabled);
    this.active.ground?.setVista(enabled);
    this.active.sward?.setVista(enabled);
    for (const w of this.active.waterInstances) {
      const u = w.material.uniforms;
      if (u.uKeepOutEnabled) {
        if (w.mesh.userData.cutout === undefined) w.mesh.userData.cutout = u.uKeepOutEnabled.value;
        u.uKeepOutEnabled.value = enabled ? 0 : w.mesh.userData.cutout;
      }
    }
  }

  public getEnvPanorama(): THREE.Texture | null {
    return this.active?.activeEnvPano ?? null;
  }

  public getViewYaw(): number {
    return this.active?.viewYaw ?? 0;
  }

  public getRoute(): RouteScenery | null { return this.active?.route ?? null; }

  public seekJourney(time: number): void {
    if (this.active?.route) this.active.midgroundMixer?.setTime(time);
  }

  public warmShaders(renderer: THREE.WebGLRenderer, scene?: THREE.Scene, camera?: THREE.Camera): void {
    const route = this.active?.route;
    if (!route) return;
    route.warm(renderer);
    if (scene && camera) {
      route.withAllVisible(() => {
        renderer.compile(scene, camera);
      });
    }
  }

  public update(renderer: THREE.WebGLRenderer, elapsed: number, delta: number, cameraWorldPos: THREE.Vector3, motionEnabled: boolean, camera: THREE.Camera, air: Atmosphere, disc?: DiscSettings): void {
    this.skyGroup.position.copy(cameraWorldPos);
    const st = this.active;
    if (!st) return;

    st.groves?.warm(renderer);
    const sky = st.skyMat.uniforms;
    if (st.skyMat.defines.PACKED_WEATHER && (sky.uStorm.value>.001 || st.skyMat.defines.MARINE_CLOUDS)) {
      sky.uCloudsMask.value = this.art.cloudMap(renderer);
    }
    // Begin well before blue hour on the accelerated clock. If the user
    // jumps straight to midnight keep the lunar silhouette in place, then
    // fade in its maria and the star field together, including in the water.
    if (st.view.sky && sky.uNightDetail.value < 1 &&
        (!st.sunState || st.sunState.phaseElevation < 12 || sky.uSolar.value || sky.uLunar.value)) {
      const art = this.art.warm(renderer);
      if (art) {
        if (sky.uNightDetail.value === 0) {
          sky.uSurvey.value = art.survey ? 1 : 0;
          sky.uStars.value = art.stars;
          sky.uLuna.value = art.moon;
          sky.uMilkyMap.value = art.galaxy;
          if (sky.uHasMoon.value && sky.uPhase.value > 0 && sky.uPhase.value < 1) this.art.requestElevation();
        }
        sky.uNightDetail.value = Math.min(1, sky.uNightDetail.value + delta * 3);
        st.reflection?.invalidate();
      }
    }
    // Moon terrain, the corona and the aerial show never overlap. Share
    // one texture unit to fit the WebGL 2 minimum on standalone headsets.
    if(sky.uFireworks.value) {
      st.display??=new Pyrotechnics(st.compact || renderer.xr.isPresenting,
        !!st.floatTargets,sky.uNoise);
      sky.uDiscDetail.value=st.display.draw(renderer,air.progress*showSeconds);
    } else {
      if (st.display) {
        st.display.dispose();
        st.display=undefined;
      }
      sky.uDiscDetail.value=sky.uSolar.value>.5 ? this.art.solarMap(renderer) : this.art.elevation??this.art.noise;
    }
    if (this.art.elevation && sky.uTerrainMix.value < 1) {
      sky.uTerrainMix.value = Math.min(1, sky.uTerrainMix.value + delta * 3.5);
      st.reflection?.invalidate();
    }
    if (motionEnabled) sky.uTime.value = elapsed;
    if (st.orbit && disc) {
      if (disc.doppler !== st.orbit.beaming.value) st.reflection?.invalidate();
      st.orbit.beaming.value = disc.doppler;
      if (motionEnabled) st.orbit.advance(delta, disc.flow);
    }
    if (sky.uHasAurora.value && sky.uNightSkyVis.value > .005) st.aurora?.refresh(renderer,sky.uTime.value);
    st.reflection?.refresh(renderer, sky.uTime.value, sky.uFireworks.value ? .032 : .094);
    const stereo = renderer.xr.isPresenting ? renderer.xr.getCamera() : null;
    if (st.field) {
      if (motionEnabled) this.swimTime += delta;
      st.field.update(cameraWorldPos.y, camera, stereo, this.swimTime);
    }
    st.ranges?.(camera, stereo, sky.uSnow.value > .5);
    st.sward?.update(cameraWorldPos,camera,stereo);
    if(st.coasts) for(const update of st.coasts) update(cameraWorldPos);
    st.motion?.update(motionEnabled,delta);
    st.route?.setLight(sky);
    st.route?.update(cameraWorldPos,sky.uStorm.value,sky.uSnow.value,sky.uTime.value);
    st.route?.reflect(renderer,camera,cameraWorldPos);
    if (motionEnabled) {
      if (st.celestialBody && st.celestialRotSpeed > 0) {
        st.celestialBody.rotation.y += st.celestialRotSpeed * delta;
      }
      if (st.celestialClouds && st.celestialRotSpeed > 0) {
        st.celestialClouds.rotation.y += st.celestialRotSpeed * st.celestialCloudDrift * delta;
      }
      if (st.midgroundMixer && !st.route) {
        st.midgroundMixer.update(delta);
      }
      st.landscape?.(elapsed);
      for (const w of st.waterInstances) {
        w.material.uniforms.uTime.value = elapsed;
      }
      if (st.firefliesPoints) {
        (st.firefliesPoints.material as THREE.ShaderMaterial).uniforms.uTime.value = elapsed;
      }
      if (st.pointLightsGroup) {
        (st.pointLightsGroup.material as THREE.ShaderMaterial).uniforms.uTime.value = elapsed;
      }
    }
    for (const w of st.waterInstances) if (w.mesh.visible) {
      w.depthPass?.(cameraWorldPos, stereo);
      w.focus?.refresh(renderer);
    }
  }

  private applySunToMat(
    view: ViewManifest,
    skyMat: THREE.ShaderMaterial,
    waterInstances: WaterInstance[],
    viewYaw: number,
    hour: number | null,
    ridge: Float32Array | undefined,
    sunsetAzimuth: number,
    air: Atmosphere,
  ): EvaluatedSunState | null {
    const sp = view.environment.sunPath;
    const u = skyMat.uniforms;
    const sky = view.sky;
    const moon = sky?.moon;
    const eclipse = air.sky === 'solar';
    const lunar = air.sky === 'lunar';
    const hasMoon = lunar || air.sky === 'moon' || (air.sky === 'original' && !!moon);
    const hasAurora = air.sky === 'aurora' || (air.sky === 'original' && !!sky?.aurora);
    const dim = eclipse ? solarDimming(air.progress) : 0;
    // A few airborne crystals still allow direct sun. Join the normal
    // overcast curve as the flurry becomes a steady snowfall.
    const obscured = air.weather === 'snow' ? .08+.25*THREE.MathUtils.smoothstep(air.amount,.12,.56) : .33;
    const storm = air.weather === 'clear' ? 0 : obscured+(1-obscured)*air.amount;
    u.uStorm.value = storm;
    u.uSnow.value = air.weather === 'snow' ? 1 : 0;
    u.uFireworks.value = air.sky==='fireworks'?1:0;
    u.uSolar.value = eclipse ? 1 : 0;
    u.uLunar.value = lunar ? 1 : 0;
    u.uTransit.value = eclipseOffset(air.progress);
    u.uObscurity.value = dim;
    u.uSunDiscRad.value = THREE.MathUtils.degToRad(eclipse ? 2.15 : (sp?.disc?.angularSizeDegrees ?? .55) / 2);
    u.uHasMoon.value = hasMoon ? 1 : 0;
    u.uHasAurora.value = hasAurora ? 1 : 0;
    u.uPhase.value = lunar ? 1 : air.sky === 'moon' ? air.illumination : moon?.illumination ?? 1;
    if (hasMoon && u.uPhase.value > 0 && u.uPhase.value < 1) this.art.requestElevation();
    u.uMoonBrightness.value = lunar ? 1.1 : (moon?.brightness ?? 1.05);
    u.uMoonRad.value = THREE.MathUtils.degToRad(lunar ? 3.25 : air.sky === 'moon' ? 2.65 :
      (moon?.drawnDiameterDegrees ?? .55 * (moon?.sizeScale ?? 2.2)) * .5);
    const midnightOffset = !sp || hour === null || lunar ? 0 : ((hour + 12) % 24) - 12;
    const moonAz = lunar ? -6 : (moon?.azimuthDegrees ?? 12) + midnightOffset * 12.2;
    const moonEl = lunar ? 27 : (moon?.elevationDegrees ?? 24) * Math.cos(midnightOffset * .237);
    u.uMoonDir.value.set(...azElToDirection(moonAz, moonEl));
    const mw = sky?.stars?.milkyWay;
    const galaxyMode = air.sky === 'galaxy';
    const glare = hasMoon ? u.uPhase.value * THREE.MathUtils.smoothstep(moonEl,-3,12) : 0;
    const contrast = eclipse ? .018 : air.sky==='fireworks' ? .065 : (hasAurora ? .14 : 1) * (1-.96*glare);
    u.uMilkyWayBrightness.value = galaxyMode ? 1.24 : (mw?.brightness ?? .6) * contrast;
    const points = eclipse ? .085 : air.sky==='fireworks' ? .19 : (hasAurora ? .58 : 1) * (1-.58*glare);
    u.uStarBrightness.value = (sky?.stars?.brightness ?? 1) * points;
    u.uSidereal.value = midnightOffset * Math.PI / 12;
    const az = THREE.MathUtils.degToRad(galaxyMode ? 1 : mw?.centerAzimuthDegrees ?? 13);
    const el = THREE.MathUtils.degToRad(galaxyMode ? 26 : mw?.centerElevationDegrees ?? 24);
    const tilt = THREE.MathUtils.degToRad(galaxyMode ? 49 : mw?.tiltDegrees ?? 49);
    const ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    const ct = Math.cos(tilt), stilt = Math.sin(tilt);
    u.uGalaxy.value.set(
      ct*ca - stilt*sa*se, stilt*ce, ct*sa + stilt*ca*se,
      -stilt*ca - ct*sa*se, ct*ce, -stilt*sa + ct*ca*se,
      sa*ce, se, -ca*ce,
    );
    // The transit's altitude also drives shadows and reflections. A scene
    // can use a low noon sun without tilting the viewer's head to follow it.
    const arc = eclipse || !sp?.daySky ? 'authored' : air.arc;
    // Eclipses keep their authored bearing. Underwater grades have no open sky.
    const orbit = sp?.daySky && !eclipse;
    const sunState = sp ? evaluateSunPath(sp, hour ?? sp.startHour ?? 9, arc,
      orbit ? ridge : undefined, air.solarElevation, orbit ? sunsetAzimuth : undefined) : null;
    const night = sunState?.nightSkyVisibility ?? (sky ? 1 : 0);
    const moonDir = rotateYawY(azElToDirection(moonAz, moonEl), viewYaw);
    u.uWorldMoon.value.set(...moonDir);
    if (!hasMoon) u.uWorldMoon.value.y=-1;
    const umbra = lunar ? 1-THREE.MathUtils.smoothstep(Math.abs(u.uTransit.value),.17,1.58) : 0;
    // Same reflected lunar light for ocean, sand and Alpine terrain. The
    // disc crossing the horizon must not turn reflections on in one frame.
    u.uLunarRadiance.value.set(.4-.26*umbra, .62-.59*umbra, .83-.82*umbra)
      .multiplyScalar(hasMoon ? night * u.uPhase.value * THREE.MathUtils.smoothstep(moonEl, 0, 11) * (1 - .8 * storm) : 0);
    for (const w of waterInstances) {
      if (w.variant) w.mesh.visible = air.surf === (w.variant === 'surf');
      const wu = w.material.uniforms;
      if (wu.uSwellScale) wu.uSwellScale.value = air.swell * (1+.29*storm);
      if (wu.uStorm) wu.uStorm.value = storm;
      if (wu.uRain) wu.uRain.value = air.weather === 'rain' ? air.amount : 0;
      if (wu.uMoonRay) {
        wu.uMoonRay.value.set(...moonDir);
        if (!hasMoon) wu.uMoonRay.value.y = -1;
        wu.uMoonLight.value.copy(u.uLunarRadiance.value);
      }
      if (wu.uAurora) wu.uAurora.value = hasAurora ? night*(1.-.84*storm) : 0;
    }
    if (!sp || !sunState) {
      const direct = view.environment.directSun;
      if (direct?.enabled) {
        const dir = azElToDirection(direct.azimuthDegrees ?? 45, direct.elevationDegrees ?? 30);
        skyMat.uniforms.uSunDir.value.set(...dir);
        for (const w of waterInstances) {
          if (w.shoreLight?.follow === 'sun') w.material.uniforms.uSunDir.value.set(...rotateYawY(dir, viewYaw));
        }
      }
      return null;
    }

    const st = sunState;
    // Reduce direct illumination before the last sliver vanishes, but leave
    // an amber horizon and a blue twilight environment through totality.
    const totality = THREE.MathUtils.smoothstep(dim, .85, 1);
    const factor = (1 - .56 * dim - .412 * totality) * (1 - .46 * storm);
    st.panoramaGrade[0] *= factor;
    st.panoramaGrade[1] *= factor + .006 * totality;
    st.panoramaGrade[2] *= factor + .044 * totality;
    const altitude=st.elevationDegrees-ridgeHeight(ridge,st.azimuthDegrees);
    const above=THREE.MathUtils.smoothstep(altitude,-.45,.45);
    // Forward scattering peaks when the sun clears the local terrain.
    // Ramp through the crossing without a luminance step or a clock cue.
    const lowSun=sp.daySky && !eclipse
      ? THREE.MathUtils.smoothstep(altitude,-5,1)*(1-THREE.MathUtils.smoothstep(altitude,2,13))*(1-.8*storm)
      : 0;
    st.goldenLight*=1-.84*storm;
    u.uPhaseSun.value=Math.sin(THREE.MathUtils.degToRad(st.phaseElevation));
    u.uAmber.value=st.goldenLight;
    u.uLowSun.value=lowSun;
    u.uSunDiscRad.value*=1+lowSun*.58;
    const sunVisibility = (1 - dim) * (1 - .82 * storm)*above;
    st.sunLightColor[0] *= sunVisibility;
    st.sunLightColor[1] *= sunVisibility;
    st.sunLightColor[2] *= sunVisibility;
    st.sunLightLux *= (1 - dim) * (1 - .96 * storm);
    st.ambientEV -= dim * 1.75 + totality * 2.5 + storm * .74;
    st.daySkyIntensity *= factor;
    st.nightSkyVisibility = Math.max(st.nightSkyVisibility, totality * .86);
    u.uPanoramaGrade.value.set(...st.panoramaGrade);
    u.uNightBlend.value = st.nightBlend;
    u.uNightSkyVis.value = st.nightSkyVisibility;
    u.uDaySkyIntensity.value = sp.daySky ? st.daySkyIntensity : 0;
    u.uSunDir.value.set(...st.directionToSun);

    const worldSunDir = rotateYawY(st.directionToSun, viewYaw);
    const skyGainScale = Math.pow(2, view.environment.skyGainEV ?? 0);
    for (const w of waterInstances) {
      if (w.shoreLight && w.shoreLight.follow !== 'sun') continue;
      w.material.uniforms.uSunDir.value.set(...worldSunDir);
      const color = w.material.uniforms.uSunColor.value.set(...st.sunLightColor);
      if (w.shoreLight) color.multiply(new THREE.Vector3(...w.shoreLight.color));
      w.material.uniforms.uSkyTint.value.set(
        st.panoramaGrade[0] * skyGainScale,
        st.panoramaGrade[1] * skyGainScale,
        st.panoramaGrade[2] * skyGainScale,
      );
    }
    return st;
  }

  private async buildCelestialInto(
    view: ViewManifest,
    viewYaw: number,
    skyStageGroup: THREE.Group,
    textures: THREE.Texture[],
    isCancelled?: () => boolean,
  ): Promise<{ body: THREE.Mesh; clouds: THREE.Mesh | null; rotSpeed: number; cloudDrift: number } | null> {
    const cel = view.celestial!;
    const [dayTex, nightTex, cloudTex] = await Promise.all([
      loadTexture(cel.dayTextureUrl!, { srgb: false, repeat: true, mipmaps: true }).catch(() => null),
      cel.nightTextureUrl
        ? loadTexture(cel.nightTextureUrl, { srgb: false, repeat: true, mipmaps: true }).catch(() => null)
        : Promise.resolve(null),
      cel.cloudTextureUrl
        ? loadTexture(cel.cloudTextureUrl, { srgb: false, repeat: true, mipmaps: true }).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (isCancelled?.() || !dayTex) {
      [dayTex, nightTex, cloudTex].forEach((t) => t?.dispose());
      if (isCancelled?.()) throw new Error('Cancelled');
      return null;
    }
    for (const t of [dayTex, nightTex, cloudTex]) {
      if (t) textures.push(t);
    }

    const dist = Math.min(420, Math.max(120, (cel.distanceMeters ?? 500) * 0.65));
    const radius = cel.radiusMeters
      ? cel.radiusMeters * (dist / (cel.distanceMeters ?? 500))
      : dist * Math.sin((((cel.angularDiameterDegrees ?? 28) * 0.5) * Math.PI) / 180);

    const posDir = azElToDirection(cel.yawDegrees ?? 0, cel.elevationDegrees ?? 12);
    const sunDirLocal = azElToDirection(cel.sunAzimuthDegrees ?? -120, cel.sunElevationDegrees ?? 20);
    const sunDirWorld = rotateYawY(sunDirLocal, viewYaw);

    const group = new THREE.Group();
    group.position.set(posDir[0] * dist, posDir[1] * dist, posDir[2] * dist);
    group.rotation.z = ((cel.axialTiltDegrees ?? 23) * Math.PI) / 180;

    const sphereGeo = new THREE.SphereGeometry(radius, 64, 48);
    if (cel.polarRadiusRatio && cel.polarRadiusRatio < 0.999) {
      sphereGeo.scale(1, cel.polarRadiusRatio, 1);
    }

    const bodyMat = new THREE.ShaderMaterial({
      vertexShader: CELESTIAL_VERT,
      fragmentShader: CELESTIAL_FRAG,
      uniforms: {
        uDayTex: { value: dayTex },
        uNightTex: { value: nightTex ?? this.fallbackBlackTex },
        uHasNight: { value: nightTex ? 1.0 : 0.0 },
        uNightGain: { value: cel.nightGain ?? 1.0 },
        uSunDir: { value: new THREE.Vector3(...sunDirWorld) },
        uAtmoColor: { value: new THREE.Color(...(cel.atmosphereColor ?? [0.15, 0.42, 0.95])) },
        uAtmoStrength: { value: Math.max(0.42, cel.atmosphereStrength ?? 0.65) },
      },
    });
    const body = new THREE.Mesh(sphereGeo, bodyMat);
    body.rotation.y = Math.PI * 0.5 + ((cel.initialRotationDegrees ?? 0) * Math.PI) / 180;
    group.add(body);

    let clouds: THREE.Mesh | null = null;
    if (cloudTex) {
      const ch = Math.max(0.008, cel.cloudHeightRatio ?? 0.012);
      const cloudGeo = new THREE.SphereGeometry(radius * (1 + ch), 56, 40);
      const cloudMat = new THREE.ShaderMaterial({
        vertexShader: CELESTIAL_VERT,
        fragmentShader: CLOUD_SHELL_FRAG,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uCloudTex: { value: cloudTex },
          uSunDir: { value: new THREE.Vector3(...sunDirWorld) },
        },
      });
      clouds = new THREE.Mesh(cloudGeo, cloudMat);
      clouds.rotation.y = body.rotation.y;
      group.add(clouds);
    }

    const period = Math.max(60, cel.rotationPeriodSeconds ?? 1200);
    skyStageGroup.add(group);
    return {
      body,
      clouds,
      rotSpeed: (Math.PI * 2) / period,
      cloudDrift: cel.cloudDriftRatio ?? 1.08,
    };
  }

  private async buildMidgroundInto(
    view: ViewManifest,
    room: RoomManifest,
    ground: GroundFit,
    viewYaw: number,
    viewGroundY: number,
    worldStageGroup: THREE.Group,
    skyStageGroup: THREE.Group,
    skyMat: THREE.ShaderMaterial,
    textures: THREE.Texture[],
    small: boolean,
    maxTextureSize: number,
    maxAnisotropy: number,
    isCancelled?: () => boolean,
    openModel?: OpenModel,
  ): Promise<{
    route: RouteScenery | null;
    coast?: ReturnType<typeof shadeTidalLandscape>;
    groves?: StagedView['groves'];
    mixer: THREE.AnimationMixer | null;
    landscape?: LandscapeMotion;
    ranges?: StagedView['ranges'];
    sward?: StagedView['sward'];
  } | null> {
    const mg = view.midground!;
    if (!mg.glbUrl) return null;

    const gltf = await (openModel?.() ?? sharedGltfLoader.loadAsync(cdnUrl(mg.glbUrl)));
    if (isCancelled?.()) {
      disposeObject3D(gltf.scene);
      throw new Error('Cancelled');
    }

    const root = gltf.scene;
    root.name = 'LocusViewMidground';
    if (mg.transform?.translationMeters) root.position.set(...mg.transform.translationMeters);
    if (mg.transform?.orientationXYZW) root.quaternion.set(...mg.transform.orientationXYZW);
    if (mg.transform?.scale) root.scale.set(...mg.transform.scale);

    const terrainSet = new Set(mg.terrainEntities ?? []);
    const twilight = new Set<THREE.MeshStandardMaterial>();
    const blades: THREE.Mesh[] = [];
    const slopes: THREE.Mesh[] = [];
    const turf=new Map<THREE.Mesh,THREE.BufferAttribute|THREE.InterleavedBufferAttribute>();
    const grass = new Set<THREE.Material>();
    const footprint=new GrassFootprint();
    const skyEntityPrefixes = mg.skyEntities ?? [];

    const keepOut = room.viewGroundKeepOut !== false;
    const roomBox = new THREE.Box3(
      new THREE.Vector3(...room.bounds.min).add(new THREE.Vector3(-0.35, -1.0, -0.35)),
      new THREE.Vector3(...room.bounds.max).add(new THREE.Vector3(0.35, 1.0, 0.35)),
    );

    // Temporarily compute world matrices using intended worldGroup transform so keep-out box check is exact!
    worldStageGroup.rotation.set(0, viewYaw, 0);
    worldStageGroup.position.set(0, viewGroundY, 0);
    worldStageGroup.add(root);
    worldStageGroup.updateMatrixWorld(true);

    const boxTmp = new THREE.Box3();
    const skyRelocate: THREE.Object3D[] = [];

    root.traverse((obj) => {
      if (skyEntityPrefixes.length && unitRoot(obj,skyEntityPrefixes)) {
        skyRelocate.push(obj);
      }

      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        let isTerrain = false;
        let isSkyAnchored = false;
        let cur: THREE.Object3D | null = obj;
        while (cur) {
          if (terrainSet.has(cur.name)) isTerrain = true;
          if (skyEntityPrefixes.some((p) => cur!.name.startsWith(p))) isSkyAnchored = true;
          cur = cur.parent;
        }

        // Crisp anisotropic filtering on all midground textures (eliminates blurry grazing terrain!)
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (!mat) continue;
          const std = mat as THREE.MeshStandardMaterial;
          if (isTerrain && view.environment?.sunPath?.daySky && std.isMeshStandardMaterial && !twilight.has(std)) {
            twilight.add(std);
          }
          if (std.userData?.locusGrass && std.vertexColors && !grass.has(std)) {
            grass.add(std);
            lightBlades(std, skyMat, viewYaw, footprint);
          }
          if (std.map) std.map.anisotropy = maxAnisotropy;
          if (std.normalMap) std.normalMap.anisotropy = maxAnisotropy;
          if (std.roughnessMap) std.roughnessMap.anisotropy = maxAnisotropy;

          // Universal PBR rule for translucent emissive overlay cards (distant waterfalls, underwater caustics):
          // USD emissive + opacity mask cards export into glTF with black baseColor [0,0,0], emissiveTexture,
          // and KHR_materials_transmission whose transmissionTexture (often on texCoord: 1) holds the alpha mask.
          // Opaque unlit baked surfaces (baseColor [0,0,0] + emissiveMap WITHOUT transmission) stay strictly opaque!
          const phys = mat as THREE.MeshPhysicalMaterial;
          const hasTransmission = typeof phys.transmission === 'number' && phys.transmission > 0.01;
          const baseLuma = std.color ? std.color.r + std.color.g + std.color.b : 1;
          const isMaskedEmissiveCard = baseLuma < 0.06 && hasTransmission;
          if (isMaskedEmissiveCard) {
            const opacityMaskTex = phys.transmissionMap ?? null;
            if (typeof phys.transmission === 'number') phys.transmission = 0;
            if ('transmissionMap' in phys) phys.transmissionMap = null;
            if (typeof phys.thickness === 'number') phys.thickness = 0;
            if (typeof phys.ior === 'number') phys.ior = 1.0;

            std.transparent = true;
            std.depthWrite = false;
            if (opacityMaskTex) {
              // Preserve authored UV channel (e.g. texCoord: 1) on the transferred mask texture
              std.alphaMap = opacityMaskTex;
              std.blending = THREE.NormalBlending;
              std.opacity = 1.0;
              std.emissiveIntensity = 0.72;
            } else {
              std.blending = THREE.AdditiveBlending;
              std.opacity = 0.16;
              std.emissiveIntensity = 0.22;
            }
            std.needsUpdate = true;
          }
        }

        if (isTerrain) {
          mesh.receiveShadow = true;
          if (!isSkyAnchored) {
            if (mats.length===1 && mats[0].userData?.locusSward) turf.set(mesh,mesh.geometry.getAttribute('position'));
            ground.fit(mesh);
            slopes.push(mesh);
            if(mg.windSway && !view.environment.sunPath && view.environment.condition==='night') {
              finishMeadow(mesh,worldStageGroup,skyMat);
            }
          }
        } else if (mats.some(m => grass.has(m))) {
          blades.push(mesh);
          ground.fit(mesh);
        } else if (keepOut && !isSkyAnchored) {
          boxTmp.setFromObject(obj);
          if (!boxTmp.isEmpty() && boxTmp.intersectsBox(roomBox)) {
            const sz = new THREE.Vector3();
            boxTmp.getSize(sz);
            if (Math.max(sz.x, sz.z) < 12) {
              ground.conceal(obj);
            }
          }
        }
      }
    });

    if (turf.size) skyMat.defines.ALPINE_TURF = 1;
    const roots = blades.length ? grassDensity(blades,small) : undefined;
    if (roots) textures.push(roots);
    for (const material of twilight) lightTerrain(material,skyMat,viewYaw,roots,footprint);
    const landscape = landscapeMotion(root,mg,viewYaw);

    anchorToSky(skyRelocate,worldStageGroup,skyStageGroup);

    let coast: ReturnType<typeof shadeTidalLandscape> | undefined;
    if (terrainSet.size && view.shore?.bed && view.environment.sunPath) {
      coast = shadeTidalLandscape(root,terrainSet,skyMat,viewYaw,viewGroundY,small);
      textures.push(coast.map,coast.contacts);
    }
    const direct = view.environment.directSun;
    if (terrainSet.size && direct?.enabled && !view.environment.sunPath) {
      const ray = rotateYawY(azElToDirection(direct.azimuthDegrees??0,direct.elevationDegrees??45), viewYaw);
      textures.push(shadeCanopy(root,terrainSet,new THREE.Vector3(...ray),skyMat.uniforms.uStorm,viewGroundY,small));
    }

    const snowForest=slopes.some(mesh=>!Array.isArray(mesh.material) && mesh.material.userData.locusFirn);
    if(snowForest)lightFrostedTrees(root,small);
    const groves=small && (coast || snowForest) && maxTextureSize>=groveTextureWidth && !gltf.animations.length ?
      distantGroves(root,worldStageGroup,mg.windSway?.entities??[]) : undefined;
    // Keep rigged stages as authored. The light survey above needs the
    // original solid props, before the static and swaying batches are split.
    if (!gltf.animations.length) landscape?.batch(worldStageGroup,ground,!!view.shore?.bed);

    const sward = plantSward(worldStageGroup,turf,skyMat,small,footprint);
    const ranges = blades.length && !landscape && !gltf.animations.length
      ? terrainRange(root, slopes, blades, sward?.survey.seal(worldStageGroup)) : undefined;

    // Reset temporary transform on worldStageGroup (applied cleanly on commit via worldGroup)
    worldStageGroup.rotation.set(0, 0, 0);
    worldStageGroup.position.set(0, 0, 0);

    let mixer: THREE.AnimationMixer | null = null;
    if (gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(root);
      for (const clip of gltf.animations) {
        mixer.clipAction(clip).play();
      }
    }

    const route = RouteScenery.from(root, gltf.animations, view.ambientAnimations, maxAnisotropy <= 4);
    return { route, mixer, landscape, ranges, sward, coast, groves };
  }

  private buildFirefliesInto(view: ViewManifest, worldStageGroup: THREE.Group): THREE.Points | null {
    const positions: number[] = [];
    const seeds: number[] = [];
    const colors: number[] = [];

    for (const vol of view.fireflies) {
      const count = Math.min(400, vol.count);
      const col = vol.color ?? [0.75, 1.0, 0.35];
      for (let i = 0; i < count; i++) {
        const rx = (Math.random() - 0.5) * vol.sizeMeters[0];
        const ry = (Math.random() - 0.5) * vol.sizeMeters[1];
        const rz = (Math.random() - 0.5) * vol.sizeMeters[2];
        positions.push(vol.centerMeters[0] + rx, vol.centerMeters[1] + ry, vol.centerMeters[2] + rz);
        seeds.push(Math.random() * 100, 0.5 + Math.random() * 1.5, vol.driftMetersPerSecond ?? 0.15);
        colors.push(col[0], col[1], col[2]);
      }
    }
    if (!positions.length) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        attribute vec3 aColor;
        uniform float uTime;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float t = uTime * aSeed.z * 3.0 + aSeed.x;
          p.x += sin(t * 0.7) * 0.35;
          p.y += sin(t * 1.1 + 1.3) * 0.25;
          p.z += cos(t * 0.6 + 2.1) * 0.35;
          vColor = aColor;
          vAlpha = pow(0.5 + 0.5 * sin(uTime * aSeed.y * 1.8 + aSeed.x), 3.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(42.0 / max(-mv.z, 1.0), 2.0, 12.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float g = exp(-d * d * 3.5) * vAlpha;
          if (g < 0.01) discard;
          gl_FragColor = vec4(vColor * 2.2 * g, g);
        }
      `,
    });

    const pts = new THREE.Points(geo, mat);
    pts.name = 'LocusViewFireflies';
    worldStageGroup.add(pts);
    return pts;
  }

  private buildPointLightsInto(view: ViewManifest, radius: number, skyStageGroup: THREE.Group): THREE.Points | null {
    const groups = view.pointLights?.groups ?? [];
    const positions: number[] = [];
    const colors: number[] = [];
    const meta: number[] = [];

    for (const grp of groups) {
      const speed = grp.behavior?.speed ?? (grp.behavior?.periodSeconds ? 1 / grp.behavior.periodSeconds : 0.6);
      for (const [u, v, angDeg, intensity] of grp.lights) {
        const yaw = (u - 0.5) * Math.PI * 2;
        const elev = (0.5 - v) * Math.PI;
        const cosE = Math.cos(elev);
        positions.push(Math.sin(yaw) * cosE * radius, Math.sin(elev) * radius, -Math.cos(yaw) * cosE * radius);
        colors.push(grp.color[0], grp.color[1], grp.color[2]);
        meta.push(Math.max(2.5, angDeg * 14.0), intensity, speed);
      }
    }
    if (!positions.length) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aMeta', new THREE.Float32BufferAttribute(meta, 3));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute vec3 aMeta;
        uniform float uTime;
        varying vec3 vColor;
        void main() {
          float tw = 0.78 + 0.22 * sin(uTime * aMeta.z * 6.283 + position.x * 0.1 + position.z * 0.13);
          vColor = aColor * aMeta.y * tw;
          gl_PointSize = clamp(aMeta.x, 2.0, 9.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          ${SKY_DEPTH}
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float g = exp(-d * d * 4.5);
          if (g < 0.01) discard;
          gl_FragColor = vec4(vColor * g, g);
        }
      `,
    });

    const pts = new THREE.Points(geo, mat);
    pts.name = 'LocusViewPointLights';
    pts.frustumCulled = false;
    pts.renderOrder = 101;
    skyStageGroup.add(pts);
    return pts;
  }

  public dispose(): void {
    this.upgradeGen++;
    if (this.active) {
      this.active.dispose();
      this.active = null;
    }
    this.art.dispose();
    this.fallbackBlackTex.dispose();
  }
}
