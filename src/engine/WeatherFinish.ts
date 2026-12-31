import { powderLight, snowHeight, snowProjection } from './Snowdrift';
import { fieldGLSL } from './ScalarField';
import * as THREE from 'three';

/** Share the precipitation height field. Test openness at real surface points
 * in metres, independently of screen resolution, view direction and eye. */
const surface = /* glsl */ `
  #ifdef LOCUS_BAY
    varying vec3 vBayPoint;
  #endif
  #ifdef PANE_ARC
    varying vec2 vGlassUV;
    uniform vec2 uSlipstream;
  #endif
  uniform sampler2D uRoof;
  uniform vec4 uRoofBounds;
  uniform float uRoofOn, uTime, uSnow, uPower, uWeatherOn, uLight;
  #ifdef ALPINE_TURF
    uniform sampler2D eaves;
    varying float vSnowDepth, vSnowRise;
    centroid varying vec2 vBankXZ;
  #endif
  float wxRandom(vec2 p){
    vec3 s = fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
    s += dot(s,s.yzx+33.33);
    return fract((s.x+s.y)*s.z);
  }
  ${fieldGLSL}
  float openToWeather(vec3 P,vec2 offset) {
    vec2 uv=(P.xz+offset-uRoofBounds.xy)*uRoofBounds.zw;
    if (uRoofOn<.5 || min(uv.x,uv.y)<0. || max(uv.x,uv.y)>1.) return 1.;
    ivec2 last=textureSize(uRoof,0)-1;
    float height=texelFetch(uRoof,min(last,ivec2(uv*vec2(last))+1),0).r;
    return 1.-smoothstep(.092,.286,height-P.y);
  }
  float skyAccess(vec3 p,vec2 offset) {
    #ifdef LOCUS_BAY
      // Roof hits live in the template frame. Snow grain, droplets and
      // wind remain in world space so there is no repeating texture.
      p=vBayPoint;
    #endif
    ivec2 extent=textureSize(uRoof,0);
    vec2 grid=(p.xz+offset-uRoofBounds.xy)*uRoofBounds.zw*vec2(extent-1)+.5;
    if(min(grid.x,grid.y)<0. || any(greaterThanEqual(grid,vec2(extent)))) return 1.;
    vec4 heights=texelFetch(uRoof,ivec2(grid),0);
    vec4 visible=1.-smoothstep(vec4(.092),vec4(.286),heights-p.y);
    vec2 f=fract(grid);
    return mix(mix(visible.r,visible.g,f.x),mix(visible.b,visible.a,f.x),f.y);
  }
`;

const settling = /* glsl */ `
  float frost=0., coat=0.;
  float grainWidth=0.;
  #ifdef ALPINE_TURF
    float bankShadow=0.;
  #endif
  #ifdef FIRN
    // These banks already consist entirely of snow. A second, patchy
    // deposit would read as dark soil underneath every passing flurry.
    if (uWeatherOn>.0 && uSnow<.5) {
      coat=.43*uPower;
      diffuseColor.rgb*=1.-.26*coat;
      roughnessFactor=mix(roughnessFactor,.39,coat);
    }
  #elif defined(GROVE_LAYERS)
    // The cylindrical proxy normal describes a whole hillside. Recover
    // the projected upward coverage from the actual twigs on that hill.
    if(uWeatherOn>.0) {
      float support=clamp(texture2D(groveCatch,vMapUv,-.25).r/max(forest.a,.02),0.,1.);
      if(uSnow>.5) {
        frost=.77*support*smoothstep(.21,.84,.86*uPower+.38*support);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.78,.855,.93),.86*frost);
      } else {
        diffuseColor.rgb*=1.-.25*support*(.24+.76*uPower);
      }
    }
  #elif defined(FINE_FOLIAGE)
    // A twig is narrower than the drift noise. Project the same powder
    // retention curve on its normal, just as for the cached crowns.
    if (uWeatherOn>.0) {
      float support=smoothstep(.21,.87,(transpose(mat3(viewMatrix))*nonPerturbedNormal).y);
      if (uSnow>.5) {
        frost=.69*support*smoothstep(.36,.98,.86*uPower+.21*support);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.78,.855,.93),.86*frost);
      } else {
        diffuseColor.rgb*=1.-.25*support*(.24+.76*uPower);
      }
    }
  #else
  if(uWeatherOn>.0) {
    mat3 toWorld = transpose(mat3(viewMatrix));
    // Take derivatives before coverage/slope branches split the quad.
    grainWidth=length(fwidth((toWorld*vViewPosition).xz));
    vec3 n = toWorld * nonPerturbedNormal;
    if (n.y>.16) {
      vec3 P = cameraPosition - toWorld * vViewPosition;
      #ifdef ALPINE_TURF
        // Use a covered sample for snow at grazing edges. Keep regular
        // interpolation for normal gradients and texture level of detail.
        if (uSnow>.5) P.xz=vBankXZ;
      #endif
      float windbreak=fieldNoise(P.xz*1.2);
      float exposed=1.;
      if (uRoofOn>.5) {
        vec2 x=vec2(.065+.16*windbreak,.056);
        vec2 z=vec2(x.y,-x.x);
        vec2 gust=.12*vec2(fieldNoise(P.xz*8.)-.5,fieldNoise(P.zx*11.)-.5);
        exposed=skyAccess(P,vec2(.046,-.023)+gust)*.32;
        exposed+=.17*(skyAccess(P,x+gust)+skyAccess(P,-x+gust)
                    +skyAccess(P,z+gust)+skyAccess(P,-z+gust));
      }
      #ifdef ALPINE_TURF
        if (uSnow>.5 && uRoofOn>.5) {
          vec2 uv=(vBankXZ-uRoofBounds.xy)*uRoofBounds.zw;
          vec2 boundary=(uv-clamp(uv,vec2(0.),vec2(1.)))/uRoofBounds.zw;
          float apron=length(boundary);
          if (apron<1.8) {
            vec2 cover=textureLod(eaves,uv,0.).rg;
            // Angular coverage of a raised deck in the sky hemisphere.
            // Snow lit predominantly by the sky still needs a contact edge.
            float d=apron+2.55*(1.-2.*cover.r);
            float horizon=d*inversesqrt(d*d+.094);
            float foot=smoothstep(-.075,.16,d);
            bankShadow=(.36*(1.-horizon)+.28*(1.-foot))*(1.-smoothstep(.95,1.8,apron));
            if (exposed<.99) {
              float recess=max(0.,cover.g*2.55-apron);
              float winds=fieldNoise(P.xz*.61+4.)+.42*(windbreak-.5);
              float reach=.34+uPower*(.61+1.34*winds);
              float drift=1.-smoothstep(.0,reach,recess+.24*(fieldNoise(P.xz*3.)-.5));
              exposed+=(1.-exposed)*drift*smoothstep(.20,.92,uPower)*.93;
            }
          }
        }
      #endif
      if (exposed>.05) {
        vec2 p=P.xz;
        float drift=.51*windbreak+.30*fieldNoise(p*4.4+P.y)+.19*fieldNoise(p*12.6);
        float coverage=exposed*smoothstep(.21,.87,n.y);
        if(uSnow>.5) {
          // Warp two directions of crystalline grain through a broad band
          // of settled snow. No axis of the wood shares the noise grid.
          vec2 q=p+vec2(.042,-.032)*drift;
          float flake=fieldNoise(mat2(92.,41.,-41.,92.)*q);
          float silt=fieldNoise(mat2(126.,-91.,91.,126.)*q);
          float grit=(.69*flake+.52*silt-.605)*(1.-smoothstep(.002,.012,grainWidth));
          float scuff=fieldNoise(mat2(24.,-13.,13.,24.)*q)-.5;
          float fine = drift+.15*grit + .068*scuff*(1.-smoothstep(.008,.046,grainWidth));
          float mass = .43+.36*coverage+fine+.64*uPower;
          #ifdef ALPINE_TURF
            float blanket=smoothstep(.0,.14,vSnowDepth);
            mass+=.15*blanket;
            // Distant patches follow whole slopes. Suppress the small
            // oscillations that alias into lines on the grazing horizon.
            float haze=smoothstep(.026,.41,grainWidth);
            float dune=.67*fieldNoise(p*.059)+.33*fieldNoise(p*.19);
            mass+=haze*(.53+.34*(dune-.5)-fine);
          #endif
          frost = smoothstep(1.28,1.83,mass)*pow(coverage,.76);
          #ifdef FROST_AT_NIGHT
            frost*=.48+.16*drift;
          #endif
          vec3 powder = vec3(.78,.855,.93)*(.87+.23*drift+.14*grit);
          diffuseColor.rgb=mix(diffuseColor.rgb,powder,.91*frost);
          metalnessFactor*=1.-frost;
          roughnessFactor=mix(roughnessFactor,.91,frost);
          normal=normalize(mix(normal,nonPerturbedNormal,.48*frost));
        } else {
          float grit=(fieldNoise(p*88.)-.5)*(1.-smoothstep(.008,.057,grainWidth));
          float rain = coverage*(.24+.76*uPower);
          coat = rain * smoothstep(.32,.89,.89*drift+.36*rain+.11*grit);
          roughnessFactor=mix(roughnessFactor,.126,coat*.9);
          diffuseColor.rgb *= 1.-.29*rain;
          normal=normalize(mix(normal,nonPerturbedNormal,coat*.59));
        }
      }
    }
  }
  #endif
`;

const ground = /* glsl */ `
  #ifdef ALPINE_TURF
    if (uSnow>.5) {
      // Even the sheltered grass is dormant and receives blue fill
      // from the bank. Preserve contact shadows at the foundation.
      float winter=smoothstep(.13,.89,uPower);
      float dry=dot(outgoingLight,vec3(.22,.7,.08));
      vec3 fill=vec3(.72,.83,1.)*(dry+.021*groundGrade.g);
      outgoingLight=mix(outgoingLight,fill,.94*winter);
    }
  #endif
  if (frost>0.) {
    // Ambient light scattered through the powder is independent of a dark
    // underlying base colour and does not turn a black stone into a lamp.
    #ifdef ALPINE_TURF
      ${powderLight}
    #elif defined(FROST_AT_NIGHT)
      outgoingLight += vec3(.069,.148,.271)*frost*uLight;
    #else
      outgoingLight += vec3(.32,.35,.38)*frost*uLight;
    #endif
  } else if (coat>0.) {
    vec3 eye = normalize(vViewPosition);
    float fres = pow(1.-clamp(dot(eye,normal),0.,1.),4.);
    float glint = (.04+.35*fres)*coat;
    outgoingLight = mix(outgoingLight, vec3(.19,.25,.32)*(.1+1.5*uLight),glint);
  }
  #ifdef ALPINE_TURF
    outgoingLight *= 1.-bankShadow*vec3(.95,.91,.85);
  #endif
`;

// Rain belongs to panes in the world. The lower edge of a drop catches
// the inverted sky, the upper edge the ground. Keep spectral glints sparse.
const beads = /* glsl */ `
  #ifndef PANE_ARC
    varying vec4 vFrameDistance;
  #endif
  vec3 bead(vec2 d,float radius,float footprint) {
    float r = length(d);
    float aa = max(.001*radius, .52*footprint);
    float coverage = (1.-smoothstep(radius-aa,radius+aa,r))
                  * min(1.,1.32*radius/max(.0001,footprint));
    vec2 n=d/max(.00001,radius);
    float spec = smoothstep(.62,.82,-n.y-.09*n.x);
    float base = .11+spec*.78+.18*(1.-smoothstep(.08,.81,length(n+vec2(.22,.32))));
    return vec3(coverage,coverage*base,0.);
  }

  vec3 drops(vec2 pos,float size,float pixel){
    vec2 p=pos*size, id=floor(p);
    vec2 d=fract(p)-.5;
    float seed=wxRandom(id);
    d+=vec2(wxRandom(id+4.71),wxRandom(id+2.45))*.64-.32;
    float life=fract(seed*26.2+uTime*(.064+.087*wxRandom(id+9.73)));
    d.y *= .94-.23*seed;
    // Surface tension narrows the upper end of a pinned bead.
    d.x *= 1. + clamp(d.y*1.75,-.095,.25) + .071*sin(16.*d.y+seed*39.);
    d.x += d.y*(wxRandom(id-2.4)-.5)*.26;
    float r=(.023+.079*seed*seed)*smoothstep(0.,.036,life);
    float keep=smoothstep(.12,.44,seed*uPower+.15*uPower);
    return bead(d,r,size*pixel)*keep*(1.-smoothstep(.69,1.,life));
  }

  vec3 trail(vec2 p,float pixel){
    float lane=floor(p.x*6.);
    float speed=.125+.13*wxRandom(vec2(lane,9.1));
    float slide=uTime*speed+wxRandom(vec2(lane,61.))*16.;
    slide+=.101*sin(slide*8.)+.035*sin(slide*3.);
    float row=floor(p.y+slide);
    float seed=wxRandom(vec2(lane,row));
    float x=(fract(p.x*6.)-.5)/6.+.124*(seed-.5);
    float y=fract(p.y+slide)-.5;
    x+=.0022*sin(p.y*32.+lane*48.)+.0011*sin(p.y*57.);
    float radius=(.0034+.0024*seed);
    vec3 head=bead(vec2(x,y*.42),radius,pixel);
    float track=smoothstep(.0,.021,y)*(1.-smoothstep(.09,.49,y))
                *(1.-smoothstep(.0005,.0032+pixel,abs(x)));
    float gate=smoothstep(.26,.65,uPower*seed+.21*uPower);
    return gate*(head+vec3(.19,.116,0.)*track*min(1.,.004/max(.0001,pixel)));
  }

  // Opening angle and distance to an overhang control how much driving
  // rain hits a wall. Interior dividers stay dry even when they are clear.
  float reach(vec3 P,vec2 side){
    return max(openToWeather(P,side),openToWeather(P,-side));
  }

  vec4 rainOnWindow(vec3 P,vec3 n){
    #ifdef PANE_ARC
      // Metres along a curved pane. Only moving rivulets are swept back.
      // Keep adhered beads registered to the glass at every throttle.
      vec2 plane=vGlassUV;
      float crossWind=dot(uSlipstream, vec2(n.z,-n.x));
    #else
      vec2 plane=vec2(abs(n.x)>.7 ? P.z : P.x, P.y);
      float crossWind=0.;
    #endif
    float footprint = max(length(dFdx(plane)), length(dFdy(plane)));
    float exposure = .24*reach(P,n.xz*.24)+.44*reach(P,n.xz*.76)+.32*reach(P,n.xz*1.7);
    float amount=exposure*(1.-smoothstep(.005,.017,footprint))*(1.-smoothstep(.28,.8,abs(n.y)));
    #ifndef PANE_ARC
      // Driving rain stops short of a recessed pane's jamb and lintel.
      // A dry edge also keeps water off the apparent face of a deep post.
      amount *= smoothstep(.063,.099,min(vFrameDistance.x,vFrameDistance.y))
              * smoothstep(.012,.027,vFrameDistance.z) * smoothstep(.026,.060,vFrameDistance.w);
    #endif
    vec3 lens=drops(plane,22.,footprint)+drops(plane.yx*vec2(-1.,1.),47.,footprint)*.64;
    lens+=trail(plane+vec2(crossWind*.048*(P.y-1.27),0.),footprint);
    float light=lens.y/max(.001,lens.x);
    return vec4(mix(vec3(.012,.018,.023),vec3(.88,1.04,1.26)*(.15+1.15*uLight),light),
                min(1.,lens.x)*amount*.9);
  }
`;
const glass = /* glsl */ `
  if(uWeatherOn>0. && uSnow<.5) {
    mat3 toWorld=transpose(mat3(viewMatrix));
    vec4 drop=rainOnWindow(cameraPosition-toWorld*vViewPosition,toWorld*nonPerturbedNormal);
    float alpha=mix(diffuseColor.a,1.,drop.a);
    outgoingLight=mix(outgoingLight,drop.rgb,drop.a/max(.0001,alpha));
    diffuseColor.a=alpha;
  }
`;

// A clear architectural pane transmits the scene already drawn behind it.
// Keep Fresnel, the window's own rain and a soft reflection of the actual
// interior. A zero-opacity rain carrier has no glass body to shade.
const clearPane = /* glsl */ `
  #include <common>
  #include <normal_pars_fragment>
  #include <fog_pars_fragment>
  #include <cube_uv_reflection_fragment>
  #include <envmap_common_pars_fragment>
  #include <envmap_physical_pars_fragment>
  varying vec3 vViewPosition;
  uniform float opacity;
  uniform vec3 diffuse;
  #ifdef ROOM_PANE
    uniform highp samplerCube uInterior,uLampShapes;
    uniform float uLampPower;
    uniform vec3 uWallMin,uWallMax,uProbeEye;
  #endif
  void main(){
    #include <normal_fragment_begin>
    vec4 diffuseColor=vec4(diffuse,opacity);
    vec3 outgoingLight=vec3(0.);
    #if !defined(RAIN_ONLY) || defined(ROOM_PANE)
      vec3 V=normalize(vViewPosition);
      float f=1.-clamp(dot(V,normal),0.,1.);
      float edge=f*f*f*f*f;
      #ifndef RAIN_ONLY
        vec3 reflected=getIBLRadiance(V,normal,.056);
        outgoingLight=diffuse*.46*uLight+reflected*(.045+.9*edge);
        #ifndef PANE_ARC
          // A thick cut edge absorbs more red than the face. Conserve its
          // coverage below one pixel instead of drawing a fixed outline.
          vec2 toEdge=min(vFrameDistance.xz,vFrameDistance.yw);
          float d=min(toEdge.x,toEdge.y);
          float footprint=max(.0001,fwidth(d));
          // Exposed low balustrades show the polished cut. On full-height
          // glazing it sits inside the timber or metal rebate.
          float exposed=1.-smoothstep(1.12,1.44,vFrameDistance.z+vFrameDistance.w);
          float cut=exposed*(1.-smoothstep(.004-.52*footprint,.012+.52*footprint,d))
                    *min(1.,.012/footprint);
          float lip=(1.-smoothstep(.0015,.0035+.46*footprint,d))*min(1.,.005/footprint);
          vec3 bevel=vec3(.004,.029,.024)*(.013+uLight)+reflected*.027;
          bevel+=lip*vec3(.5,.76,.81)*(.034+.65*uLight);
          outgoingLight=mix(outgoingLight,bevel,cut);
          diffuseColor.a=mix(diffuseColor.a,.77,cut);
        #endif
      #endif
      #ifdef ROOM_PANE
        mat3 rotation=transpose(mat3(viewMatrix));
        vec3 p=cameraPosition-rotation*vViewPosition;
        vec3 dir=rotation*reflect(-V,normal);
        vec3 start=clamp(p,uWallMin,uWallMax);
        vec3 farWall=mix(uWallMin,uWallMax,step(vec3(0.),dir));
        vec3 t=abs(farWall-start)/max(abs(dir),vec3(.00001));
        vec3 lookup=start+min(t.x,min(t.y,t.z))*dir-uProbeEye;
        vec4 room=textureLod(uInterior,lookup,1.25);
        vec3 lamp=textureLod(uLampShapes,lookup,.84).rgb;
        vec3 warm=vec3(1.,.63,.34);
        vec3 local=room.rgb*(.065*uLight+.24*warm*uLampPower)+lamp*uLampPower*1.45;
        #ifdef RAIN_ONLY
          // Only in low light. Fade the cabin reflection and the weather
          // film separately so switching off the lamps never erases rain.
          float lit=1.-smoothstep(.295,.65,uLight);
          outgoingLight=local;
          diffuseColor.a=lit*min(1.,uLampPower)*(.079+.133*edge)*max(room.a,lamp.r);
        #else
          outgoingLight+=local*(.35+edge);
          diffuseColor.a+=.054*room.a*edge;
        #endif
      #endif
    #endif
    ${glass}
    #include <opaque_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
    #include <premultiplied_alpha_fragment>
    #include <dithering_fragment>
  }
`;

/**
 * Distance from each of the four rebates in metres. Interpolate distances
 * separately so even a two-triangle pane stays wet in the middle. Keep
 * curved carriers on their authored arc-length parametrization.
 */
function measureRebates(mesh: THREE.Mesh) {
  const geometry = mesh.geometry;
  if (geometry.hasAttribute('frameDistance')) return;
  const p = geometry.getAttribute('position'), idx = geometry.index;
  const scale = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld);
  const distances = new Float32Array(p.count * 4).fill(1);
  // A single draw can contain an entire building's railings. Measure each
  // connected pane separately, joining coincident corners split for flat
  // normals. Vertices, indices and the draw count are unchanged.
  const parent = Uint32Array.from({length:p.count},(_,i)=>i);
  function find(i:number):number {
    while(parent[i]!==i) {
      parent[i]=parent[parent[i]];
      i=parent[i];
    }
    return i;
  }
  const corners = new Map<string,number>();
  for (let i=0;i<p.count;i++) {
    const key=`${p.getX(i)}/${p.getY(i)}/${p.getZ(i)}`;
    const twin=corners.get(key);
    if (twin===undefined) corners.set(key,i);
    else parent[i]=twin;
  }
  const count=idx?.count ?? p.count;
  for (let i=0;i+2<count;i+=3) {
    const a=find(idx ? idx.getX(i) : i);
    parent[find(idx ? idx.getX(i+1) : i+1)]=a;
    parent[find(idx ? idx.getX(i+2) : i+2)]=a;
  }
  const bounds=new Map<number,THREE.Box3>();
  const point=new THREE.Vector3();
  for (let i=0;i<p.count;i++) {
    const root=find(i);
    let box=bounds.get(root);
    if (!box) bounds.set(root,box=new THREE.Box3());
    box.expandByPoint(point.fromBufferAttribute(p,i).multiply(scale));
  }
  for (let i=0;i<p.count;i++) {
    const {min,max}=bounds.get(find(i))!;
    const x=max.x-min.x,z=max.z-min.z;
    if (Math.min(x,z)>.09 || Math.max(x,z)<=.26 || max.y-min.y<=.25) continue;
    const axis=x>=z?'x':'z';
    point.fromBufferAttribute(p,i).multiply(scale);
    distances[4*i]=point[axis]-min[axis];
    distances[4*i+1]=max[axis]-point[axis];
    distances[4*i+2]=point.y-min.y;
    distances[4*i+3]=max.y-point.y;
  }
  geometry.setAttribute('frameDistance', new THREE.BufferAttribute(distances, 4));
}

/** Bind after the lightmap and contact patches so hooks compose. No screen
 * texture or additional compositing pass is necessary. */
export function bindWeatherFinish(
  root: THREE.Object3D, uniforms: Record<string,THREE.IUniform>, interior?: Record<string,THREE.IUniform>,
) {
  const patched = new Set<THREE.MeshStandardMaterial>();
  root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      const pane = m.transparent && m.userData.locusArchitecturalGlass && m.opacity<.12;
      if (m.transparent && !pane && !m.userData.fadingGround && !m.userData.locusMist) continue;
      const curved = pane && m.userData.locusRainPath;
      if (pane && !curved) measureRebates(obj);
      if (patched.has(m)) continue;
      patched.add(m);
      const clear = pane && m.opacity<=.05 && m.roughness<=.04 && !m.map && !m.alphaMap &&
        !m.emissiveMap && !m.normalMap && !m.roughnessMap && !m.bumpMap && !m.envMap &&
        !m.emissive.getHex() && (!(m instanceof THREE.MeshPhysicalMaterial) ||
          !(m.transmission || m.clearcoat || m.iridescence || m.anisotropy));
      const film = clear && m.opacity===0;
      const prior = m.onBeforeCompile;
      const key = m.customProgramCacheKey();
      const cabin = film && curved && !!interior;
      const source = clear ? cabin ? '-cabin' : film ? '-film' : interior ? '-local' : '-plain' : '';
      m.customProgramCacheKey = () => key + source + (curved ? '-rain-arc' : pane ? '-rain-glass' : '-weather');
      m.onBeforeCompile = (shader,renderer) => {
        prior.call(m,shader,renderer);
        if(m.userData.fadingGround)shader.defines!.FROST_AT_NIGHT=1;
        Object.assign(shader.uniforms, uniforms);
        if (m.defines?.ALPINE_TURF) {
          shader.vertexShader = fieldGLSL + snowHeight + shader.vertexShader
            .replace('#include <project_vertex>', snowProjection);
        }
        if (pane) {
          if (curved) {
            shader.defines!.PANE_ARC = 1;
            shader.vertexShader = 'uniform float uWeatherOn, uSnow, uLight, uLampPower; varying vec2 vGlassUV;\n' + shader.vertexShader
              .replace('#include <project_vertex>', `
                #include <project_vertex>
                vGlassUV=uv;
                if ((uWeatherOn<.5 || uSnow>.5)${cabin ? ' && (uLampPower<=.0 || uLight>=.65)' : ''}) gl_Position=vec4(2.,2.,2.,1.);
              `);
          } else {
            shader.vertexShader = 'attribute vec4 frameDistance; varying vec4 vFrameDistance;\n' + shader.vertexShader
              .replace('#include <project_vertex>', '#include <project_vertex>\n vFrameDistance = frameDistance;');
          }
          if (clear) {
            if (film) shader.defines!.RAIN_ONLY=1;
            if (interior && (!film || cabin)) {
              shader.defines!.ROOM_PANE=1;
              Object.assign(shader.uniforms,interior);
            }
            shader.fragmentShader = surface + beads + clearPane;
            return;
          }
          shader.fragmentShader = surface + beads + shader.fragmentShader
            .replace('#include <opaque_fragment>',glass+'\n#include <opaque_fragment>');
          return;
        }
        shader.fragmentShader = surface + shader.fragmentShader
          .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n'+settling)
          .replace('#include <opaque_fragment>', ground+'\n#include <opaque_fragment>');
      };
      m.needsUpdate = true;
    }
  });
}
