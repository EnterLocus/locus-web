import * as THREE from 'three';
import type { CloudSea } from '../types/catalog';

// Smooth unions of overlapping lobes on a torus. R and G are independent
// density sources for the weather front and its wind-sheared wisps. Generate
// once per deck, so both eyes can take filtered samples at any distance.
export function cloudDensity(size = 512) {
  let seed = 62183;
  const jitter = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
  const bytes = new Uint8Array(size * size * 4);
  const field = new Float32Array(size * size);
  for (let channel = 0; channel < 2; channel++) {
    field.fill(0);
    for (const [scale, gain] of [[5,.58],[12,.26],[27,.11],[58,.05]]) {
      const lobes = new Float32Array(size * size);
      const r = size/scale;
      for (let i = 0; i < scale * scale * 2; i++) {
        const x = jitter()*size, y = jitter()*size;
        const h = .58+.42*jitter(), radius = r*(.52+.52*jitter());
        const inv = 1/(radius*radius);
        for (let iy = Math.floor(y-radius); iy <= y+radius; iy++) {
          const row=((iy+size)%size)*size, d=(iy-y)**2 * inv;
          for (let ix = Math.floor(x-radius); ix <= x+radius; ix++) {
            const k = row+(ix+size)%size;
            const height = h-d-(ix-x)**2 * inv;
            if (height <= 0) continue;
            const a = lobes[k];
            const diff = Math.max(0,.27-Math.abs(a-height));
            lobes[k] = Math.max(a,height)+diff*diff/1.08;
          }
        }
      }
      for (let k = 0; k < lobes.length; k++) field[k] += lobes[k]*gain;
    }
    for (let k = 0; k < field.length; k++) bytes[4*k+channel] = Math.min(255, Math.round(field[k]*255));
  }
  // Encode the gradient of the coarse layer for directional shadowing.
  // Each sample can then evaluate the source and the light-facing slope
  // without another set of dependent texture reads along the light ray.
  const at=(x:number,y:number)=>bytes[4*(((y+size)%size)*size+(x+size)%size)];
  const grad=(a:number,b:number)=>Math.max(0,Math.min(255,128+(b-a)*3));
  for (let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const i=4*(y*size+x);
    bytes[i+2]=grad(at(x-2,y),at(x+2,y));
    bytes[i+3]=grad(at(x,y-2),at(x,y+2));
  }
  const t = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  t.wrapS=t.wrapT=THREE.RepeatWrapping;
  t.generateMipmaps=true;
  t.magFilter=THREE.LinearFilter;
  t.minFilter=THREE.LinearMipmapLinearFilter;
  t.needsUpdate=true;
  return t;
}

export function addCloudDeck(s: CloudSea, mat: THREE.ShaderMaterial, yaw:number,
  ground:number, textures:THREE.Texture[]) {
  const map=cloudDensity();
  textures.push(map);
  const rotation=new THREE.Matrix4().makeRotationY(-yaw);
  const a=s.windTowardDegrees*Math.PI/180;
  mat.defines.CLOUD_STEPS = 7+Math.min(6,Math.max(0,Math.round(s.shellCount??4)));
  Object.assign(mat.uniforms,{
    uDeckTex:{value:map},
    uDeckFrame:{value:new THREE.Matrix3().setFromMatrix4(rotation)},
    uDeck:{value:new THREE.Vector4(ground+s.altitudeMeters, s.reliefMeters, s.shellHeightMeters??6.5, s.coverage??.85)},
    uWind:{value:new THREE.Vector4(Math.sin(a)*s.windMetersPerSecond,-Math.cos(a)*s.windMetersPerSecond,
      1/(s.macroTileMeters??340),1/(s.detailTileMeters??92))},
    uDeckOptics:{value:new THREE.Vector4(s.opacity??.96, s.selfShadow??1.25, s.silverLining??1.35, s.exposure??1.08)},
    uDeckTint:{value:new THREE.Vector3(...(s.cloudTint??[1,.99,.97]))},
  });
}

export const cloudDeckGLSL=/* glsl */`
#ifdef CLOUD_STEPS
  uniform sampler2D uDeckTex;
  uniform mat3 uDeckFrame;
  uniform vec4 uDeck, uWind, uDeckOptics;
  uniform vec3 uDeckTint;
  // Trilinear footprints grow at grazing incidence. They also prevent
  // sparkle in the distance when the viewer turns or the wind changes.
  vec3 billow(vec2 p, float y, float lod) {
    vec4 big=textureLod(uDeckTex,p*uWind.z*.53,lod);
    vec2 fine=mat2(.8,-.6,.6,.8)*p*uWind.w*.72;
    fine+=vec2(.065,-.037)*y+uTime*vec2(.0029,-.0017);
    vec4 lace=textureLod(uDeckTex,fine,lod+1.95);
    float H=1.55*(big.r-.54)+.41*(big.g-.53)+.38*(lace.r-.5)+.16*(lace.g-.5);
    vec2 gradient=(big.ba-.502)*1.7+mat2(.8,.6,-.6,.8)*(lace.ba-.502)*.81;
    return vec3(H,gradient);
  }
  vec3 cloudBank(vec3 dir, vec3 background, inout float deckCover) {
    vec3 eye=uDeckFrame*cameraPosition;
    float vertical=eye.y-uDeck.x;
    float side=vertical>0.?1.:-1.;
    float facing=-dir.y*side;
    if(facing<=0.) return background;
    float distanceToDeck=abs(vertical);
    float reach=distanceToDeck/max(.001,facing);
    vec3 sun=uSunDir;
    float daylight=smoothstep(-.13,.14,sun.y);
    float warm=exp(-28.*sun.y*sun.y);
    float forward=max(dot(dir,sun),0.);
    float halo=pow(forward,13.);
    float night=uNightSkyVis;
    vec3 air=proceduralDaySky(vec3(dir.x,0.,dir.z),sun)*uDaySkyIntensity;
    air+=night*vec3(.015,.026,.055);
    float fog=1.-exp(-.00124*reach);
    if(fog>.98) {
      float edge=smoothstep(0.,.021,facing);
      deckCover=max(deckCover,edge);
      return mix(background,air,edge);
    }

    float relief=uDeck.y;
    float layer=relief*1.23+uDeck.z;
    float lod=log2(max(1.,.00092*reach*uWind.z*512.));
    vec2 front=eye.xz-uWind.xy*uTime;
    vec3 key=mix(vec3(.37,.51,.78),mix(vec3(1.16,1.08,.96),vec3(1.86,1.04,.48),warm),daylight);
    vec3 sky=mix(vec3(.19,.28,.54),vec3(.34,.44,.64),daylight);
    sky=mix(sky,vec3(.39,.31,.42),warm*.74);
    vec3 col=vec3(0.);
    float transmission=1.;
    const float ds=1.78/float(CLOUD_STEPS);
    // Front-to-back samples in metres. No eye-dependent or temporal jitter.
    for (int i=0; i<CLOUD_STEPS; ++i) {
      float h=.89-(float(i)+.5)*ds;
      float along=(distanceToDeck-h*layer)/facing;
      if(along<=0.) continue;
      vec2 q=front+dir.xz*along;
      vec3 mound=billow(q,h,lod);
      float H=mound.x;
      float grad=H-h*layer/relief+.77*(uDeck.w-.82);
      float amount=smoothstep(-.13,.27,grad);
      if (amount<.001) continue;
      float a=1.-exp(-amount*ds*(4.8+uDeck.z*.16)/max(.4,facing));
      float slope=dot(sun.xz,mound.yz);
      float shade=max(0.,slope+.05-.24*sun.y*side);
      float direct=exp(-uDeckOptics.y*(1.68*shade+max(.0,grad)*.94));
      float height=smoothstep(-.65,.52,h);
      float edge=pow(1.-amount,2.)*uDeckOptics.z;
      float grazing=.59+.61*max(0.,sun.y*side)+.45*max(0.,-slope);
      float light=direct*grazing*(.29+.91*height)+edge*(.12+halo*1.43);
      vec3 sampleLight=sky*(.51+.57*height)+key*light;
      col+=transmission*a*sampleLight;
      transmission*=1.-a;
      if(transmission<.012) break;
    }
    col+=transmission*sky*.55;
    col*=uDeckTint*max(vec3(.041,.062,.131),uPanoramaGrade)*uDeckOptics.w;
    col*=1.-.22*uStorm;
    vec3 haze=mix(col,air,fog);
    float weight=uDeckOptics.x*smoothstep(.0,.018,facing);
    deckCover=max(deckCover,weight*max(1.-transmission,fog));
    return mix(background,haze,weight);
  }
#endif
`;
