import * as THREE from 'three';
import type { GroundFit } from './GroundFit';

// Individual grass clumps carry unique geometry. Batch the opaque leaf
// meshes by spatial cell so culling still works when looking into a Room.
// One vertex attribute keeps each original root and its travelling phase.
type Surface = THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
type Item = { mesh: Surface; pivot?: THREE.Vector3; phase: number; x: number; z: number };
interface Wind {
  wave: THREE.IUniform<number>;
  axis: THREE.Vector3;
  amplitude: number;
  travelling: boolean;
}

const bend = /* glsl */ `
  attribute vec4 rootPhase;
  uniform float gust;
  uniform vec3 hinge;
  uniform vec3 bendCoefficients;
  vec3 tilted(vec3 v,vec2 cs) {
    return cs.x*v + (1.-cs.x)*dot(hinge,v)*hinge + cs.y*cross(hinge,v);
  }
`;

function animated(source: THREE.MeshStandardMaterial, wind: Wind) {
  const material = source.clone();
  const w = (wind.travelling ? new THREE.Vector3(.2,.6,.2) : new THREE.Vector3(0,1,0)).multiplyScalar(wind.amplitude);
  // Toggling Room lights can compile a second shader for this material.
  // Bind the previously captured patch, never a later weather wrapper.
  const key = source.customProgramCacheKey();
  const prior=source.onBeforeCompile;
  material.customProgramCacheKey=()=>key+'-grove';
  material.onBeforeCompile = function(shader, renderer) {
    prior.call(this,shader,renderer);
    Object.assign(shader.uniforms,{
      gust:wind.wave,hinge:{value:wind.axis},bendCoefficients:{value:w}
    });
    shader.vertexShader=bend+shader.vertexShader
      .replace('#include <beginnormal_vertex>',`
        float g=sin(gust+rootPhase.w);
        float lean=step(0.,gust)*dot(bendCoefficients,vec3(1.,g,g*g));
        vec2 rotation=vec2(cos(lean),sin(lean));
        #include <beginnormal_vertex>
        objectNormal=tilted(objectNormal,rotation);
      `)
      .replace('#include <begin_vertex>',`
        vec3 transformed=tilted(position-rootPhase.xyz,rotation)+rootPhase.xyz;
      `);
  };
  return material;
}

// Bake glTF quantization transforms, not the animation. All inputs are
// indexed triangles with positive determinant and no extra attributes.
function combine(items: Item[], inverse: THREE.Matrix4, angle: number) {
  let count=0, n=0;
  for(const {mesh} of items){
    count+=mesh.geometry.attributes.position.count;
    n+=mesh.geometry.index!.count;
  }
  const pos=new THREE.BufferAttribute(new Float32Array(count*3),3);
  const nor=new THREE.BufferAttribute(new Float32Array(count*3),3);
  const tex=new THREE.BufferAttribute(new Float32Array(count*2),2);
  const pivot=items[0].pivot ? new THREE.BufferAttribute(new Float32Array(count*4),4) : null;
  const indices=count<65535?new Uint16Array(n):new Uint32Array(n);
  const matrix=new THREE.Matrix4(),normal=new THREE.Matrix3(),v=new THREE.Vector3();
  let base=0, dest=0, radius2=0;
  for (const {mesh,pivot:root,phase} of items) {
    const {position,normal:srcN,uv}=mesh.geometry.attributes;
    matrix.multiplyMatrices(inverse,mesh.matrixWorld);
    normal.getNormalMatrix(matrix);
    for(let i=0;i<position.count;i++){
      const k=base+i;
      v.fromBufferAttribute(position,i).applyMatrix4(matrix);
      pos.setXYZ(k,v.x,v.y,v.z);
      if(pivot && root) {
        pivot.setXYZW(k,root.x,root.y,root.z,phase);
        radius2=Math.max(radius2,v.distanceToSquared(root));
      }
      v.fromBufferAttribute(srcN,i).applyNormalMatrix(normal);
      nor.setXYZ(k,v.x,v.y,v.z);
      tex.setXY(k,uv.getX(i),uv.getY(i));
    }
    for(const index of mesh.geometry.index!.array) indices[dest++]=base+index;
    base+=position.count;
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',pos).setAttribute('normal',nor).setAttribute('uv',tex);
  geo.setIndex(new THREE.BufferAttribute(indices,1));
  if(pivot)geo.setAttribute('rootPhase',pivot);
  geo.computeBoundingSphere();
  // Keep the entire swept clump inside the frustum test, including gusts.
  geo.boundingSphere!.radius+=angle*Math.sqrt(radius2);
  return geo;
}

function eligible(node: THREE.Object3D): node is Surface {
  if(!(node instanceof THREE.Mesh) || node.children.length || node instanceof THREE.SkinnedMesh || node instanceof THREE.InstancedMesh
    || node.castShadow || node.receiveShadow || node.renderOrder || node.morphTargetInfluences
    || !(node.material instanceof THREE.MeshStandardMaterial) || node.material.transparent) return false;
  const g=node.geometry, a=g.attributes;
  return !!g.index && g.drawRange.start===0 && g.drawRange.count>=g.index.count &&
    !!a.position && !!a.normal && !!a.uv && Object.keys(a).length===3 && node.matrixWorld.determinant()>0;
}

// Keeping the first six metres in a single sphere would draw a large
// fraction of a dense meadow behind the user. Recursively split heavy cells,
// but leave sparse low-poly props together even on the small device profile.
function* cells(items:Item[], width:number, limit:number):Generator<Item[]> {
  const bins=new Map<string,Item[]>();
  for (const item of items) {
    const key=Math.floor(item.x/width)+','+Math.floor(item.z/width);
    const list=bins.get(key);
    if(list)list.push(item);
    else bins.set(key,[item]);
  }
  for (const group of bins.values()) {
    if(group.length<2)continue;
    const cost=group.reduce((n,{mesh})=>n+mesh.geometry.index!.count,0);
    if(width>.8 && cost>limit*3)yield* cells(group,width*.5,limit);
    else yield group;
  }
}

export function clusterLandscape(root: THREE.Object3D, stage: THREE.Group, terrain: Set<string>,
    ground: Pick<GroundFit,'conceal'>, phases: Map<THREE.Object3D,number>, wind: Wind, broadGroves=false) {
  // A wind-swept grove can span several trunks. Keep near clusters small,
  // and separate the land on opposite sides of the player. Oversized
  // crowns and high-cost groups keep their individual frustum tests.
  const batches=new Map<string,{width:number;items:Item[]}>();
  const maxRadius=broadGroves ? 17 : 4;
  const maxTriangles=broadGroves ? 15750 : 3600;
  const inverse=stage.matrixWorld.clone().invert();
  wind.axis.transformDirection(inverse);
  const center=new THREE.Vector3();
  root.traverse(mesh=>{
    if(!eligible(mesh))return;
    let pivot: THREE.Vector3|undefined, phase=0;
    for(let unit:THREE.Object3D|null=mesh;unit;unit=unit.parent) {
      if(terrain.has(unit.name) || (unit!==mesh && !unit.visible))return;
      if(phases.has(unit)){
        pivot=new THREE.Vector3().setFromMatrixPosition(unit.matrixWorld).applyMatrix4(inverse);
        phase=phases.get(unit)!;
      }
    }
    const geo=mesh.geometry;
    if(!geo.boundingSphere)geo.computeBoundingSphere();
    if(geo.boundingSphere!.radius*mesh.matrixWorld.getMaxScaleOnAxis()>maxRadius)return;
    center.copy(geo.boundingSphere!.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
    const width=broadGroves ? (Math.hypot(center.x,center.z)>23 ? 17 : 7) : 6;
    const key=[mesh.material.id,mesh.visible,!!pivot,width].join('/');
    const group=batches.get(key) ?? {width,items:[]};
    group.items.push({mesh,pivot,phase,x:center.x,z:center.z});
    batches.set(key,group);
  });
  const bending=new Map<THREE.MeshStandardMaterial,THREE.MeshStandardMaterial>();
  for(const group of batches.values())for(const items of cells(group.items,group.width,maxTriangles)){
    const {mesh,pivot}=items[0];
    let material=mesh.material;
    if(pivot){
      if(!bending.has(material))bending.set(material,animated(material,wind));
      material=bending.get(material)!;
    }
    const patch=new THREE.Mesh(combine(items,inverse,wind.amplitude),material);
    patch.name='Landscape patch';
    // Original units under the Room are only visible in View-only mode.
    if(!mesh.visible)ground.conceal(patch);
    stage.add(patch);
    for (const {mesh:m} of items) {
      const parent=m.parent;
      m.removeFromParent();
      if(parent && parent!==root && !parent.children.length)parent.removeFromParent();
    }
  }
}
