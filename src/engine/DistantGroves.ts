import * as THREE from 'three';

// Far beyond the walkable strand, hundreds of thousands of crossing
// conifer ribbons can each be smaller than a pixel in the headset. Cache
// their intrinsic colour and coverage at four depths, *without* any sky,
// sunlight or weather. The original close trees and all swaying groups stay
// meshes. Both eyes see the same world-space surface, even on a head turn.
type Tree = THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
const radii=[53,66,85,122];
const sweep=4.16, low=-.11, high=.67;
export const groveTextureWidth=2688;
const height=496;

const project = /* glsl */ `
  uniform float band;
  uniform mat3 texMatrix;
  uniform vec2 forward;
  varying vec2 vUv;
  varying float vSoft, vCatch;
  void main(){
    vec3 p=(modelMatrix*vec4(position,1.)).xyz;
    float r=length(p.xz);
    float x=atan(dot(p.xz,vec2(forward.y,-forward.x)),dot(p.xz,forward));
    float y=(p.y/r-(${low.toFixed(2)}))/${(high-low).toFixed(3)};
    vUv=(texMatrix*vec3(uv,1.)).xy;
    vec3 n=normalize(normalMatrix*normal);
    // Only an upturned branch can hold snow. Reverse the normals on
    // the back of a ribbon, as in the double-sided close tree material.
    vCatch=smoothstep(.21,.87,dot(n,p)>.0?-n.y:n.y);
    vSoft=.74+.5*abs(n.y)+.52*dot(n.xz,vec2(.52,-.85));
    gl_Position=vec4(2.*x/${sweep},(band+y)*.5-1.,r/140.-1.,1.);
  }
`;
const pigment = /* glsl */ `
  varying vec2 vUv;
  varying float vSoft, vCatch;
  uniform sampler2D image;
  uniform vec3 tint;
  uniform float cut;
  layout(location=1) out vec4 deposit;
  void main(){
    vec4 c=texture2D(image,vUv,-.46);
    if(c.a<cut)discard;
    gl_FragColor=vec4(sqrt(c.rgb*tint*max(vSoft,.0)),1.);
    deposit=vec4(vCatch);
  }
`;

function surface(layer: number, forward: THREE.Vector2) {
  const n=96;
  const g=new THREE.PlaneGeometry(1,1,n,1);
  const {position:p,normal,uv}=g.attributes;
  for(let i=0;i<p.count;i++){
    const a=(uv.getX(i)-.5)*sweep;
    const x=forward.x*Math.cos(a)+forward.y*Math.sin(a);
    const z=forward.y*Math.cos(a)-forward.x*Math.sin(a);
    const y=uv.getY(i);
    const r=radii[layer];
    p.setXYZ(i,r*x,r*(low+(high-low)*y),r*z);
    normal.setXYZ(i,.8*x,-.6,.8*z);
    uv.setY(i,(layer+y)/radii.length);
  }
  return g;
}

function crownMaterial(source: THREE.MeshStandardMaterial, image:THREE.Texture, deposit:THREE.Texture) {
  const m=new THREE.MeshStandardMaterial({
    map:image, side:THREE.BackSide, alphaTest:.48, alphaToCoverage:true, roughness:1
  });
  m.name='Distant crowns';
  const prior=source.onBeforeCompile, key=source.customProgramCacheKey();
  m.customProgramCacheKey=()=>key+'-crowns';
  m.onBeforeCompile=(shader,renderer)=>{
    prior.call(m,shader,renderer);
    shader.defines!.GROVE_LAYERS=1;
    shader.uniforms.groveCatch={value:deposit};
    shader.fragmentShader='uniform sampler2D groveCatch;\n'+shader.fragmentShader.replace('#include <map_fragment>',`
      vec4 forest=texture2D(map,vMapUv,-.25);
      vec3 wood=forest.rgb/max(.01,forest.a);
      diffuseColor=vec4(wood*wood,forest.a);
    `);
  };
  return m;
}

export function distantGroves(root: THREE.Group, stage: THREE.Group, moving: string[]) {
  const inverse=stage.matrixWorld.clone().invert();
  const groups:Array<{tree:Tree;layer:number}>=[];
  const forward=new THREE.Vector2();
  // Choose by surface and total cost. A file can interleave undergrowth,
  // bark and branch materials, or finish decoding them in any order.
  const counts=new Map<THREE.MeshStandardMaterial, number>();
  root.traverseVisible(n=>{
    if(isTree(n) && n.material.alphaTest && !(n.material instanceof THREE.MeshPhysicalMaterial)){
      counts.set(n.material,(counts.get(n.material)??0)+n.geometry.index!.count/3);
    }
  });
  const [source,cost]=[...counts].sort((a,b)=>b[1]-a[1])[0]??[];
  if(!source || cost<60000)return;
  let triangles=0;
  root.traverseVisible(n=>{
    if(!isTree(n) || n.material!==source || !n.parent || n.parent===root)return;
    for(let a: THREE.Object3D|null=n;a;a=a.parent)if(moving.some(p=>a!.name.startsWith(p)))return;
    const siblings=n.parent.children;
    if(!siblings.every(isTree) || siblings.filter(t=>t.material===source).length!==1)return;
    const box=new THREE.Box3();
    for(const t of siblings){
      if(!t.geometry.boundingBox)t.geometry.computeBoundingBox();
      const xform=inverse.clone().multiply(t.matrixWorld);
      box.union(t.geometry.boundingBox!.clone().applyMatrix4(xform));
    }
    const c=box.getCenter(new THREE.Vector3());
    const r=Math.hypot(c.x,c.z);
    if(r<46 || r>161 || box.max.y>r*.62 || box.min.y<r*low)return;
    const layer=r<58?0:r<74?1:r<104?2:3;
    for(const tree of siblings)groups.push({tree,layer});
    forward.add(new THREE.Vector2(c.x/r,c.z/r));
    triangles+=n.geometry.index!.count/3;
  });
  if(triangles<60000 || forward.lengthSq()<.1)return;
  forward.normalize();
  // A cluster which wraps behind the projection, extends into the next
  // band or approaches the observer must retain its original mesh. Test
  // before changing the graph. No scenery is cropped to fit a texture.
  const local=new THREE.Matrix4();
  const p=new THREE.Vector3();
  const limit=Math.cos(sweep/2-.02);
  const excluded=new Set<THREE.Object3D>();
  function fits(tree:Tree){
    if(!tree.material.map || tree.material.map.channel!==0)return false;
    const position=tree.geometry.getAttribute('position');
    local.multiplyMatrices(inverse,tree.matrixWorld);
    for(let i=0;i<position.count;i++){
      p.fromBufferAttribute(position,i).applyMatrix4(local);
      const r=Math.sqrt(p.x*p.x+p.z*p.z);
      if(r<37 || r>200 || p.y<(low+.011)*r || p.y>(high-.011)*r ||
         forward.x*p.x+forward.y*p.z<limit*r)return false;
    }
    return true;
  }
  for (const {tree} of groups)if(!fits(tree))excluded.add(tree.parent!);
  const selection=groups.filter(({tree})=>!excluded.has(tree.parent!));
  if(selection.reduce((sum,item)=>sum+item.tree.geometry.index!.count,0)<180000)return;
  const cache=new THREE.Scene();
  const camera=new THREE.Camera();
  const atlas=new THREE.WebGLRenderTarget(groveTextureWidth,height*radii.length,{
    count:2, minFilter:THREE.LinearMipmapLinearFilter, generateMipmaps:true
  });
  atlas.textures[1].format=THREE.RedFormat;
  atlas.textures[1].name='Branch snow retention';
  const originals=new THREE.Group();
  originals.visible=false;
  const pigments=new Map<string,THREE.ShaderMaterial>();
  for(const {tree,layer} of selection){
    const m=tree.material;
    const key=layer+':'+m.id;
    const map=m.map!;
    map.updateMatrix();
    if(!pigments.has(key))pigments.set(key,new THREE.ShaderMaterial({
      vertexShader:project, fragmentShader:pigment, side:THREE.DoubleSide,
      uniforms:{band:{value:layer},texMatrix:{value:map.matrix},image:{value:map},
        cut:{value:Math.min(.85,1.13*m.alphaTest)},tint:{value:m.color},forward:{value:forward}}
    }));
    const item=new THREE.Mesh(tree.geometry,pigments.get(key));
    item.matrixAutoUpdate=false;
    item.frustumCulled=false;
    item.matrix.multiplyMatrices(inverse,tree.matrixWorld);
    cache.add(item);
    originals.add(tree);
  }
  stage.add(originals);
  const material=crownMaterial(source,atlas.texture,atlas.textures[1]);
  for(const i of new Set(selection.map(g=>g.layer)))stage.add(new THREE.Mesh(surface(i,forward),material));
  // Only these buffers are staging data. Some GLBs also instance the
  // original geometry close to the observer, so release only unique ones.
  const temporary=new Set(selection.map(g=>g.tree.geometry));
  root.traverse(n=>{ if(n instanceof THREE.Mesh)temporary.delete(n.geometry); });
  let canvas: HTMLCanvasElement | undefined;
  let drawn=false;
  const invalidate=()=>{drawn=false;};
  return {
    warm(renderer:THREE.WebGLRenderer){
      if(drawn)return;
      if(!canvas){
        canvas=renderer.domElement;
        canvas.addEventListener("webglcontextrestored",invalidate);
      }
      const target=renderer.getRenderTarget(),xr=renderer.xr.enabled,auto=renderer.autoClear;
      const face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
      const color=renderer.getClearColor(new THREE.Color()),alpha=renderer.getClearAlpha();
      try{
        renderer.xr.enabled=false;
        renderer.setClearColor(0,0);
        renderer.autoClear=true;
        renderer.setRenderTarget(atlas);
        renderer.render(cache,camera);
        drawn=true;
        for(const geometry of temporary)geometry.dispose();
      }finally{
        renderer.setRenderTarget(target,face,level);
        renderer.setClearColor(color,alpha);
        renderer.autoClear=auto;
        renderer.xr.enabled=xr;
      }
    },
    dispose(){
      canvas?.removeEventListener("webglcontextrestored",invalidate);
      atlas.dispose();
      for (const m of pigments.values())m.dispose();
    }
  };
}

function isTree(n: THREE.Object3D):n is Tree{
  return n instanceof THREE.Mesh && !n.children.length && n.visible && n.geometry.index &&
    !!n.geometry.attributes.normal && !!n.geometry.attributes.uv && !n.morphTargetInfluences &&
    !(n instanceof THREE.InstancedMesh) && !(n instanceof THREE.SkinnedMesh) &&
    n.material instanceof THREE.MeshStandardMaterial && !!n.material.map && !n.material.transparent &&
    !n.castShadow && !n.receiveShadow;
}
