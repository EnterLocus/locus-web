import * as THREE from 'three';
import { highBanks, type gradeCoast } from './Coast';

type Survey = NonNullable<ReturnType<typeof gradeCoast>>;
const { lerp, smoothstep } = THREE.MathUtils;

function hash(x: number, z: number) {
  const a = Math.imul(x, 73856093) ^ Math.imul(z, 19349663);
  const b = Math.imul(a ^ (a >>> 15), 0x27d4eb2d);
  return ((b ^ (b >>> 16)) >>> 0) / 4294967296;
}

function noise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z);
  const u = smoothstep(x-i,0,1), v = smoothstep(z-j,0,1);
  return lerp(lerp(hash(i,j),hash(i+1,j),u),lerp(hash(i,j+1),hash(i+1,j+1),u),v);
}

// The survey has a silhouette and a foreshore but nothing behind the
// canopy. Estimate a taper from the connected high ground, leaving the
// gaps between free-standing rocks open.
export function bankSections({toe, heights}: Survey) {
  const n = toe.length, step = 2*Math.PI/n;
  const high=highBanks(toe,heights);
  const sections = [];
  for(let i=0; i<n; ++i) {
    const d=toe[i];
    // Search a full taper length along each arc. Stopping at the
    // shorter vegetation kernel leaves a flat end wall in aerial views.
    const span = d ? Math.min(n,Math.max(22,Math.ceil(12/(step*d))+1)) : 0;
    let ridge=0, count=0, edge=span;
    if (d) {
      for (const sign of [-1,1]) {
        for (let j=0; j<span; ++j) {
          const k=(i+sign*j+n)%n;
          if (!toe[k]) { edge=Math.min(j,edge); break; }
          if(j>21) continue;
          const influence=Math.exp(-j*j/166);
          ridge+=Math.min(6,heights[k])*influence;
          count+=influence;
        }
      }
      ridge/=count;
    }
    const theta=i*step, x=Math.sin(theta), z=-Math.cos(theta);
    const weight = high[i]*smoothstep(ridge,.14,.45)*smoothstep(edge,1,14);
    // Use arc length rather than the number of samples for the tip.
    // The front of an island can end in a single row of low scrub.
    const run=(edge-1)*step*d;
    const reach=smoothstep(run,0.,12.);
    const brush = smoothstep(ridge,.67,3.22);
    const ripple = noise(x*27,z*27)*1.6+noise(x*7,z*7)*3.3-2.3;
    const size = (6.8 + 2.07 * ridge + ripple)*weight*(.21+.79*reach);
    const rock=!high[i] && heights[i]>0;
    sections.push({d,x,z,weight,size,brush,ridge,rock,h:heights[i],reach,start:.07+2.02*brush*reach});
  }
  return sections;
}

const vertexShader = /* glsl */ `
  #include <fog_pars_vertex>
  attribute vec3 soil;
  varying vec3 vSoil;
  varying vec3 vActual;
  varying vec3 vLocal;
  void main() {
    vSoil=soil;
    vActual=mat3(modelMatrix)*position;
    vLocal=position;
    vec4 mvPosition=modelViewMatrix*vec4(position,1.);
    gl_Position=projectionMatrix*mvPosition;
    #include <fog_vertex>
  }
`;
const fragmentShader = /* glsl */ `
  #include <fog_pars_fragment>
  varying vec3 vLocal;
  varying vec3 vSoil;
  varying vec3 vActual;
  uniform vec3 uShoreGrade, uShoreMoon;
  uniform highp sampler3D uCrown;
  uniform vec3 uSun;
  uniform float uStorm;
  float noiseAt(vec3 p) {
    return texture(uCrown,p*(1./48.)).r;
  }
  void main() {
    float exposure=vSoil.y;
    float h = vLocal.y;
    // Volumetric break-up prevents stretched stripes on near-vertical
    // brush. Mip levels integrate leaves at distance in each eye.
    vec3 q=vLocal.yzx;
    float tussock=noiseAt(q*1.7)-.5;
    float fringe=noiseAt(q*5.7)-.5;
    float foliage=noiseAt(q*13.5)-.5;
    float grain=noiseAt(q*25.7)-.5;
    float crown=smoothstep(.21,.38,vSoil.x+.57*tussock+.29*fringe+.13*foliage);
    vec3 sand=mix(vec3(.32,.282,.229),vec3(.762,.749,.703),
                  smoothstep(.0,.25,h))*(1.+.055*tussock+.024*fringe);
    vec3 green=mix(vec3(.014,.017,.004),vec3(.174,.182,.047),
                  clamp(.39+vSoil.z*.5+.93*tussock+.84*fringe+.70*foliage+.44*grain,0.,1.));
    vec3 normal=normalize(cross(dFdx(vActual),dFdy(vActual)));
    float rim=dot(normal,normalize(uSun+vec3(0.,.5,0.)));
    float lighting=(.57+.56*smoothstep(-.35,.98,rim+tussock+.54*fringe))*
                    (1.+.71*foliage+.51*grain);
    float diffuseSky=max(smoothstep(.09,.88,uStorm),1.-smoothstep(.02,.36,uShoreGrade.g));
    sand*=mix(vec3(1.),vec3(.63,.69,.76),diffuseSky);
    lighting=mix(lighting,.67+foliage*.32+grain*.24,diffuseSky);
    vec3 day=mix(sand,green*lighting,crown)*mix(exposure,.81,diffuseSky*.52);
    if(vSoil.x < -1.) {
      vec3 light=normalize(uSun+vec3(.001,.04,0.));
      float facet=max(dot(faceforward(normal,vec3(0.,-1.,0.),normal),light),0.);
      float quartz=smoothstep(.05,.43,fringe+.36*tussock+.18*grain);
      day=mix(vec3(.08,.051,.031),vec3(.233,.193,.145),quartz);
      day*=mix(.37+facet*(.93+.52*smoothstep(.1,.48,light.y)),.54+.23*abs(normal.y),diffuseSky)*(.74+foliage*.95+.52*grain);
      day*=.38+.62*smoothstep(.025,.30,h+.07*fringe);
    }
    float surf = smoothstep(-.05,.14,h);
    if (surf<.003) discard;
    vec3 moonlit = vec3(.004,.009,.019)+uShoreMoon*vec3(.046,.052,.064);
    gl_FragColor=vec4(day*max(uShoreGrade,moonlit),surf);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export function buildBackshore(survey: Survey, water: THREE.ShaderMaterial, small: boolean) {
  const sections=bankSections(survey);
  const p:number[]=[], soil:number[]=[], index:number[]=[];
  const m=small ? 25 : 48, skip=small ? 2 : 1;
  for(let i=0; i<=sections.length; i+=skip) {
    const {d,x,z,weight,size,brush,ridge,start,rock,h,reach}=sections[i%sections.length];
    if(!d) continue;
    const k=sections[(i-skip+sections.length)%sections.length];
    const connect=i>0 && k.d && (weight || k.weight);
    if (rock || (!weight && k.rock)) {
      // Round the back of each outcrop into the sea without capping
      // gaps between rocks. Retain the skyline of the measured face.
      const radius=.10+h*1.09;
      for(let j=0;j<=m;j++) {
        const t=j/m, r=d-.21*radius+2.22*t*radius;
        const u=x*r, v=z*r;
        const fracture=noise(u*6.9,v*6.9)-.5;
        const dome=Math.sqrt(Math.max(0, 1.-(t-.45)**2*4.72));
        const peak=(h+.18)*dome*(.95+.23*fracture);
        const vtx=p.length/3;
        p.push(u,peak-.18,v);
        soil.push(-2,1,fracture);
        if(i && k.d && (rock || k.rock) && j){
          const last=vtx-m-1;
          index.push(last-1,last,vtx-1,vtx-1,last,vtx);
        }
      }
      continue;
    }
    for(let j=0; j<=m; j++) {
      const t=j/m, r=d+start+t*size;
      const u=x*r, v=z*r;
      const rough=noise(u*.77,v*.77)-.5;
      const fade=smoothstep(t,0,.29)*(1-smoothstep(t,.56,1));
      const edge=noise(u*.44+5.,v*.26)-.5;
      const cover=smoothstep(r-d,1.1+3.98*reach,2.7+4.*reach)*
        (1-smoothstep(t,.47+edge*.29,.72+edge*.26));
      const bush=brush*cover;
      const leaf=noise(u*2.66,v*2.66)-.5;
      const peak=Math.min(.61,ridge*.32)+rough*.76+leaf*.33+edge*.95;
      // Interlocking rounded crowns. Their widths differ from their heights,
      // unlike extruding the silhouette from a flat panorama.
      let knoll=0;
      if (bush>.005) {
        const a=u*.53, b=v*.53;
        const cx=Math.floor(a), cz=Math.floor(b);
        for(let ii=cx-1;ii<=cx+1;ii++) for(let jj=cz-1;jj<=cz+1;jj++) {
          const du=(ii+hash(ii,jj)-a),dv=(jj+hash(jj,ii+43)-b);
          const h=hash(ii-12,jj+31);
          const radius=.44+.46*h;
          knoll=Math.max(knoll,(.35+.86*h)*Math.sqrt(Math.max(0,1-(du*du+dv*dv)/(radius*radius))));
        }
      }
      const y = -.22+weight*(fade*(.38+.57*reach+rough*.196+leaf*.093)+bush*Math.max(0,peak+knoll));
      const vtx=p.length/3;
      p.push(u,y,v);
      soil.push(cover*brush*(1.+rough*.43),1-(.47-.38*knoll)*bush+.11*leaf,(knoll-.4)*.62+rough*.55+leaf*.71);
      if(connect && j) {
        const last=vtx-m-1;
        index.push(last-1,last,vtx-1,vtx-1,last,vtx);
      }
    }
  }
  if(!index.length) return;
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
  g.setAttribute('soil',new THREE.Float32BufferAttribute(soil,3));
  g.setIndex(index);
  const volume=new Uint8Array(48**3);
  let seed=41863;
  for(let i=0;i<volume.length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    volume[i]=seed>>>24;
  }
  const crown=new THREE.Data3DTexture(volume,48,48,48);
  crown.format=THREE.RedFormat;
  crown.wrapS=crown.wrapT=crown.wrapR=THREE.RepeatWrapping;
  crown.generateMipmaps=true;
  crown.minFilter=THREE.LinearMipmapLinearFilter;
  crown.magFilter=THREE.LinearFilter;
  crown.needsUpdate=true;
  const mat=new THREE.ShaderMaterial({
    uniforms:{
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uCrown: {value:crown}, uSun: water.uniforms.uSunDir, uStorm: water.uniforms.uStorm,
      uShoreGrade: water.uniforms.uSkyTint, uShoreMoon: water.uniforms.uMoonLight,
    },
    vertexShader,fragmentShader,fog:true,side:THREE.DoubleSide,transparent:true,forceSinglePass:true,
  });
  const mesh=new THREE.Mesh(g,mat);
  mesh.name='Backshore';
  mesh.renderOrder=1.21;
  return {mesh, crown, shelf: shoalField(sections, small)};
}

/** Rasterise the union of cross-shore sections once, at load time.
 * The filtered single-channel field gives distance in water to the
 * closest sand or rock. This stays continuous around spits and gaps. */
export function shoalField(sections: ReturnType<typeof bankSections>, small: boolean) {
  const cells=small ? 256 : 384;
  // Red is distance offshore. Green measures proximity to a sandy
  // bank. The detached rocks should not have white rings of sand.
  const pixels=new Uint8Array(2*cells*cells);
  for(let i=0;i<pixels.length;i+=2) pixels[i]=255;
  const extent=new THREE.Box2();
  const reach=18;
  const rows=[];
  for(const {d,x,z,size,start,weight,ridge} of sections) {
    if (!d || !ridge) continue;
    const radius=Math.max(.25,.5*(size+start*weight));
    const a=x*(d+radius), b=z*(d+radius), r=radius+reach+.8;
    extent.expandByPoint(new THREE.Vector2(a-r,b-r));
    extent.expandByPoint(new THREE.Vector2(a+r,b+r));
    rows.push({a,b,radius,beach:weight});
  }
  const centre=extent.getCenter(new THREE.Vector2());
  const span=extent.getSize(new THREE.Vector2());
  const dx=span.x/cells, dz=span.y/cells;
  for(const {a,b,radius,beach} of rows) {
    // The broad penumbra supports a coarser grid than the ocean mesh.
    const x=(a-extent.min.x)/dx-.5, z=(b-extent.min.y)/dz-.5;
    const rx=(reach+radius)/dx, rz=(reach+radius)/dz;
    for(let j=Math.ceil(z-rz);j<=z+rz;++j) {
      const z2=(j-z)*(j-z)*dz*dz;
      for(let i=Math.ceil(x-rx); i<=x+rx;++i) {
        const dist=Math.sqrt(z2+(i-x)*(i-x)*dx*dx)-radius;
        const at=(j*cells+i)*2;
        pixels[at]=Math.max(0,Math.min(pixels[at],dist*255/reach+.5));
        if (beach) pixels[at+1]=Math.max(pixels[at+1],255*beach*(1-smoothstep(dist,2,9)));
      }
    }
  }
  const map=new THREE.DataTexture(pixels,cells,cells,THREE.RGFormat);
  map.minFilter=map.magFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  return {map,uv:new THREE.Vector4(centre.x,centre.y,1/span.x,1/span.y)};
}

export const bankGLSL = /* glsl */ `
  #ifdef BANK
    uniform sampler2D uBank;
    uniform vec4 uBankUV, uBankPose;
    vec2 bankProfile(vec2 p) {
      vec2 uv=p-uBankPose.xy;
      float c=uBankPose.z,s=uBankPose.w;
      uv=mat2(c,s,-s,c)*uv;
      uv=(uv-uBankUV.xy)*uBankUV.zw+.5;
      return texture2D(uBank,uv).rg*vec2(18.,1.);
    }
  #endif
`;
