import { seaSpectrumGLSL, swellHeightGLSL } from './SeaSpectrum';

// LFM1 coefficients in local metres. Every vertex of a moving animal uses
// the same orbital clock. Local deformation therefore travels with its body.
export const fieldVertex = /* glsl */ `
  #ifdef SURFACE
    ${swellHeightGLSL}
    varying float vLens;
  #endif
  #ifdef SHELL
    uniform vec2 uRim;
  #endif
  attribute float orbit;
  attribute vec4 surface, pigment, sway, travelUV, pivotPulse;
  uniform float uTime, uSwimTime, uSpeed, uPlacement, uOrbitRate, uOrbitLead;
  uniform vec4 uBase[6], uScale[6], uExtend;
  varying vec3 vField, vNormalField, vPigment;
  varying float vKind;
  varying vec2 vLeafUV;
  mat2 turn(float a) { return mat2(cos(a),-sin(a),sin(a),cos(a)); }
  void main() {
    vec4 anchor = uBase[0]+uScale[0]*vec4(position,orbit);
    vec4 shade = uBase[1]+uScale[1]*surface;
    vec4 dye = uBase[2]+uScale[2]*pigment;
    vec4 wave = uBase[3]+uScale[3]*sway;
    vec4 travel = uBase[4]+uScale[4]*travelUV;
    vec4 pulse = uBase[5]+uScale[5]*pivotPulse;
    vec3 p = anchor.xyz;
    vKind=shade.w;
    vPigment=dye.rgb;
    vNormalField=shade.xyz;
    vLeafUV=travel.xy;
    // A slow swimmer still has to work its fins. Only orbiting batches
    // use this clock. Local sway on rooted kelp follows the water.
    bool moving=abs(anchor.w)>.00001;
    float t=(moving ? uSwimTime : uTime)*uSpeed;
    float stroke=moving ? t*sqrt(uOrbitRate)+uOrbitLead : t;
    p += wave.xyz*sin(dye.w+stroke*wave.w);
    p.y += travel.z*sin(stroke*.69+travel.w);
    float sector=(uPlacement-2.)*.785398163;
    vec2 side=vec2(sin(sector),-cos(sector));
    if (moving) {
      float orbitTime=t*uOrbitRate+uOrbitLead;
      float heading=anchor.w*(orbitTime+pulse.z*sin(orbitTime*pulse.w));
      // The stroke frequency is constant across one body, including
      // fins and eyes (see pack_field). Give the lateral swimmers a
      // little space within their school as they pass each other.
      if (uOrbitRate<1. && abs(vKind-4.)<.5 && wave.w>3.) {
        float phase=wave.w*4.1;
        p.y += .15*sin(phase+.31*t)+.11*cos(phase*1.52);
        heading += .014*sin(.42*t-phase);
      }
      mat2 spin=turn(heading);
      p.xz=spin*(p.xz+pulse.xy);
      vNormalField.xz=spin*vNormalField.xz;
      side=normalize(spin*pulse.xy + .00001);
    }
    if(uPlacement>1.5) {
      vec2 ext=mix(uExtend.xz,uExtend.yw,step(vec2(0.),side));
      p.xz+=ext*clamp(side*1.414,-1.,1.);
    }
    #ifdef SHELL
      // Move only the far wall and the outer apron of sand. Near the
      // reef, the authored seabed must still meet the roots and rocks.
      float fringe = smoothstep(.45,.98,max(abs(p.x),abs(p.z))/uRim.x);
      if (vKind<.5) p.xz *= uRim.y;
      if (abs(vKind-2.)<.45) p.xz *= mix(1.,uRim.y,fringe);
    #endif
    #ifdef SURFACE
      p.y+=crestHeight(p.xz,t);
      // Projection-specific, including asymmetric eye frusta.
      vLens=max(.11,1.9*projectionMatrix[3][2]/(projectionMatrix[2][2]-1.));
    #endif
    vField=p;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  }
`;

export const fieldFragment = /* glsl */ `
  uniform float uTime, uSpeed, uGround, uStorm;
  uniform mat3 uToField;
  uniform sampler2D uNoise, uPlate;
  uniform vec3 uSun, uGrade, uExtinction;
  uniform vec4 uWater;
  uniform int uAir;
  #ifdef SURFACE
    varying float vLens;
  #endif
  uniform vec3 uAirMin[8], uAirMax[8];
  varying vec3 vField, vNormalField, vPigment;
  varying float vKind;
  varying vec2 vLeafUV;

  float noiseAt(vec2 p){return texture2D(uNoise,(p+.5)/256.).r;}
  // Measure the submerged part of a ray, excluding the air column in
  // the current room. This also works while flying outside a window.
  float wetPath(vec3 ray,float d) {
    vec3 inv=1./(transpose(uToField)*ray+vec3(.000001));
    float air=0.;
    for(int i=0;i<8;i++) {
      if (i>=uAir) break;
      vec3 a=(uAirMin[i]-cameraPosition)*inv;
      vec3 b=(uAirMax[i]-cameraPosition)*inv;
      vec3 m=min(a,b), n=max(a,b);
      float lo=max(max(m.x,m.y),max(m.z,0.));
      float hi=min(min(n.x,n.y),min(n.z,d));
      air+=max(0.,hi-lo);
    }
    return max(0.,d-air);
  }
  float surfacePattern(vec2 p,float t) {
    vec2 curl=texture2D(uNoise,p*.014+vec2(.2,.00049*t)).rg;
    vec2 q=p*.84 + .56*curl;
    float f=noiseAt(q+vec2(t*.21,-t*.18));
    float g=noiseAt(2.3*q+vec2(-t*.2,t*.28));
    return smoothstep(.18,.82,(.46*f+.54*g));
  }
  ${seaSpectrumGLSL}
  vec3 aboveWater(vec3 ray,vec3 normal,vec3 sun,float dist,float light) {
    float mu=clamp(dot(-ray,normal),0.,1.);
    vec3 reflection=reflect(ray,normal);
    vec2 uv=vec2(.5+atan(reflection.x,-reflection.z)*.159154943,
                 .5+asin(clamp(abs(reflection.y),.018,.9999))*.318309886);
    vec3 air=pow(textureLod(uPlate,uv,2.7).rgb,vec3(2.2))*uGrade;
    float fresnel=.0204+.9796*pow(1.-mu,5.);
    float rough=smoothstep(34.,400.,dist);
    // Very low viewing angles hide wave facets behind one another.
    fresnel=mix(fresnel,.39,rough)*.64;
    vec3 through=vec3(.003,.053,.106)*(.62+mu*.52);
    through+=vec3(.006,.045,.087)*smoothstep(-.2,.85,dot(normal,sun));
    vec3 sea=mix(through*uGrade,air,fresnel);
    float a=max(0.,dot(normalize(sun-ray),normal));
    float glint=pow(a,mix(1250.,97.,rough))*mix(2.1,.121,rough)+.096*pow(a,70.);
    vec3 tint=mix(vec3(1.,.42,.15),vec3(1.,.96,.83),smoothstep(.04,.5,sun.y));
    sea+=glint*light*tint;
    return mix(sea,vec3(.43,.57,.68)*uGrade,.53*(1.-exp(-dist*.0027)));
  }
  vec3 fieldLight() {
    float t = uTime*uSpeed;
    vec3 eye = uToField*(cameraPosition-vec3(0.,uGround,0.));
    vec3 line = vField-eye;
    vec3 ray=normalize(line);
    vec3 N=normalize(vNormalField+vec3(.00001));
    vec3 pigment=max(vec3(0.),vPigment);
    vec3 sun=normalize(uSun+vec3(.00001));
    if (uWater.x<.01) return pigment*(.44+.66*max(0.,dot(N,sun)))*uGrade;
    float d=wetPath(ray,length(line));
    float light=smoothstep(-.12,.41,sun.y)*(1.-.68*uStorm);
    vec3 key=normalize(vec3(sun.x*.75,sqrt(.44+.56*sun.y*sun.y),sun.z*.75));
    float depth=max(0.,uWater.x-vField.y);
    vec2 incidence=key.xz/key.y;
    float forward=max(0.,dot(ray,key));
    float zenith=smoothstep(-.45,.92,ray.y);
    vec3 water=mix(vec3(.005,.021,.053),vec3(.011,.33,.63),zenith*zenith);
    water+=vec3(.025,.145,.23)*pow(forward,5.);
    float optical = d * min(uExtinction.x,min(uExtinction.y,uExtinction.z));
    float distant = smoothstep(.95,2.76,optical);
    vec3 ret=vec3(0.);
    if(vKind>.5 && vKind<1.5) {
      // Snell window, from below. Resolve the solar path through multiple
      // ripples and return blue backscatter from total internal reflection.
      vec2 rip=reefSlope(vField.xz,t);
      vec3 waveNormal=normalize(vec3(rip.x,1.,rip.y));
      // Use the side of the displaced mesh actually seen by this eye,
      // including while the waterline runs across the field of view.
      if (cross(dFdx(vField),dFdy(vField)).y>0.) {
        return aboveWater(ray,waveNormal,sun,length(line),light);
      }
      float facing=dot(waveNormal,ray);
      float window=smoothstep(.625,.75,facing);
      vec3 sky=refract(ray,-waveNormal,1.333);
      float shine=max(dot(sky,sun),0.);
      vec3 border=mix(vec3(.016,.17,.28),vec3(.085,.65,.89),smoothstep(-.14,.12,rip.y));
      vec3 transmitted=vec3(.65,1.5,1.9)+light*vec3(2.8,3.9,4.8)*(pow(shine,12.)+15.*pow(shine,430.));
      ret=mix(border,transmitted,window);
    } else if(vKind>.5) {
      float diffuse=max(dot(key,N),0.);
      float sand=1.-step(.45,abs(vKind-2.));
      float kelp=step(10.5,vKind);
      float ridge=noiseAt(vField.xz*9.+vField.y);
      if (sand>.5) {
        // The source grain repeats on a regular grid far outside the
        // original seats. Preserve the pigmentation near the coral and
        // grow metre-scale, wind-combed bands across the outer shelf.
        vec2 p=vField.xz;
        float apron=smoothstep(9.,23.,length(p));
        float curl=noiseAt(p*.32);
        vec2 q=mat2(.786,.618,-.618,.786)*p;
        q.x+=1.2*curl+.69*sin(q.y*.95)+.23*sin(q.x*1.82+q.y*.52);
        float f=noiseAt(q*vec2(1.17,.61));
        float phase=q.x*14.+q.y*.46+2.*f;
        float detail=1.-smoothstep(1.,3.3,fwidth(phase));
        float lines=sin(phase)*detail;
        float feather=.36+.42*curl+.16*f;
        float diffuseSand=clamp(key.y+detail*.056*cos(phase),0.,1.);
        diffuse=mix(diffuse,diffuseSand,.94*apron);
        pigment=mix(pigment,vec3(.36,.332,.26)*(.84+.31*noiseAt(q*.115)),apron);
        pigment*=vec3(.16,.26,.31)*feather*(.75+.4*ridge+.15*lines);
      }
      if(abs(vKind-3.)<.45) {
        pigment*=.47+.19*ridge;
      }
      if(kelp>.5) {
        // Two-sided golden membranes with a central rib.
        diffuse=.22+.64*abs(dot(key,N));
        pigment*=.84+.36*ridge;
        pigment+=vec3(.26,.18,.04)*exp(-37.*abs(vLeafUV.y));
      }
      vec2 ca=vField.xz+incidence*depth;
      float net=surfacePattern(ca,t);
      vec2 c=2.35*ca+net+vec2(t*.12,-t*.13);
      float f1=noiseAt(c), f2=noiseAt(c*2.+vec2(t*.28,t*.23));
      float filaments=exp(-12.*abs(f1-f2));
      float focus=.16+uWater.y*(.14*net+.74*filaments*net);
      focus=mix(focus,.38,smoothstep(.48,1.95,optical));
      float fauna=float(vKind>3.5 && abs(vKind-7.)>.45 && vKind<10.5);
      float rim=pow(clamp(1.-abs(dot(ray,N)),0.,1.),3.);
      vec3 diffuseLight=vec3(.20,.23,.29)+.12*N.y;
      diffuseLight+=fauna*vec3(.28,.105,.042);
      diffuseLight+=light*vec3(.94,1.09,1.02)*diffuse*(.61+focus);
      ret=pigment*diffuseLight+rim*vec3(.014,.049,.07)*light;
      // Keep a little bounced blue light at night, with the strongest
      // silhouettes readable under a moonlit surface.
      ret+=pigment*(1.-light)*vec3(.03,.15,.27);
    }
    vec3 through=exp(-d*uExtinction*vec3(.44,.48,.56));
    // Use the same in-scattered radiance and the same finite beam
    // integral on the far surface, the shell and the bed. No hard edge.
    through *= 1.-distant;
    if(vKind<.5) through=vec3(0.);
    vec3 result=ret*through+water*(1.-through);
    // Short integration along the eye ray through a moving light field.
    // It samples one physical surface for the entire reef and both eyes.
    float shaft=0.;
    vec2 top=eye.xz+incidence*(uWater.x-eye.y);
    vec2 delta=(ray.xz-incidence*ray.y)*min(24.,d);
    for(int j=0;j<5;j++) {
      vec2 s=top+delta*(.12+.205*float(j));
      float b=noiseAt(s*.62+vec2(t*.115,-t*.11));
      shaft+=smoothstep(.44,.96,b)*noiseAt(s*1.55-vec2(.15*t,.12*t));
    }
    float lit=light*shaft*uWater.z*(1.-exp(-.135*d));
    result+=vec3(.055,.145,.25)*lit*(.063+.58*pow(forward,4.));
    vec3 adaptation=max(vec3(.125,.256,.375),mix(uGrade,sqrt(uGrade),.54));
    // Long blue twilight remains in the open water behind a dark reef.
    result+=vec3(.002,.021,.046)*(1.-light)*(1.-through);
    return result*adaptation;
  }
  void main(){
    vec3 color = fieldLight();
    float coverage = 1.;
    #ifdef SURFACE
      // A wave meeting a flat near plane looks like a straight cut.
      // Use a small domed port. The wet lip catches a narrow sky highlight,
      // then rolls into a darker band before the open water. The transmitted
      // part shows the actual reef, with independent coverage in each eye.
      vec3 nearLine = vField-uToField*(cameraPosition-vec3(0.,uGround,0.));
      float nearDistance = length(nearLine);
      if (nearDistance < 1.75*vLens) {
        vec2 slope = reefSlope(vField.xz,uTime*uSpeed);
        float cosine = abs(dot(normalize(nearLine),normalize(vec3(slope.x,1.,slope.y))));
        float wobble = dot(slope,vec2(.056,.092));
        float arc = (nearDistance/vLens-1.+wobble) * (8.+37.*cosine);
        if (arc <= -.86) discard;
        coverage = smoothstep(-.86,.62,arc);
        float catchLight = 1.-smoothstep(.0,.71,abs(arc-.22));
        float roll = smoothstep(.04,.81,arc)*(1.-smoothstep(.81,2.,arc));
        vec3 liquid = vec3(.018,.139,.25)*uGrade;
        color = mix(color,liquid,.67*roll);
        color += vec3(.125,.31,.33) * catchLight * uGrade;
      }
    #endif
    gl_FragColor=vec4(color,coverage);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
