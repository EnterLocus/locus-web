import { fieldGLSL, scalarField } from './ScalarField';
import { bankGLSL } from './Cay';
import { waterLightGLSL } from './WaterLight';
import { waterCutGLSL, type WaterCut } from './GroundFit';
import { oceanGrid, oceanHorizon, seaSurface, foamTile } from './Ocean';
import * as THREE from 'three';
import type { ShoreSpec, Vec3 } from '../types/catalog';
import { cdnUrl } from '../core/assets';
import { azElToDirection, rotateYawY } from '../core/coordinates';
import type { WaterInstance } from './WaterAndFire';

// The wave front travels toward +Z. The slowly changing approach angle and
// second train stagger breaking along the crest. Compress the spacing over
// the shelf, then ease the uprush into a much slower draining sheet.
const shared = /* glsl */ `
  uniform float uTime, uSwellScale;
  varying vec2 vGeoSlope;
  uniform vec4 uSwell;
  varying vec3 vWorld;
  varying vec2 vXZ;
  varying float vBed, vLevel;
  float phase(vec2 p, float t) {
    return 0.265*p.y - 0.057*min(p.y+28.,0.)
      + 0.19*max(p.y+23.,0.) - t
      + 0.49*sin(0.225*p.x + 0.055*p.y + t*.25)
      + 0.25*sin(0.57*p.x - t*.32) + 0.048*p.x;
  }
  float swashPhase(float x, float t) {
    return phase(vec2(x,-9.6),t) + .16*sin(.91*x+.27*t);
  }
  float wave(vec2 p, float bed) {
    float t = uTime * 0.86 / uSwell.y;
    float a = phase(p,t);
    float set = 0.86 + 0.16*cos(.18*t + .073*p.x);
    float bore = smoothstep(-1.55,-.35,bed);
    float crest = cos(a + uSwell.w * mix(.18,.44,bore)*sin(a));
    // At the beach, advance one connected front instead of allowing
    // a second independent crest to form behind a dry trough.
    float run = smoothstep(-.72,-.17,bed);
    #ifdef SURVEYED_SHORE
      run=smoothstep(-.48,-.13,bed);
    #endif
    float swash = swashPhase(p.x,t);
    float wash = mix(crest, cos(swash+.38*sin(swash)), run);
    #ifdef SURVEYED_SHORE
      // The surge outruns its backwash. A shorter oblique wave makes
      // successive tips race and fall behind along the edge of the bay.
      float outrun=cos(swash+.23*sin(swash)-.18*cos(swash));
      float crossWave=cos(1.53*a-.57*p.x+.395*t);
      wash=mix(wash,outrun+.16*crossWave,run);
      wash+=bore*(1.-run)*(.14*crossWave+.063*sin(.81*p.x+.76*p.y-1.27*t));
    #endif
    float wind = .044*sin(.67*p.y+.37*p.x-1.49*t)+.023*sin(1.35*p.y-.52*p.x-2.2*t);
    float intensity = uSwell.x * uSwellScale;
    // Keep the waterline constrained by the upper shelf. Swell is free to
    // grow offshore, and loses height on the last few metres of sand.
    intensity = mix(intensity, min(intensity,1.32),run);
    float heave=mix(.24,.169,run);
    #ifdef SURVEYED_SHORE
      float shoal=smoothstep(-2.65,-1.18,bed)*(1.-smoothstep(-.68,-.19,bed));
      heave+=.189*shoal+.031*run;
      wash+=.037*shoal*sin(4.81*p.x+1.76*p.y-3.1*t);
    #endif
    return intensity * (set*(heave*wash + .064*cos(.18*p.x+.31*p.y-t*.91)*(1.-.77*run))
      + .06*bore + wind*uSwell.z*(1.-run));
  }
`;

// Sample candidate impacts from the actual 16-bit shelf. A suspended
// packet shares the parent's wave phase, gets thrown up in the crest,
// and falls ballistically. One instanced draw for both peaks and spindrift.
function breakingSpray(bed: NonNullable<ShoreSpec['bed']>, data: Uint8Array, surface: THREE.ShaderMaterial) {
  let seed=90467;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const {width,height,centerMeters,sizeMeters,heightRangeMeters: [base,top]}=bed;
  const dx=sizeMeters[0]/width, dz=sizeMeters[1]/height;
  const locations: number[] = [];
  let eligible=0;
  // Only read texels within 75 m of the eye and in the breaker band.
  const cx=width*.5-centerMeters[0]/dx, cz=height*.5-centerMeters[1]/dz;
  const xMin=Math.max(0,Math.floor(cx-75/dx)), xMax=Math.min(width,Math.ceil(cx+75/dx));
  const zMin=Math.max(0,Math.floor(cz-75/dz)), zMax=Math.min(height,Math.ceil(cz+75/dz));
  for(let j=zMin; j<zMax; j++) for(let i=xMin; i<xMax; i++) {
    const k=2*(j*width+i);
    const h=base+(top-base)*(256*data[k]+data[k+1])/65535;
    if(h>-.43 || h<-1.67) continue;
    // Reservoir sampling avoids favouring the first side of a dense scan.
    const id=eligible<8192 ? eligible : Math.floor(random()*(eligible+1));
    eligible++;
    if(id<8192) {
      locations[3*id]=(i+.5-cx)*dx;
      locations[3*id+1]=(j+.5-cz)*dz;
      locations[3*id+2]=h;
    }
  }
  if(!locations.length) return;
  const count=Math.min(8192, locations.length*3);
  const sites=new Float32Array(count*4);
  for(let i=0; i<count; i++) {
    const k=3*Math.floor(random()*(locations.length/3));
    sites[4*i]=locations[k]+(random()-.5)*dx;
    sites[4*i+1]=locations[k+1]+(random()-.5)*dz;
    sites[4*i+2]=locations[k+2];
    sites[4*i+3]=random();
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,1,-1,0,-1,1,0,1,1,0],3));
  geo.setIndex([0,1,2,1,3,2]);
  geo.setAttribute('site',new THREE.InstancedBufferAttribute(sites,4));
  geo.instanceCount=count;
  const mat = new THREE.ShaderMaterial({
    transparent:true, depthWrite:false,
    uniforms:surface.uniforms,
    defines:{ SURVEYED_SHORE:1 },
    vertexShader: shared + /* glsl */ `
      attribute vec4 site;
      varying vec2 vTex;
      varying vec2 vPlume;
      void main(){
        float t=uTime*.86/uSwell.y;
        float b=fract(17.268*site.w);
        float age=fract(.92*t+site.w)*1.087;
        float birth=t-age;
        float lip=cos(phase(site.xy,birth)-.09);
        float life=.25+.27*b;
        float alpha=smoothstep(.67,.97,lip)*smoothstep(0.,.035,age)*
             (1.-smoothstep(life*.28,life,age))*smoothstep(.46,1.25,uSwellScale*uSwell.x);
        float h=wave(site.xy,site.z);
        float rise=age*((1.32+1.01*b)*min(1.22,uSwellScale)-5.3*age);
        float bulk=fract(71.3*site.w);
        vec3 center=vec3(site.x+age*(bulk-.36),h+rise-.03,site.y+age*(.39+.98*bulk));
        vec4 world=modelMatrix*vec4(center,1.);
        float dist=length(cameraPosition-world.xyz);
        vWorld=world.xyz;
        vec4 projected=viewMatrix*world;
        float radius=(.097+.19*bulk)*(1.+.72*age);
        projected.xy+=position.xy*vec2(radius*1.34, .062+radius*.41+max(.0,rise)*.81);
        projected.x+=position.y*radius*(.38*bulk-.15);
        vTex=position.xy;
        vPlume=vec2(alpha*(1.-smoothstep(46.,78.,dist))*smoothstep(.53,1.83,dist),
                     b+age*.036);
        gl_Position=projectionMatrix*projected;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTint;
      uniform float uExposure;
      uniform sampler2D uFoamTile;
      varying vec3 vWorld;
      varying vec2 vTex, vPlume;
      ${waterCutGLSL}
      void main() {
        if(vPlume.x<.008 || insideRoom(vWorld)) discard;
        float fade=1.-smoothstep(.01,.98,dot(vTex,vTex));
        float veil=texture2D(uFoamTile,vTex*.019+vPlume.y).a;
        float grain=texture2D(uFoamTile,vTex*.093+vPlume.y).b;
        float blue=1.-smoothstep(.008,.12,uSkyTint.g);
        vec3 light=uSkyTint*uExposure*vec3(.91,.96,.96)+blue*vec3(.042,.078,.147);
        float streak=smoothstep(.31,.94,grain*.67+veil*.53-.18*vTex.y);
        gl_FragColor=vec4(light,vPlume.x*fade*(.046+.36*streak));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const spray=new THREE.Mesh(geo,mat);
  spray.name='Breaker mist';
  spray.frustumCulled=false;
  spray.renderOrder=1.1;
  return spray;
}

const vertexShader = shared + oceanHorizon + /* glsl */ `
  uniform sampler2D uBed;
  uniform vec4 uRegion;
  uniform vec2 uRange;
  uniform vec3 uSkyTint;
  void main() {
    vXZ = position.xz;
    vec2 uv = (vXZ-uRegion.xy)/uRegion.zw + .5;
    vec2 bytes = texture2D(uBed,uv).rg;
    vBed = mix(uRange.x, uRange.y, dot(bytes, vec2(256.,1.)/257.));
    if (uRange.x == uRange.y) {
      float z = vXZ.y + 9.6;
      vBed = max(-4.5, z*.065 + min(z+6.,0.)*.069 + .04*sin(.67*vXZ.x));
    }
    #ifdef SAND_BAR
      // Uneven double-curved shoal. Real relief continues under the breaker,
      // instead of terminating the water mesh at a fixed strip of foam.
      float y = vXZ.y - 2.75;
      float line = 12.55 - length(vec2(vXZ.x*.69,y)) + .58*sin(.38*vXZ.x+.15*y)
                 + .39*cos(.68*vXZ.x-.25*y) + .17*sin(.52*y);
      vBed = clamp(line*.093 + min(0.,line+5.)*.117,-5.8,.37);
      vBed += .026*sin(.89*vXZ.x+.84*y) + .013*cos(1.27*vXZ.x-.63*y);
    #endif
    vLevel = wave(vXZ,vBed);
    vec2 dx = vec2(.14,0.);
    vGeoSlope = vec2(wave(vXZ+dx,vBed)-wave(vXZ-dx,vBed),
                     wave(vXZ+dx.yx,vBed)-wave(vXZ-dx.yx,vBed))/.28;
    vec4 wp = modelMatrix * vec4(position.x,max(vLevel,vBed+.018),position.z,1.);
    #ifdef SAND_BAR
      wp.y=opticalHorizon(wp.y,length(vXZ),1380.);
    #elif defined(SURVEYED_SHORE)
      // At night the graded plate carries no ripple highlights. Project
      // far swells toward its horizon when looking down from high seats.
      float dark=1.-smoothstep(.008,.12,uSkyTint.g);
      wp.y=mix(wp.y,opticalHorizon(wp.y,length(vXZ),262.),dark);
    #endif
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const fragmentShader = shared + /* glsl */ `
  ${seaSurface}
  ${bankGLSL}
  ${waterCutGLSL}
  ${waterLightGLSL}
  #ifdef COAST_RELIEF
    uniform highp sampler2D uCoast;
    uniform float uCoastSpan, uCoastFloor;
    #ifdef CLIFF_PROFILE
      uniform highp sampler2D uCliffProfile;
    #endif
    // Reflect the local relief, including rocks outside the current
    // viewport. A growing cone intersects the filtered survey: no
    // per-eye frame buffer, reflected geometry pass or temporal history.
    vec2 coastTrace(vec3 pos, vec3 dir) {
      vec2 origin=vec2(-pos.x,pos.z)/uCoastSpan+.5;
      vec2 stepUV=vec2(-dir.x,dir.z)/uCoastSpan;
      float t=.53, shadow=0., travel=0.;
      // Both paths cover the same physical range and mip footprint.
      #if COMPACT_SHORE == 1
        const int steps=7;
        const float spacing=2.34;
      #else
        const int steps=11;
        const float spacing=1.665;
      #endif
      for(int i=0; i<steps; i++) {
        vec2 uv=origin+t*stepUV;
        vec4 relief=textureLod(uCoast,uv,.79+4.7*float(i)/float(steps-1));
        float coverage=smoothstep(.07,.69,relief.b);
        float height=relief.g*28.33333/max(.14,relief.b)-1.5;
        float rise=height-(pos.y-uCoastFloor)-max(.011,dir.y)*t;
        float feather=1.-smoothstep(.44,.496,max(abs(uv.x-.5),abs(uv.y-.5)));
        float inside=coverage*feather*smoothstep(-.07,.06+t*.026,rise);
        travel+=max(.0,inside-shadow)*t;
        shadow=max(shadow,inside);
        t*=spacing;
      }
      return vec2(shadow,travel/max(.001,shadow));
    }
  #endif
  uniform sampler2D uFoamTile;
  uniform vec3 uDeep, uShallow, uCrest, uWet, uDry, uAbsorb;
  uniform vec3 uSunDir, uSunColor, uSkyTint, uHorizon, uZenith;
  uniform float uSparkle, uExposure, uFoam, uWetBand, uNight;
  uniform mat3 uToWorld;
  float hash(vec2 p) {
    vec3 q = fract(p.xyx*vec3(.1031,.1030,.0973));
    q += dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z);
  }
  ${fieldGLSL}
  void main() {
    float px=max(length(dFdx(vXZ)),length(dFdy(vXZ)));
    // The dry ridge is below grade. Let its depth meet the plinth and
    // stairs naturally, including steps partly buried in dry sand.
    #ifdef SAND_BAR
      if (vLevel>=vBed && insideRoom(vWorld)) discard;
    #else
      if (insideRoom(vWorld)) discard;
    #endif
    vec2 p=vXZ;
    float depth=vLevel-vBed;
    float band = .275 * uSwell.x * min(1.2,uSwellScale);
    #ifdef SURVEYED_SHORE
      // The upper strand can stay damp between sets. Move this boundary
      // over a longer scale than the instantaneous front.
      band = .505*clamp(uSwell.x*min(1.2,uSwellScale),.82,1.22)
           +.058*sin(.245*p.x+.36*p.y)+.039*cos(.69*p.x+.2*uTime);
    #endif
    #ifndef SAND_BAR
    if(vBed>max(band+.12,vLevel+.02) || (uWetBand==0. && depth<0.)) discard;
    #endif
    float dist=length(cameraPosition-vWorld);
    vec3 eye=normalize(cameraPosition-vWorld);
    float t=uTime*.86/uSwell.y;
    float crest=cos(phase(p,t));
    float edge=smoothstep(-.55,.03,vBed);
    float swash = swashPhase(p.x,t);
    float advance = .5+.5*sin(swash);
    // Bounded cross-shore displacement: a mix of unbounded advection
    // and the swash position stretches every texel after a few minutes.
    vec2 flow=p-vec2(.09*t, mix(.78*sin(1.19*t),1.55*cos(swash),edge));
    #ifdef SURVEYED_SHORE
      flow.y-=.51*(1.-edge)*sin(phase(p,t));
      flow+=vec2(.14*sin(.34*p.x+.65*t), .12*sin(1.41*p.x+.73*t))*edge;
    #endif
    float cells=fieldNoise(flow*1.96)+.52*fieldNoise(flow*5.6+vec2(t*.21,0.));
    float lace=mix(fieldNoise(flow*11.7+cells),.5,smoothstep(.038,.16,px))
              +.5*mix(fieldNoise(flow*23.+cells),.5,smoothstep(.018,.075,px));
    vec2 warp = vec2(fieldNoise(p*2.1+vec2(t*.12,0.)),fieldNoise(flow*3.1+cells))-.5;
    vec2 warped = flow+.073*warp + vec2(sin(flow.y*3.83+t*.23),cos(flow.x*5.27))*.038;
    vec4 pore = texture2D(uFoamTile,warped*vec2(.449,.596) + warp*.098);
    vec4 spray = texture2D(uFoamTile,warped.yx*vec2(1.15,.92)+.018*pore.rg+.032*warp);
    vec4 fine = texture2D(uFoamTile,p*1.26);
    float border = depth+.015*(cells-.74)+.006*(lace-.75)+.004*(spray.g-.5);
    #ifdef SURVEYED_SHORE
      float lobes = fieldNoise(warped*vec2(1.63, .81));
      border+=.043*(lobes-.5)+.019*(cells-.75)+.011*(lace-.75);
    #endif
    float width = clamp(.8*fwidth(depth),.0015,.016);
    float cover = smoothstep(-width,width,border);
    float wet=uWetBand*(1.-smoothstep(band-.10,band+.09,vBed+.04*(cells-.75)));
    float film=smoothstep(-.062,.035,depth);
    // Use the projected slope of the displaced surface; fade fine
    // ripples before their wavelength drops under a screen pixel.

    vec2 ripple=vec2(fieldNoise(p*vec2(2.,6.)-t),fieldNoise(p*vec2(1.5,5.)+vec2(t,-t)))-.5;
    ripple+=.48*(1.-smoothstep(.045,.12,px))*(vec2(fieldNoise(p*12.+t),fieldNoise(p*11.-t))-.5);
    vec2 slope=vGeoSlope*(1.-smoothstep(35.,160.,dist))
      +ripple*.215*uSwell.z*sqrt(uSwellScale)*(1.-smoothstep(28.,125.,dist));
    vec2 micro = (texture2D(uFoamTile,p*vec2(.011,.031)-t*.055).ba-.5)
       + .52*(texture2D(uFoamTile,p.yx*vec2(.031,.046)+vec2(-t*.12,t*.02)).ba-.5);
    slope += .058*micro * uSwell.z;
    slope += rainRipples(p,px,uTime);
    #ifdef SURVEYED_SHORE
      // Preserve the distant wind lanes while blurring sub-pixel speckle.
      vec2 windFlow=vec2(.27*t-.17*p.x,.51*t-.31*p.y);
      float chop=fieldNoise(vec2(p.x*.79,p.y*3.8)-windFlow.yx);
      float duskChop=fieldNoise(vec2(p.x*1.17,p.y*6.91)+windFlow);
      slope+=vec2(chop-.54,duskChop-.5)*vec2(.077,.115)*uSwell.z*
             (1.-smoothstep(.047,.44,px))*sqrt(uSwellScale);
    #endif
    vec3 rollingNormal=uToWorld*normalize(vec3(-slope.x,1.,-slope.y));
    // Thin clearing swash clings to the beach slope. Its specular sheet
    // is finer and substantially flatter than the green face of a breaker.
    vec3 dpdx=dFdx(vec3(p.x,vBed,p.y)), dpdy=dFdy(vec3(p.x,vBed,p.y));
    vec3 sandN=normalize(cross(dpdx,dpdy));
    if(sandN.y<0.) sandN=-sandN;
    vec3 filmN=uToWorld*normalize(vec3(.38*sandN.x-micro.x*.065,1.,.38*sandN.z-micro.y*.065));
    vec3 n=normalize(mix(filmN,rollingNormal,smoothstep(.015,.31,depth)));
    #ifdef SAND_BAR
      vec2 offshoreWaves=offshoreSlope(vWorld,uTime,uSwellScale);
      vec3 offshoreN=normalize(vec3(.43*offshoreWaves.x,1.,.43*offshoreWaves.y));
      n=normalize(mix(n,offshoreN,smoothstep(17.,94.,dist)));
    #endif
    vec3 ray=reflect(-eye,n);
    float fresnel=.035+.72*pow(1.-max(dot(n,eye),0.),4.);
    vec3 sky=mix(uHorizon,uZenith,smoothstep(.0,.8,ray.y));
    float warm = exp(-abs(uSunDir.y-.035)*9.);
    sky=mix(sky,vec3(.94,.52,.33),warm*.85);
    float shoal = fieldNoise(vec2(p.x*.61,p.y*.29)+.37*warp);
    vec3 water=uDeep+uShallow*exp(-max(0.,depth)*uAbsorb);
    #ifdef BANK
      float lipDepth=bankProfile(vWorld.xz).x*(.64+.78*shoal);
      vec3 shallowsAtBank=mix(vec3(.277,.517,.492),vec3(.024,.234,.225),smoothstep(0.,5.,lipDepth));
      water=mix(shallowsAtBank,water,smoothstep(3.2,12.,lipDepth));
    #endif
    water *= .67 + .33*shoal + .36*clamp(dot(n,uSunDir),0.,1.);
    water *= 1.-.28*max(0.,vGeoSlope.y*5.);
    water+=uCrest*(1.-.68*uNight)*smoothstep(.16,.95,crest)*smoothstep(-2.7,-.6,vBed);
    vec3 color=mix(water,sky,.66*fresnel);
    float breaker=smoothstep(-1.34,-.44,vBed)*smoothstep(.21,.99,crest+.26*(cells-.7))*(1.-edge);
    // Thin white lip advancing over broken, draining filaments.
    float lip=(1.-smoothstep(.004,.035,depth))*(.47+.37*advance+.17*lace);
    float wash=edge*(1.-smoothstep(.0,.31,depth))*(.25+.46*advance);
    float streak=smoothstep(-1.26,-.35,vBed)*smoothstep(-.85,.8,crest)*(1.-edge);
    float foam=clamp((breaker*.81+wash*.74+streak*.14+lip*.56)*uFoam,0.,1.);
    // A few thick patches connected by residual strings of bubbles.
    float lines=1.-smoothstep(.22,.93,pore.r);
    float tears=1.-smoothstep(.25,.94,spray.r);
    float churn = .71*(cells-.76)+.43*(lace-.73);
    float residue=(.11+.33*advance)*edge*(1.-smoothstep(.013,.32,depth));
    float gapsInFilm = smoothstep(.32,.81,.66*cells+.32*lace-.17*spray.b);
    float filaments = smoothstep(.48,.83, .32*lace+.48*cells+.34*spray.a-.32*pore.g);
    float web=(.47*lines+.45*tears+.37*filaments) * gapsInFilm;
    float body=smoothstep(.31,.78,foam + churn + .37*(web-.36)-.09*pore.g);
    body *= .81+.18*spray.r+.09*(pore.b-.5);
    float bubbles=clamp(body+.85*web*max(.46*residue,smoothstep(.18,.64,foam+.42*churn)),0.,1.);
    bubbles=max(bubbles,.82*(1.-smoothstep(.0001,.009,abs(border))));
    #ifdef SURVEYED_SHORE
      // Distinct scales: collapsing ridge, a cotton thread at the head
      // of the sheet, connected channels behind, and small breaking pores.
      float across=fieldNoise(vec2(p.x*.20,p.y*.31-.43*t)+warp*.081);
      float ridge=phase(p,t)-.26+.34*(cells-.67)+.18*(lace-.7);
      float whiteCap=smoothstep(.702,.992,cos(ridge))*smoothstep(-2.1,-.91,vBed)*
                     (1.-smoothstep(-.63,-.16,vBed));
      float channels=fieldNoise(warped*vec2(3.26,1.12)+.78*warp);
      float ribs=1.-smoothstep(.048,.23,abs(.52-channels+.15*(lace-.75)));
      float filmZone=1.-smoothstep(.07,.32,border);
      float ahead=1.-smoothstep(.013,.082+.046*lobes+.041*advance,border);
      float thread=1.-smoothstep(.003,.012+width,abs(border-.008));
      float pockets=clamp(.87-.51*pore.g-.34*spray.g+.27*(lace-.75),.24,1.);
      float trace=(.32+.69*advance)*filmZone*edge;
      float ribbons=(.53*ribs+.80*web+.19*filaments)*trace;
      float breakerFace=whiteCap*(.48+.8*across);
      float head=thread*.57+ahead*(.64+.38*advance);
      float trail=smoothstep(.21,.89,.69*lobes+.53*cells-.29*channels);
      float broken=max(head*edge,breakerFace*.92);
      float network=clamp((broken+.87*ribbons*trail)*uFoam*.86,0.,1.);
      bubbles=max(bubbles*(.75+.21*pockets),network*pockets+.14*network);
      // Wind combs the head into streaks while the older whitewater
      // trails along the face, behind the breaking front.
      float bore=smoothstep(-2.65,-1.46,vBed)*(1.-smoothstep(-.71,-.23,vBed));
      float curtain=cos(ridge+.47+.37*across);
      float heaving=smoothstep(.25,.93,curtain+.42*(channels-.41));
      float lineFoam=smoothstep(.68,.96,crest+.34*(cells-.67)+.22*(lace-.7));
      float loose=clamp(.17+.42*ribs+.32*filaments+.42*tears+.53*trail,0.,1.);
      float headSea=.91*bore*max(heaving*loose,lineFoam*(.69+.36*loose));
      float nearSea=.87*smoothstep(-.59,-.37,vBed)*smoothstep(.18,.89,advance)*
          (1.-smoothstep(.17,.64,depth))*loose*trail;
      float scud=(1.-smoothstep(-2.65,-.85,vBed))*lineFoam*
          smoothstep(.53,.84,across)*(.34+.45*web);
      bubbles=clamp(max(bubbles, .76*uFoam*max(headSea,nearSea))+.47*scud,0.,1.);
      float receding=1.-smoothstep(-.035,.156,border);
      float traceBreak=clamp(1.-.31*channels-.53*spray.g-.21*pore.g+.14*ribs,.31,1.);
      bubbles*=mix(1.,traceBreak,receding*(.96-.52*advance));
      bubbles*=smoothstep(.07,.76,uSwellScale);
    #endif
    #ifdef COAST_RELIEF
      vec2 mapPoint=vec2(-vWorld.x,vWorld.z)/uCoastSpan+.5;
      float inSurvey=1.-smoothstep(.44,.489,max(abs(mapPoint.x-.5),abs(mapPoint.y-.5)));
      if(inSurvey>.001) {
        float touch=textureLod(uCoast,mapPoint,4.53).b;
        float sheet=textureLod(uCoast,mapPoint,5.81).b;
        float runup=smoothstep(.013,.32,touch+.69*sheet)*inSurvey;
        float comb=smoothstep(.19,.84,.22*crest+.67*cells+.56*web-.14*spray.g);
        bubbles=clamp(bubbles+runup*(.43+.94*comb)*smoothstep(.0,.78,uSwellScale),0.,1.);
      }
    #endif
    float spread = 1. + 106.*dot(fwidth(n),fwidth(n));
    float spec=pow(max(0.,dot(normalize(uSunDir+eye),n)),710./spread)/spread;
    spec*=smoothstep(-.02,.12,uSunDir.y);
    float grain=mix(fieldNoise(p*49.),.5,smoothstep(.014,.042,px));
    vec2 veining = p*vec2(1.85,.46)+.21*fieldNoise(p*.83);
    float runoff = .55*fieldNoise(veining)+.29*fieldNoise(veining*3.6)+.16*fieldNoise(veining*8.);
    float line = vBed - band + .087*(shoal-.5)+.07*(runoff-.5)+.022*(grain-.5);
    float wetEdge = .7*smoothstep(-.122,.078,line)+.3*smoothstep(-.04,.057,line);
    float slick = smoothstep(-.41,.015,depth+.042*(runoff-.54));
    vec3 sand=mix(uWet,uDry,wetEdge)*(.89+.22*grain);
    sand*=vec3(1.02,1.01,.98)*(.91+.14*fieldNoise(p*2.27)+.12*(runoff-.48));
    // Swash leaves a thin reflective film. It drains more slowly than the
    // return flow and opens into long, interrupted patches along the slope.
    float draining = (1.-advance)*slick;
    float streaks = smoothstep(.19,.73,runoff+.35*(shoal-.5)+.11*(grain-.5));
    float groundShine = (1.-wetEdge)*clamp(.09+(.23+.37*streaks)*slick+.35*draining+.37*film,0.,1.);
    float sheen = pow(1.-clamp(dot(eye,filmN),0.,1.),3.);
    float filmLight = (.16+.84*sheen)*groundShine;
    #ifdef SURVEYED_SHORE
      groundShine=clamp((1.-wetEdge)*(.085+(.81+.25*streaks)*slick+.51*draining+.27*film),
                        0.,1.);
      filmLight=(.13+.81*sheen)*groundShine;
    #endif
    sky *= .89;
    sand+=vec3(.24,.25,.26)*draining*smoothstep(-.139,.0,depth)*smoothstep(.73,1.12,cells)*(.20+web);
    sand+=uSunColor*uSparkle*groundShine*.22*spec;
    vec3 shallows = sand*mix(vec3(1.),vec3(.46,.89,.92),smoothstep(.0,.19,depth));
    shallows = mix(shallows,sky, .072+.56*pow(1.-clamp(dot(eye,n),0.,1.),3.));
    color=mix(shallows,color,smoothstep(.02,.52,depth));
    float face = (1.-edge)*smoothstep(-1.9,-.46,vBed)*smoothstep(.07,.83,crest);
    color=mix(color,vec3(.025,.146,.123),.36*face);
    float gaps = smoothstep(.28,.69,fieldNoise(vec2(.43*p.x,.26*p.y-.46*t)));
    bubbles*=mix(.38+.62*gaps,1.,edge);
    color+=uSunColor*uSparkle*spec*1.65;
    vec3 white = vec3(.84,.89,.88)*(.54+.24*lace+.26*spray.b+.21*lines);
    #ifdef SURVEYED_SHORE
      white*=.83+.27*channels+.33*abs(cells-.67);
    #endif
    color=mix(color,white,clamp(.93*bubbles+.09*foam,0.,1.));
    #ifdef SAND_BAR
      float wind = fieldNoise(p*.83);
      float ridges = sin(48.*p.y+12.*p.x+6.*wind)*.025*(1.-smoothstep(.016,.056,px));
      vec2 d = floor(p*184.);
      float grit = .219*(hash(d)-.5)*(1.-smoothstep(.004,.012,px));
      float pockets = smoothstep(.77,.995,fine.b)*smoothstep(.54,.92,fine.a);
      sand *= .93+.15*wind+ridges+grit+.26*(fine.b-.5)-.48*pockets;
      sand *= 1.-.32*(1.-smoothstep(.0,.011,abs(border+.004)))*film;
    #endif
    #ifdef SURVEYED_SHORE
      float smallRipples=sin(p.y*41.+7.*runoff+2.8*shoal);
      float fines=(hash(floor(p*243.))-.5)*(1.-smoothstep(.002,.011,px));
      sand*=.97+.061*smallRipples*(1.-smoothstep(.025,.112,px))+.43*fines+.21*(grain-.5);
      // Flecks left behind the retreating edge disperse before drying.
      float residueEdge=(1.-advance)*smoothstep(-.10,-.006,border)*edge;
      sand=mix(sand,white,residueEdge*web*smoothstep(.47,.95,channels)*.63);
    #endif
    color=mix(sand,color,cover);
    float alpha=max(cover,wet)*(1.-smoothstep(105.,405.,dist));
    #ifdef SAND_BAR
      alpha=1.-smoothstep(965.,1370.,dist);
      color=mix(color,vec3(.14,.267,.404),smoothstep(28.,167.,dist)*.67);
    #endif
    #ifdef SURVEYED_SHORE
      // Reveal the grain of the real, sloped ground under the last
      // draining film, instead of painting an opaque second ground plane.
      alpha*=mix(.59+.28*groundShine,1.,cover);
    #endif
    vec3 lit = color*uExposure*uSkyTint;
    vec3 reflected = sky*uSkyTint;
    #ifdef HAVE_DOME
      vec3 rSky = skyRadiance(ray,mix(1.1,3.8,smoothstep(.027,.28,px)));
      reflected = mix(rSky*.92,reflected,.14);
    #endif
    float pool = mix(filmLight,.77*fresnel*(1.-bubbles*.84),cover);
    #ifdef COAST_RELIEF
      if (inSurvey>.001 && pool>.031) {
        vec3 facet=normalize(mix(reflect(-eye,vec3(0.,1.,0.)),ray,.52));
        #ifdef CLIFF_PROFILE
          // Directional wavelets run across the reflected image. A small
          // change in slope at a grazing angle lengthens the reflected ray.
          vec2 rail=mat2(.674,.739,-.739,.674)*p;
          float slopeA=fieldNoise(rail*vec2(2.7,9.42)+vec2(.32*t,.76*t));
          float slopeB=fieldNoise(p*vec2(1.24,5.44)+vec2(-.21*t,.49*t));
          float flick=(slopeA-.5)+.54*(slopeB-.5);
          float strength=1.-smoothstep(.07,.53,px);
          facet.y+=flick*.24*sqrt(uSwellScale)*strength;
          facet=normalize(facet);
        #endif
        vec2 probe=coastTrace(vWorld,facet);
        float rock=probe.x*inSurvey;
        vec3 granite=vec3(.032,.049,.059)*uSkyTint*(.78+.54*shoal);
        #ifdef CLIFF_PROFILE
          if(rock>.025) {
            // The ray's parallax-corrected horizon meets the nearest face.
            // The fine breakup comes from the reflected wave normals. The
            // wider cone further out averages entire small crevices.
            float travel=max(.12,probe.y);
            vec3 surface=vWorld+facet*travel;
            float bearing=atan(surface.z,surface.x)*.15915494+.5;
            float elevation=(surface.y-uCoastFloor+2.54+.26*flick*strength)*.0625;
            float blur=clamp(.47+px*1.92+travel*.009,.55,3.4);
            vec4 ref=textureLod(uCliffProfile,vec2(bearing,elevation),blur);
            vec3 albedo=ref.rgb/max(.18,ref.a);
            // Water rejects most of the warm red channel at shallow angles.
            vec3 image=(albedo*albedo*vec3(1.,.89,.79)+vec3(.009,.015,.019))*uSkyTint;
            float beam=clamp(dot(-facet.xz,uSunDir.xz),.0,1.);
            image*=(.74+.41*shoal+.51*beam)*(1.06+.57*(slopeB-.5)*strength);
            float steep=smoothstep(-.26,-.036,facet.y);
            granite=mix(granite,image,smoothstep(.04,.81,ref.a));
            rock*=(.31+.69*ref.a)*(.33+.67*steep)*(1.-.23*strength*(1.-smoothstep(-.235,.091,flick)));
          }
        #endif
        reflected=mix(reflected,granite,rock);
        lit=mix(lit,lit*vec3(.37,.49,.61),rock*fresnel*(1.-bubbles));
      }
    #endif
    vec2 shelter=skyVisibility(vWorld,ray);
    float sunlight=sunVisibility(vWorld);
    lit *= mix(vec3(.23,.34,.48),vec3(1.),sunlight)*shelter.x;
    lit = mix(lit,reflected*shelter.y,pool*.91);
    float dusk = 1.-smoothstep(.008,.12,uSkyTint.g);
    lit += dusk * (color+.08)*vec3(.047,.084,.152);
    #ifdef SAND_BAR
      lit=offshore(lit,eye,dist,uSkyTint,offshoreWaves);
    #endif
    lit += nightReflection(ray,eye,n,uTime)*mix(groundShine*.48,1.,cover);
    lit = seaMist(lit,dist,uSkyTint);
    gl_FragColor=vec4(lit,alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Dense through the breaker zone, sparse at the horizon.
export function shoreGrid(compact = false): THREE.PlaneGeometry {
  const g = new THREE.PlaneGeometry(2,2,compact ? 184 : 320,compact ? 136 : 208);
  const pos = g.getAttribute('position');
  for (let i=0; i<pos.count; i++) {
    const x=pos.getX(i), z=-pos.getY(i);
    pos.setXYZ(i, 27*x + 523*x**9, 0, 20*z-14 - 616*Math.min(z,0)**8);
  }
  g.computeBoundingSphere();
  g.boundingSphere!.radius += 16;
  return g;
}

export async function createShore(
  spec: ShoreSpec, viewYaw: number, cut: WaterCut | null, sandbar = false, compact = false,
): Promise<WaterInstance> {
  const { bed, swell, frame, light, water } = spec;
  if (spec.version !== 1) throw new Error('Unsupported shore version');
  let data = new Uint8Array(2);
  if (bed) {
    if (!bed.url || ![bed.width, bed.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096)) {
      throw new Error('Invalid shore bed descriptor');
    }
    const res = await fetch(cdnUrl(bed.url));
    if (!res.ok) throw new Error(`Shore bed unavailable (${res.status})`);
    data = new Uint8Array(await res.arrayBuffer());
    if (data.length !== bed.width * bed.height * 2) throw new Error('Invalid shore bed size');
  }
  const texture = new THREE.DataTexture(data,bed?.width ?? 1,bed?.height ?? 1,THREE.RGFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const pores=foamTile();
  const yaw = -THREE.MathUtils.degToRad(frame?.yawDegrees ?? 0);
  const dir = azElToDirection(light.azimuthDegrees,light.elevationDegrees);
  const vec = (v: Vec3) => ({ value: new THREE.Vector3(...v) });
  const lattice = scalarField();
  const material = new THREE.ShaderMaterial({
    defines: sandbar ? { SAND_BAR:1 } : bed ? { SURVEYED_SHORE:1, COMPACT_SHORE: compact?1:0 } : {},
    transparent: true, depthWrite: sandbar, vertexShader, fragmentShader,
    uniforms: {
      uLattice: { value: lattice },
      uFoamTile: { value: pores }, uTime: { value: 0 }, uSwellScale: { value: 1 }, uKeepOutEnabled: { value: cut ? 1 : 0 },
      uMoonRay: { value: new THREE.Vector3(0,-1,0) }, uMoonLight: { value: new THREE.Vector3() },
      uAurora: { value: 0 }, uStorm: { value: 0 }, uRain: { value: 0 },
      uFoundation: { value: cut?.texture ?? null }, uKeepOutBox: { value: cut?.box ?? new THREE.Vector4() }, uBed: { value: texture },
      uRegion: { value: bed ? [...bed.centerMeters,...bed.sizeMeters] : [0,0,1,1] },
      uRange: { value: bed?.heightRangeMeters ?? [0,0] },
      uSwell: { value: [swell.height,swell.period,swell.windChop,swell.curl] },
      uToWorld: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationY(viewYaw+yaw)) },
      uSunDir: vec(rotateYawY(dir,viewYaw+yaw)), uSunColor: vec(light.color),
      uSkyTint: vec([1,1,1]), uHorizon: vec(spec.sky.horizon), uZenith: vec(spec.sky.zenith),
      uDeep: vec(water.deep), uShallow: vec(water.shallowScatter), uCrest: vec(water.crestScatter),
      uAbsorb: { value: new THREE.Vector3(...water.absorption).divideScalar(water.clarity) },
      uWet: vec(spec.sand.wet), uDry: vec(spec.sand.dry),
      uWetBand: { value: spec.sand.wetBand === false ? 0 : 1 },
      uNight: { value: light.night }, uSparkle: { value: spec.sparkle }, uFoam: { value: spec.foam }, uExposure: { value: spec.exposure },
    },
  });
  const mesh = new THREE.Mesh(sandbar ? oceanGrid(1600,224) : shoreGrid(compact && !!bed),material);
  mesh.name = 'Breaking surf';
  mesh.position.set(...(frame?.translationMeters ?? [0,-.62,0]));
  mesh.rotation.y = yaw;
  mesh.renderOrder = 1;
  const spray=bed && !sandbar ? breakingSpray(bed,data,material) : undefined;
  if(spray) mesh.add(spray);
  return {
    mesh,
    material,
    shoreLight: light,
    dispose() {
      spray?.geometry.dispose();
      spray?.material.dispose();
      mesh.geometry.dispose();
      material.dispose();
      lattice.dispose();
      texture.dispose();
      pores.dispose();
    },
  };
}


/** Optional procedural foreground, with no dependency on a packaged Shore. */
export function createSandbar(viewYaw: number, cut: WaterCut | null): Promise<WaterInstance> {
  return createShore({
    version:1,
    frame:{translationMeters:[0,-.52,0],yawDegrees:0},
    swell:{height:1.16, period:.97, windChop:.84, curl:1.25},
    light:{azimuthDegrees:0,elevationDegrees:34,color:[1,.96,.89],night:0,follow:'sun'},
    sky:{horizon:[.193,.392,.56],zenith:[.122,.277,.463]},
    water:{deep:[.006,.043,.114],shallowScatter:[.024,.225,.198],
      crestScatter:[.058,.23,.21],absorption:[.95,.55,.52],clarity:.81},
    sand:{dry:[.69,.522,.357],wet:[.245,.181,.129],wetBand:true},
    sparkle:1, foam:1.04, exposure:1,
  },viewYaw,cut,true);
}
