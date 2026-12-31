import * as THREE from 'three';
import { fireColours, fireworkScore, showSeconds, relativeTime } from '../core/fireworks';
import { festivalStars } from './FireworkStars';

/*
 * Launch, break and extinction are continuous functions of the show clock.
 * An angular radiance map, shared by the eyes and the reflection probe,
 * keeps gold embers stationary in world space when the viewer turns.
 */
const span = 'vec2(2.16420827, 1.43116999)'; // 124 × 82 degrees
const projection = `
  const vec2 span = ${span};
  vec2 angular(vec3 pos){
    return vec2(atan(pos.x,-pos.z),atan(pos.y,length(pos.xz))) / span + vec2(.5,0.);
  }
`;

export const displayGLSL = `
  uniform float uFireworks;
  vec3 firelight(vec3 ray) {
    vec2 uv = vec2(atan(ray.x,-ray.z),asin(clamp(ray.y,-1.,1.))) / ${span}+vec2(.5,0.);
    if(min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y)) <= 0.) return vec3(0.);
    // Average linear energy for distant ripples. The glow uses the actual
    // stars, so even a single falling cinder has a narrow optical halo.
    #ifdef SKY_PROBE
      vec3 v=textureLod(uDiscDetail,uv,2.5).rgb*2.8;
    #else
      vec3 v=textureLod(uDiscDetail,uv,0.).rgb;
    #endif
    v+=textureLod(uDiscDetail,uv,1.65).rgb*.37+textureLod(uDiscDetail,uv,3.8).rgb*.29;
    // A single coarse mip turns a new, intense shell into one bright
    // square. Integrate the same energy over a rotated four-tap kernel.
    vec2 tap=1./vec2(textureSize(uDiscDetail,0));
    vec2 d1=vec2(17.,14.)*tap, d2=vec2(-14.,17.)*tap;
    v+=.085*(textureLod(uDiscDetail,uv+d1,5.0).rgb+textureLod(uDiscDetail,uv-d1,5.0).rgb
            +textureLod(uDiscDetail,uv+d2,5.0).rgb+textureLod(uDiscDetail,uv-d2,5.0).rgb);
    float rim = smoothstep(0.,.031,min(min(uv.x,1.-uv.x),1.-uv.y));
    return v*rim*smoothstep(.0,.0018,uv.y);
  }
`;

const paths=`
  ${projection}
  uniform float uClock;
  uniform vec2 uPixels;
  attribute vec4 origin;    // metres, break time
  attribute vec4 velocity;  // m/s, linear drag
  attribute vec4 charge;    // lifetime, afterglow, size, family
  attribute vec4 hot;       // primary colour, random phase
  attribute vec4 cool;      // secondary colour, vertical acceleration
  varying vec4 light;
  varying vec3 local;

  vec3 trajectory(float s) {
    float k=velocity.w;
    float tau=(k<.001)?s:(1.-exp(-k*s))/k;
    vec3 p=origin.xyz+velocity.xyz*tau;
    p.y-=.5*cool.w*s*s;
    // The brief launch is steered by the mortar. Free stars drift in
    // a common crosswind, with a small unsteady burn superimposed.
    if(charge.w>=0.) {
      p.x+=.61*s*s;
      float noise=(.2+hot.w)*min(1.,s*s);
      p.xy+=noise*vec2(sin(s*4.3+4.*hot.w),cos(s*3.4+hot.w*33.));
    }
    float phase=hot.w*509.+s*(5.+hot.w*3.);
    p.xz+=vec2(sin(phase),cos(phase*.72))*min(s,.8)*.46;
    return p;
  }
  void main(){
    float t=uClock-origin.w;
    t-=${showSeconds}.0*floor(t/${showSeconds}.0+.5);
    float life=charge.x, tail=charge.y;
    if(t<0. || t>life+tail){
      gl_Position=vec4(2.,2.,2.,1.);
      return;
    }
    bool head=position.z>.5;
    float age=max(0.,t-tail*max(position.x,0.)*(head?0.:1.));
    float f=max(age,t-.41*tail)/life;
    float decay=(t-age)/tail;
    vec3 p=trajectory(age);
    vec2 centre=angular(p);
    vec2 delta=(angular(trajectory(age+.024))-centre)*uPixels;
    vec2 forward=delta*inversesqrt(max(dot(delta,delta),.00001));
    vec2 right=vec2(-forward.y,forward.x);
    float seed=hot.w;
    bool rising=charge.w<0.;
    float ember=step(1.,charge.w);
    float twinkle=.5+.5*sin(age*(12.+seed*9.)+201.*seed);
    float outFade=(1.-smoothstep(.63+.19*seed,1.,f));
    float glow=charge.z*(1.+.15*twinkle);
    // Asynchronous silver flashes, smoothed over more than one frame.
    if(charge.w>1.5) {
      float shimmer=.5+.5*cos(age*(17.+seed*12.)+seed*231.);
      glow*=mix(1.,.13+1.26*smoothstep(.36,.97,shimmer),smoothstep(.1,.39,t));
    }
    float scale=uPixels.x/1824.;
    float radius=max(.88,scale*glow);
    vec3 colour=mix(hot.rgb,cool.rgb,smoothstep(.31+.28*seed,.68+.21*seed,f));
    colour=mix(colour,vec3(1.,.77,.45),.28*(1.-smoothstep(.0,.22,age)));
    // Spent willow filaments burn out progressively. A single horizontal
    // cutoff here made the embers appear to hit a pane of glass.
    if(rising)outFade=1.-smoothstep(1.,1.035,f);
    else if(origin.y>7. && t>1.8) {
      float low=smoothstep(3.+seed*21.,14.+73.*seed,p.y);
      outFade*=mix(1.,low,smoothstep(1.8,3.9,t));
    }
    if(head){
      // A little optical bloom and a short shutter interval around the
      // core keep rapidly moving, very small points from aliasing.
      float width=max(2.6,4.3*radius);
      float len=width+min(4.,.18*length(delta));
      centre+=(right*position.y*width+forward*position.x*len)/uPixels;
      float pulse=mix(.82+.18*twinkle,.36+.64*twinkle,ember);
      light=vec4(colour,outFade*pulse*glow*.93);
      local=vec3(position.xy,-1.);
    } else {
      float width=max(.93,scale*glow*1.15);
      centre+=right*position.y*width/uPixels;
      float intensity=(rising?.68:mix(1.,.93,ember))*pow(max(.0,1.-decay),mix(1.45,1.,ember));
      intensity*=.88+.23*twinkle;
      vec3 trailing=mix(colour,vec3(1.,.24,.034),decay*(rising?.95:.31+.53*ember));
      light=vec4(trailing,outFade*intensity*glow*scale/width);
      local=vec3(position.y,seed*1000.+age*(rising?39.:24.+seed*12.),decay+.15*ember);
    }
    gl_Position=vec4(centre*2.-1.,0.,1.);
  }
`;
const streak=`
  varying vec4 light;
  varying vec3 local;
  float dust(float x) {
    vec2 hash=fract((floor(x)+vec2(.0,1.))*.1031);
    hash*=hash+31.32;
    hash=fract(hash*(hash+hash));
    return mix(hash.x,hash.y,smoothstep(.0,1.,fract(x)));
  }
  void main(){
    float I;
    if(local.z<0.){
      float r=dot(local.xy,local.xy);
      I=2.05*exp(-28.*r)+.105*exp(-4.2*r);
    }else{
      // Each ember has a position along the trajectory independent of
      // frame rate. Older parts of the trail break into isolated flecks.
      // Vary spacing and strength in path coordinates. Band-limit subpixel
      // sparks where the trail foreshortens to avoid a crawling pattern.
      float segment=dust(local.y*.29+37.);
      float fleck=dust(local.y*1.41+1.8*segment);
      float incandescent=smoothstep(.19,.85,fleck*.70+segment*.30);
      float resolved=1.-smoothstep(.58,1.25,fwidth(local.y));
      float grain=mix(1.,.043+1.91*incandescent*incandescent,
        smoothstep(.08,.73,local.z)*resolved);
      I=grain*exp(-4.6*local.x*local.x);
    }
    gl_FragColor=vec4(light.rgb*light.a*I,1.);
  }
`;

// One extra, low-frequency lobe per shell represents the flash scattered
// by the expanding cloud of residue. It drifts after the stars die out.
const hazeVertex=`
  ${projection}
  uniform float uClock;
  attribute vec4 centre;
  attribute vec4 tint;
  varying vec2 offset;
  varying vec4 emission;
  varying vec3 flow;
  varying float muzzle;
  void main(){
    float t=uClock-centre.w;
    t-=${showSeconds}.0*floor(t/${showSeconds}.0+.5);
    float f=1.-exp(-t*.83);
    vec3 p=centre.xyz+vec3(t*t*.63,2.*t,0.);
    float size=tint.w*(.39+f*1.36);
    vec2 uv=angular(p+vec3(position.xy*size,0.));
    gl_Position=vec4(uv*2.-1.,0.,1.);
    bool shore=centre.y<5.;
    muzzle=shore ? smoothstep(.0,.047,t)*exp(-4.7*t)+.084*exp(-1.87*t) : 0.;
    if (shore) {
      vec2 cap=vec2(position.x,position.y*.56);
      uv=angular(p+vec3(cap*size,0.));
      gl_Position=vec4(uv*2.-1.,0.,1.);
    }
    float I=shore?.39*exp(-t*2.3)*(1.-smoothstep(2.,3.,t)):.61*exp(-t*11.)+.079*exp(-.71*t);
    emission=vec4(mix(tint.rgb,vec3(1.,.83,.64),.33+exp(-7.*t)*.42)*I,
      (1.-smoothstep(3.,7.,t))*(.007+.014*exp(-abs(t-2.01)*.74)));
    flow=vec3(centre.x*.031,centre.w,t);
    offset=position.xy;
  }
`;
const hazeFragment=`
  uniform sampler2D uNoise;
  varying vec2 offset;
  varying vec4 emission;
  varying vec3 flow;
  varying float muzzle;
  void main(){
    float r=dot(offset,offset);
    if(r>1.) discard;
    vec2 p=offset*(.025+flow.z*.0014)+flow.xy+vec2(-.0012,.0007)*flow.z;
    float cloud=texture2D(uNoise,p).r*.55+texture2D(uNoise,2.28*p).r*.29+texture2D(uNoise,6.1*p).r*.16;
    cloud=smoothstep(.25,.76,cloud);
    vec3 fog=emission.rgb*(.28+cloud*1.18)+emission.w*vec3(.72,.78,1.)*cloud;
    vec2 base=offset*vec2(14.,19.);
    float d=dot(base,base);
    vec3 flash=vec3(1.21,.63,.22)*muzzle*(2.2*exp(-d)+.25*exp(-.11*d));
    gl_FragColor=vec4(fog*exp(-3.85*r)*(1.-r)+flash,1.);
  }
`;

class Batch {
  readonly geometry=new THREE.InstancedBufferGeometry();
  readonly buffer:THREE.InstancedInterleavedBuffer;
  readonly data:Float32Array;
  readonly mesh:THREE.Mesh;
  constructor(verts:number[],indices:number[],fields:string[],count:number,vertexShader:string,
      fragmentShader:string,uniforms:Record<string,THREE.IUniform>){
    const n=fields.length*4;
    this.data=new Float32Array(n*count);
    this.buffer=new THREE.InstancedInterleavedBuffer(this.data,n,1).setUsage(THREE.DynamicDrawUsage);
    fields.forEach((field,i)=>this.geometry.setAttribute(field,new THREE.InterleavedBufferAttribute(this.buffer,4,i*4)));
    this.geometry.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
    this.geometry.setIndex(indices);
    this.mesh=new THREE.Mesh(this.geometry,new THREE.ShaderMaterial({
      vertexShader,fragmentShader,uniforms,depthTest:false,depthWrite:false,
      blending:THREE.AdditiveBlending,transparent:true,toneMapped:false,
    }));
    this.mesh.frustumCulled=false;
  }
  upload(n:number){
    this.geometry.instanceCount=n/this.buffer.stride;
    this.mesh.visible=n!==0;
    if(!n)return;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0,n);
    this.buffer.needsUpdate=true;
  }
  dispose(){this.geometry.dispose(); (this.mesh.material as THREE.Material).dispose();}
}

const quad=[-1,-1,1, 1,-1,1, 1,1,1, -1,1,1], rect=[0,1,2,0,2,3];

export class Pyrotechnics {
  private readonly map:THREE.WebGLRenderTarget;
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.Camera();
  private readonly ribbons:Batch;
  private readonly smoke:Batch;
  private readonly clock={value:-1};
  private readonly stars=festivalStars();
  private readonly mask=new Uint8Array(fireworkScore.length);

  constructor(small:boolean,hdr:boolean,noise:THREE.IUniform){
    const width=small?1280:2048,height=Math.round(width*82/124);
    this.map=new THREE.WebGLRenderTarget(width,height,{
      type:hdr?THREE.HalfFloatType:THREE.UnsignedByteType,
      depthBuffer:false, generateMipmaps:true, minFilter:THREE.LinearMipmapLinearFilter,
    });
    this.map.texture.name='Fireworks · aerial radiance';
    const verts=[...quad], indices=[...rect], steps=small?15:23;
    for(let i=0;i<=steps;i++){
      const n=verts.length/3;
      verts.push(i/steps,-1,0,i/steps,1,0);
      if(i)indices.push(n-2,n-1,n,n,n-1,n+1);
    }
    this.scene.background=new THREE.Color(0);
    this.smoke=new Batch(quad,rect,['centre','tint'],fireworkScore.length,hazeVertex,hazeFragment,
      {uClock:this.clock,uNoise:noise});
    this.ribbons=new Batch(verts,indices,['origin','velocity','charge','hot','cool'],this.stars.peak,
      paths,streak,{uClock:this.clock,uPixels:{value:new THREE.Vector2(width,height)}});
    this.scene.add(this.smoke.mesh,this.ribbons.mesh);
  }

  private emit(time:number) {
    let changed=false;
    for(let i=0;i<fireworkScore.length;i++){
      const b=fireworkScore[i],t=relativeTime(time,b.time);
      const wall=b.form==='mineWall'||b.form==='cometWall';
      const flag=(t>=-b.flight && t<this.stars.blocks[i].end ? (t<0?1:2) : 0)
        | (t>=0 && t<(wall?3:7) ? 4 : 0);
      if(flag!==this.mask[i]){this.mask[i]=flag;changed=true;}
    }
    if(!changed && this.clock.value>=0)return;
    let stars=0,clouds=0;
    for(let i=0;i<fireworkScore.length;i++){
      if(!this.mask[i])continue;
      const b=fireworkScore[i];
      if(this.mask[i]&3){
        const block=this.stars.blocks[i], data=this.mask[i]&1 ? block.rising : block.stream;
        this.ribbons.data.set(data,stars);
        stars+=data.length;
      }
      if(this.mask[i]&4){
        const d=this.smoke.data;
        d[clouds++]=b.x;d[clouds++]=b.form==='cometWall'?b.height*.68:b.height;d[clouds++]=-b.distance;d[clouds++]=b.time;
        for(const c of fireColours[b.outer])d[clouds++]=c*(b.form==='cometWall'?.21:.71);
        d[clouds++]=b.form==='mineWall'?100:b.form==='cometWall'?b.radius*.55:b.radius;
      }
    }
    this.ribbons.upload(stars);
    this.smoke.upload(clouds);
  }

  draw(renderer:THREE.WebGLRenderer,time:number){
    if(this.clock.value===time)return this.map.texture;
    this.emit(time);
    this.clock.value=time;
    const saved=renderer.getRenderTarget(),xr=renderer.xr.enabled;
    const face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
    try {
      renderer.xr.enabled=false;
      renderer.setRenderTarget(this.map);
      renderer.render(this.scene,this.camera);
    } finally {
      renderer.xr.enabled=xr;
      renderer.setRenderTarget(saved,face,level);
    }
    return this.map.texture;
  }

  dispose(){this.map.dispose();this.smoke.dispose();this.ribbons.dispose();}
}
