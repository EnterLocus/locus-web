import * as THREE from 'three';
import { TurfSurvey } from './Subsoil';
import { ViewFrustum } from './TerrainRange';
import { type GrassFootprint, plantedThroughFloor, grassLight } from './Grass';

// Short secondary growth. Each tuft is fixed to one of the original turf
// triangles. Carry both soil heights so switching the Room on/off can never
// leave tips hovering above a foundation or poking through the floor.
interface Tile { stems:number[]; bounds:THREE.Box3 }
const cell = 2.5;

function seedTiles(sources:Map<THREE.Mesh,THREE.BufferAttribute|THREE.InterleavedBufferAttribute>,small:boolean,survey:TurfSurvey) {
  let seed = 1712253;
  const rand = () => ((seed = Math.imul(seed,1664525)+1013904223 >>> 0) / 4294967296);
  const density = small ? 99 : 195;
  const radius = small ? 11 : 17;
  const tiles = new Map<number,Tile>();
  const a=new THREE.Vector3(), b=a.clone(), c=a.clone(), q=a.clone();
  for(const [mesh,before] of sources) {
    const g=mesh.geometry, uv=g.getAttribute('uv'), p=g.getAttribute('position');
    const map = (mesh.material as THREE.MeshStandardMaterial).map;
    if (!uv || !g.index || !map) continue;
    // KHR_texture_transform differs per primitive after quantisation.
    if(map.matrixAutoUpdate) map.updateMatrix();
    const m=map.matrix.elements;
    const w=mesh.matrixWorld.elements;
    for(let i=0; i<g.index.count; i+=3) {
      const j=g.index.getX(i), k=g.index.getX(i+1), l=g.index.getX(i+2);
      a.fromBufferAttribute(before,j).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(before,k).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(before,l).applyMatrix4(mesh.matrixWorld);
      if (Math.min(a.x,b.x,c.x)>radius || Math.max(a.x,b.x,c.x)<-radius ||
          Math.min(a.z,b.z,c.z)>radius || Math.max(a.z,b.z,c.z)<-radius) continue;
      const area=.5*Math.abs((b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x));
      const n=Math.floor(density*area+rand());
      const dy = (r:number) => p===before ? 0 :
        (p.getX(r)-before.getX(r))*w[1]+(p.getY(r)-before.getY(r))*w[5]+(p.getZ(r)-before.getZ(r))*w[9];
      const ya=dy(j), yb=dy(k), yc=dy(l);
      survey.include(a,b,c,ya,yb,yc);
      for(let s=0; s<n; s++) {
        const r=Math.sqrt(rand()), t=r*rand();
        const f=1-r, h=r-t;
        const x=f*a.x+h*b.x+t*c.x, z=f*a.z+h*b.z+t*c.z;
        const d=x*x+z*z;
        if (d>=radius*radius || d>(radius-4)**2 && rand()<THREE.MathUtils.smoothstep(Math.sqrt(d),radius-4,radius)) continue;
        const y=f*a.y+h*b.y+t*c.y, lower=f*ya+h*yb+t*yc;
        const u=f*uv.getX(j)+h*uv.getX(k)+t*uv.getX(l);
        const v=f*uv.getY(j)+h*uv.getY(k)+t*uv.getY(l);
        const key=Math.floor(x/cell)*256+Math.floor(z/cell);
        let tile=tiles.get(key);
        if(!tile) tiles.set(key,tile={stems:[],bounds:new THREE.Box3()});
        tile.stems.push(x,y,z,lower,m[0]*u+m[3]*v+m[6],m[1]*u+m[4]*v+m[7],rand());
        tile.bounds.expandByPoint(q.set(x,y,z)).expandByPoint(q.set(x,y+lower,z));
      }
    }
  }
  return tiles;
}

const vertex = plantedThroughFloor + /* glsl */ `
  #include <shadowmap_pars_vertex>
  uniform float radius, uTime, uStorm, uSnow;
  uniform sampler2D sod;
  uniform vec3 eye, uPanoramaGrade, uSunDir;
  attribute vec4 seed;
  attribute vec3 colourUV;
  varying vec3 light;
  void main(){
    vec3 g=seed.xyz;
    g.y+=roomOn*seed.w;
    if (onFloor(g)) {
      gl_Position=vec4(2.,2.,2.,1.);
      light=vec3(0.);
      return;
    }
    float f=colourUV.z;
    float d=length(g-eye);
    float fade=1.-smoothstep(radius*.57,radius,d);
    vec3 albedo=textureLod(sod,colourUV.xy,3.4).rgb;
    float fullness=smoothstep(.007,.085,albedo.g-albedo.b);
    float phase=dot(g.xz,vec2(1.74,.62))-uTime*2.27;
    float wind=.29*sin(phase)+.22*sin(dot(g.xz,vec2(3.2,-1.47))-uTime*3.9);
    float tuft=sin(5.2*g.x+sin(2.9*g.z))*sin(4.8*g.z+cos(3.3*g.x));
    vec2 r=vec2(cos(f*6.283),sin(f*6.283));
    float h=(.48+.54*f+.27*tuft)*mix(.05,1.,fullness)*fade;
    vec3 q=position;
    q.xz=mat2(r.x,r.y,-r.y,r.x)*q.xz;
    // Short growth lies in the lee of the taller stems.
    q.xz+=q.y*vec2(.25+(.41+.22*uStorm)*wind+.28*tuft,.18*wind-.19*tuft);
    q.y-=.007;
    // Fresh snow buries shorter stems first.
    float powder = smoothstep(.35,.91,uStorm)*uSnow;
    h *= 1.-smoothstep(.28+f*.25,.94+tuft*.06,powder);
    float sun=smoothstep(-.08,.36,uSunDir.y);
    float tip=clamp(position.y*14.,0.,1.);
    light=mix(albedo,vec3(.37,.35,.152),.17+.14*tip);
    light*=mix(.57,1.,smoothstep(.08,.5,uSunDir.y));
    light*=mix(vec3(.85,.93,.73),vec3(1.21,1.10,.86),f);
    light*=.65+tip*1.48;
    float winter=smoothstep(.31,.85,uStorm)*uSnow;
    float ice=powder*(.22+.58*f)*tip;
    // Wet straw is darker near the ground. Only the windward tips
    // catch a dusting, with the same exposure for all of one stalk.
    light=mix(light,vec3(1.01,.90,.69)*dot(light,vec3(.22,.7,.08)),.79*winter);
    light=mix(light,vec3(.53,.61,.73),ice);
    light*=uPanoramaGrade*mix(.033,1.34,sun*sun)*(1.-.73*uStorm);
    light*=mix(vec3(1.),vec3(.54,.71,.93),uStorm);
    light+=powder*(.23+.51*f+.26*tip)*uPanoramaGrade*vec3(.26,.34,.44)*sun;
    vec4 world=vec4(g+h*q,1.);
    gl_Position=projectionMatrix*viewMatrix*world;
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0]=directionalShadowMatrix[0]*world;
    #endif
  }
`;
const fragment = /* glsl */ `
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>
  ${grassLight}
  uniform vec3 uSunDir;
  uniform float uStorm;
  varying vec3 light;
  void main(){
    gl_FragColor=vec4(light*grassLight(smoothstep(-.08,.36,uSunDir.y),uStorm),1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function plantSward(stage:THREE.Group,
    sources:Map<THREE.Mesh,THREE.BufferAttribute|THREE.InterleavedBufferAttribute>,
    sky:THREE.ShaderMaterial, small:boolean, footprint:GrassFootprint) {
  if(!sources.size)return;
  const first=sources.keys().next().value!;
  const map=(first.material as THREE.MeshStandardMaterial).map;
  if (!map) return;
  const radius=small ? 4.9 : 6.72, eye=new THREE.Vector3();
  const {uTime,uStorm,uSnow,uSunDir,uPanoramaGrade}=sky.uniforms;
  const surface=new THREE.ShaderMaterial({
    vertexShader:vertex,fragmentShader:fragment,side:THREE.DoubleSide,
    lights:true,
    uniforms:{...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),sod:{value:map},uTime,uStorm,uSnow,uSunDir,uPanoramaGrade,
      eye:{value:eye},...footprint.uniforms,radius:{value:radius}}
  });
  const tuft:number[]=[];
  for(let i=0;i<6;i++) {
    const a=i*2.4;
    const dx=Math.cos(a),dz=Math.sin(a);
    const reach=.013+.037*(.5+.5*Math.sin(i*1.7));
    const y=.049+.044*(.5+.5*Math.cos(i*2.1));
    const w=(small ? .0057 : .0045)*(.9+.27*Math.sin(a));
    tuft.push(.012*dx-dz*w,0,.012*dz+dx*w,.012*dx+dz*w,0,.012*dz-dx*w,reach*dx,y,reach*dz);
  }
  const template=new THREE.Float32BufferAttribute(tuft,3);
  const grass:THREE.Mesh[]=[];
  const survey = new TurfSurvey();
  for(const {stems,bounds} of seedTiles(sources,small,survey).values()) {
    const g=new THREE.InstancedBufferGeometry();
    g.setAttribute('position',template);
    const roots=new THREE.InstancedInterleavedBuffer(new Float32Array(stems),7);
    g.setAttribute('seed',new THREE.InterleavedBufferAttribute(roots,4,0));
    g.setAttribute('colourUV',new THREE.InterleavedBufferAttribute(roots,3,4));
    g.instanceCount=roots.count;
    // Positions and bounds already live in Room coordinates.
    g.boundingBox=bounds.expandByScalar(.17);
    const mesh=new THREE.Mesh(g,surface);
    mesh.frustumCulled=false;
    mesh.name='Short grasses';
    stage.add(mesh);
    grass.push(mesh);
  }
  const eyes = new ViewFrustum();
  return {
    footprint,
    survey,
    setVista(enabled:boolean){footprint.uniforms.roomOn.value=enabled ? 0 : 1;},
    update(p:THREE.Vector3,camera:THREE.Camera,xr:THREE.ArrayCamera|null) {
      // At this point every short stem is at zero height. Keep only
      // the authored taller blades protruding through deep snow.
      if (uSnow?.value>.5 && uStorm?.value>=.91) {
        for (const mesh of grass) mesh.visible=false;
        return;
      }
      eye.copy(p);
      eyes.update(camera,xr);
      for (const mesh of grass) {
        const box=mesh.geometry.boundingBox!;
        mesh.visible=box.distanceToPoint(eye)<radius && eyes.intersects(box);
      }
    }
  };
}
