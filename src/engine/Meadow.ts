import * as THREE from 'three';

// Some photographic terrain is a radial fan with the panorama baked to
// the one central eye. Its UVs collapse at the perimeter when the visitor
// walks past that eye. Only use this path for a complete, closed horizon.
export function radialSurvey(mesh:THREE.Mesh,stage:THREE.Group):THREE.BufferAttribute|undefined {
  const attr=mesh.geometry.getAttribute('position');
  const frame=stage.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
  const sample=new THREE.BufferAttribute(new Float32Array(3*attr.count),3);
  const bins=128,range=new Float32Array(bins);
  const p=new THREE.Vector3();
  for(let k=0;k<attr.count;k++) {
    p.fromBufferAttribute(attr,k).applyMatrix4(frame);
    const a=(Math.atan2(p.x,p.z)/(2*Math.PI)+.5)*bins;
    const j=Math.floor(a)%bins;
    range[j]=Math.max(range[j],Math.hypot(p.x,p.z));
    sample.setXYZ(k,p.x,p.z,a);
  }
  if(Math.min(...range)<4)return;
  for(let k=0;k<attr.count;k++) {
    const j=Math.floor(sample.getZ(k))%bins;
    const radius=(2*range[j]+range[(j+1)%bins]+range[(j+bins-1)%bins])*.25;
    sample.setZ(k,Math.hypot(sample.getX(k),sample.getY(k))/radius);
  }
  return sample;
}

// Sample detail from the two intact quadrants of the same photograph,
// in metres. Stagger the seams and distort the blend with the ground grain.
const detail = /* glsl */ `
  varying vec3 edgeFrame;
  vec2 tussocks(vec2 g){
    vec3 h=fract(g.xyx*vec3(.1151,.1213,.0973));
    h+=dot(h,h.yzx+19.3);
    return fract((h.xx+h.yz)*h.zy);
  }
  vec3 bankPatch(vec2 p,vec2 cell,vec2 dx,vec2 dy) {
    vec2 seed=tussocks(cell);
    vec2 start=mix(vec2(.25),vec2(.75),step(.5,seed.x));
    vec2 tc=start+.135*(p-cell)+.062*(seed-.5);
    return textureGrad(emissiveMap,tc,dx,dy).rgb;
  }
  vec3 bankColour(vec2 pos) {
    vec2 p=pos*.48;
    vec2 a=floor(p);
    vec2 f=fract(p);
    vec2 dx=.135*dFdx(p),dy=.135*dFdy(p);
    vec2 w=f*f*(3.-2.*f);
    vec3 c0=bankPatch(p,a,dx,dy),c1=bankPatch(p,a+vec2(1.,0.),dx,dy);
    vec3 c2=bankPatch(p,a+vec2(0.,1.),dx,dy),c3=bankPatch(p,a+vec2(1.),dx,dy);
    return mix(mix(c0,c1,w.x),mix(c2,c3,w.x),w.y);
  }
`;

export function finishMeadow(mesh:THREE.Mesh,stage:THREE.Group,sky:THREE.ShaderMaterial){
  const mat=mesh.material;
  if(!(mat instanceof THREE.MeshStandardMaterial) || mat.transparent || mat.map ||
      !mat.emissiveMap || mat.emissiveMap.channel!==0 || mat.color.getHex()!==0)return;
  const survey=radialSurvey(mesh,stage);
  if(!survey)return;
  mesh.geometry.setAttribute('ridge',survey);
  const turf=mat.clone();
  mesh.material=turf;
  turf.transparent=true;
  turf.forceSinglePass=true;
  turf.depthWrite=true;
  turf.userData.fadingGround=true;
  sky.defines.RIDGE_SKIRT=1;
  mesh.renderOrder=-2;
  const key=mat.customProgramCacheKey();
  turf.customProgramCacheKey=()=>key+'-meadow';
  turf.onBeforeCompile=(shader,renderer)=>{
    mat.onBeforeCompile.call(turf,shader,renderer);
    shader.vertexShader='attribute vec3 ridge; varying vec3 edgeFrame;\n'+shader.vertexShader
      .replace('#include <begin_vertex>','#include <begin_vertex>\nedgeFrame=ridge;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <emissivemap_pars_fragment>', '#include <emissivemap_pars_fragment>\n'+detail)
      .replace('#include <emissivemap_fragment>', /* glsl */ `
        vec3 tuft=bankColour(edgeFrame.xy)*vec3(1.22,1.29,1.48);
        float grain=smoothstep(.004,.032,tuft.g);
        vec3 original=texture2D(emissiveMap,vEmissiveMapUv).rgb;
        totalEmissiveRadiance*=mix(original,tuft,.32+.68*smoothstep(.09,.5,edgeFrame.z));
        float edge=edgeFrame.z+(.46-grain)*.165;
        diffuseColor.a*=1.-smoothstep(.48,.90,edge);
      `);
  };
}
