import * as THREE from 'three';

/**
 * Dress a bare, emissive gas tray with fractured dark aggregate. Work in
 * metres in the source mesh so angled burners, shared materials and both
 * eyes agree. The emitter is still responsible for the gaps between chips.
 */
export function burnerBed(source: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>) {
  const glow = source.material;
  const shape = source.geometry;
  if (!shape.boundingBox) shape.computeBoundingBox();
  const box = shape.boundingBox!;
  const scale = source.getWorldScale(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).multiply(scale);
  const longX = size.x >= size.z;
  const length = longX ? size.x : size.z, width = longX ? size.z : size.x;
  if (!(length > .05 && width >= .018 && width < .5 && length < 4 && size.y >= 0 && size.y < .10 && scale.y > 0)) return;
  const p = shape.getAttribute('position');
  const tray = new THREE.BufferAttribute(new Float32Array(p.count*2),2);
  for (let i=0; i<p.count; i++) {
    tray.setXY(i, 2*(p.getX(i)-box.min.x)/(box.max.x-box.min.x)-1,
      2*(p.getZ(i)-box.min.z)/(box.max.z-box.min.z)-1);
  }
  shape.setAttribute('tray',tray);
  if (!lined.has(glow)) lineTray(glow);

  // Limit vertex work on a long ribbon. The smaller aggregate sits on
  // a second interlocking layer so a low seated eye never sees a glowing slab.
  const pitch = Math.max(THREE.MathUtils.clamp(width * .17, .014, .034), Math.sqrt(length*width/430));
  const nx = Math.ceil(length/pitch), nz = Math.ceil(width/pitch);
  const dx = length/nx, dz = width/nz;
  let seed = 72907 + nx*137 + nz;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const hull = new THREE.IcosahedronGeometry(1, 0);
  const vertices = hull.getAttribute('position');
  const count = vertices.count*nx*nz*2;
  const smooth = new THREE.BufferAttribute(new Float32Array(count*3),3);
  const pos = new THREE.BufferAttribute(new Float32Array(count*3),3);
  const colour = new THREE.BufferAttribute(new Float32Array(count*3),3);
  const heat = new THREE.BufferAttribute(new Float32Array(count),1);
  const q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3();
  const turn = () => (random()-.5)*Math.PI;
  // An irregular first layer supports the loose surface. Align the two
  // centres closely enough to share a vertical through their interiors.
  const centres = new Float32Array(nx*nz*2);
  const offset = vertices.count*nx*nz;
  const face = new THREE.Triangle(), hit = new THREE.Vector3();
  const down = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0,-1,0));
  function surface(start:number, top:boolean) {
    let edge = top ? -Infinity : Infinity;
    for (let i=start; i<start+vertices.count; i+=3) {
      face.a.fromBufferAttribute(pos,i);
      face.b.fromBufferAttribute(pos,i+1);
      face.c.fromBufferAttribute(pos,i+2);
      if (down.intersectTriangle(face.a,face.b,face.c,false,hit)) {
        edge = top ? Math.max(edge,hit.y) : Math.min(edge,hit.y);
      }
    }
    return edge;
  }
  let at = 0;
  for (const upper of [false,true]) for (let j=0; j<nz; j++) for (let i=0; i<nx; i++) {
    const cell = (j*nx+i)*2;
    const u = upper ? centres[cell]+(random()-.5)*.42*dx : (i+.5+(j%2-.5)*.29+(random()-.5)*.53)*dx;
    const w = upper ? centres[cell+1]+(random()-.5)*.38*dz : (j+.5+(random()-.5)*.51)*dz;
    if (!upper) {
      centres[cell] = u;
      centres[cell+1] = w;
    }
    const radial = (2*w/width-1)**2 + .28*(2*u/length-1)**2;
    const hot = (.15+1.9*random()**2.35)*Math.exp(-1.69*radial);
    const radius = upper ? .34+.51*random() : .66+.34*random();
    const tint = .0042+random()**2*.018;
    const height = (.32+.41*random()) * pitch + (upper ? 0 : .36*size.y);
    const hump = Math.min(1,width/.16)*(.76-.38*radial);
    const y = upper ? pitch*(hump+.59*(random()-.5)) : -.56*size.y+.25*pitch*(random()-.5);
    q.setFromEuler(e.set(turn(),turn(),turn()));
    for (let k=0; k<vertices.count; k++) {
      v.fromBufferAttribute(vertices,k).applyQuaternion(q);
      // Displace shared corners identically so no pinholes open on rotation.
      smooth.setXYZ(at, longX ? v.x : -v.z, v.y, longX ? v.z : v.x);
      v.multiplyScalar(1.+.23*Math.sin(11*v.x+7*v.y+5*v.z));
      const x = u - length/2 + v.x*dx*radius, z = w - width/2 + v.z*dz*radius;
      pos.setXYZ(at,longX ? x : -z,y+v.y*height,longX ? z : x);
      const ao = .65+.31*v.y;
      colour.setXYZ(at, tint*ao,tint*ao*.88,tint*ao*.77);
      heat.setX(at, hot*(.017+.82*(.58-.42*v.y)**3)*(upper ? 1 : 1.36));
      at++;
    }
    if (upper) {
      // Seat each chip at a real triangle contact, including in low-angle
      // views through the grate. This work runs only once on room entry.
      const begin = at-vertices.count;
      const x = u-length/2, z = w-width/2;
      down.origin.set(longX ? x : -z, 1, longX ? z : x);
      const gap = surface(begin,false)-surface(begin-offset,true);
      if (gap>0 && Number.isFinite(gap)) {
        for (let p=begin; p<at; p++) pos.setY(p,pos.getY(p)-gap-.0003);
      }
    }
  }
  hull.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',pos);
  geo.setAttribute('color',colour);
  geo.setAttribute('coal',heat);
  geo.computeVertexNormals();
  const normals = geo.getAttribute('normal');
  const m = new THREE.Vector3();
  for (let i=0;i<normals.count;i++) {
    m.fromBufferAttribute(normals,i).lerp(v.fromBufferAttribute(smooth,i),.57).normalize();
    normals.setXYZ(i,m.x,m.y,m.z);
  }
  geo.computeBoundingSphere();
  const basalt = new THREE.MeshStandardMaterial({roughness:.63,vertexColors:true,emissive:0xffffff});
  basalt.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute float coal; varying float vCoal; varying vec3 vRockP;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvCoal = coal; vRockP=(modelMatrix*vec4(position,0.)).xyz;');
    shader.fragmentShader = mineral + shader.fragmentShader.replace(
      '#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        vec3 cell = vRockP*290.;
        float footprint=length(fwidth(cell));
        vec4 chip=grit(cell*.46+1.);
        vec4 pits=grit(cell*1.12+11.);
        vec4 sand=grit(cell*2.81+5.);
        float coarse=1.-smoothstep(.32,1.4,footprint);
        float fine=1.-smoothstep(.14,.61,footprint);
        float dust=1.-smoothstep(.045,.27,footprint);
        float pocket=1.-smoothstep(.18,.45,pits.w);
        float rough=1.+coarse*(chip.w-.5)*.86+fine*(.22-pocket)+dust*(sand.w-.5)*.71;
        diffuseColor.rgb*=max(.12,rough);
        vec3 gradient=.41*coarse*chip.xyz+.63*fine*(.3+pocket)*pits.xyz+.37*dust*sand.xyz;
        gradient=mat3(viewMatrix)*gradient;
        normal=normalize(normal+gradient-dot(gradient,normal)*normal);
      `).replace('#include <lights_fragment_end>', `
        #include <lights_fragment_end>
        reflectedLight.directSpecular *= .24+.32*smoothstep(.47,.82,rough-1.);
        reflectedLight.directDiffuse *= .68;
        reflectedLight.indirectSpecular *= .39;
      `).replace(
      '#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance *= vec3(1.,.12,.007)*vCoal*clamp(rough,.13,1.8);`);
  };
  const stones = new THREE.Mesh(geo, basalt);
  stones.name = 'Burner aggregate';
  // The original tray may be in a scaled hierarchy.
  box.getCenter(stones.position);
  stones.position.y = box.max.y;
  stones.scale.set(1/scale.x,1/scale.y,1/scale.z);
  stones.receiveShadow = true;
  stones.renderOrder = -3;
  source.add(stones);
  const sync = () => { basalt.emissiveIntensity = glow.emissiveIntensity; };
  sync();
  return sync;
}

const mineral = /*glsl*/ `
varying vec3 vRockP;
varying float vCoal;
// Return value and analytic spatial gradient. The lighting stays attached
// to each chip and the last resolvable octave fades out before it sparkles.
vec4 gritHash(vec3 p) {
  vec4 h=dot(p, vec3(1.,43.,127.))+vec4(0.,1.,43.,44.);
  h=fract(h*.1031);
  h*=h+33.33;
  return fract(h*(h+h));
}
vec4 grit(vec3 p) {
  vec3 f=fract(p),w=f*f*(3.-2.*f);
  vec4 a=gritHash(floor(p));
  vec4 b=gritHash(floor(p)+vec3(0.,0.,1.));
  vec4 q=mix(a,b,w.z);
  vec2 wx=vec2(1.-w.x,w.x),wy=vec2(1.-w.y,w.y);
  vec2 v=mix(q.xz,q.yw,w.x);
  vec3 g=vec3(dot(q.yw-q.xz,wy),v.y-v.x,
        dot(b-a,wx.xyxy*wy.xxyy))*6.*f*(1.-f);
  return vec4(g,dot(v,wy));
}
`;

// Only the untextured bottom of an open gas burner receives this falloff.
// A textured, authored bed of charred timber bypasses the entire treatment.
const lined = new WeakSet<THREE.Material>();
function lineTray(mat: THREE.MeshStandardMaterial) {
  lined.add(mat);
  const prior = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key + '|burner';
  mat.onBeforeCompile = (shader,renderer) => {
    prior.call(mat,shader,renderer);
    shader.vertexShader = 'attribute vec2 tray; varying vec2 vTray;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvTray = tray;');
    shader.fragmentShader = 'varying vec2 vTray;\n' + shader.fragmentShader.replace(
      '#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        float border = max(abs(vTray.x),abs(vTray.y));
        totalEmissiveRadiance *= vec3(.89,.63,.25)*(1.-smoothstep(.53,1.,border));
        diffuseColor.rgb *= vec3(.12,.15,.21);`);
  };
}
