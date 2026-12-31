import * as THREE from 'three';
import type { RoomManifest, Vec2 } from '../types/catalog';

interface Base {
  ring: Vec2[];
  bottom: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface WaterCut {
  box: THREE.Vector4;
  texture: THREE.DataTexture;
}

export const waterCutGLSL = /* glsl */ `
  uniform float uKeepOutEnabled;
  uniform vec4 uKeepOutBox;
  uniform highp sampler2D uFoundation;
  bool insideRoom(vec3 p) {
    if (uKeepOutEnabled < .5) return false;
    vec2 uv = (p.xz-uKeepOutBox.xy) / (uKeepOutBox.zw-uKeepOutBox.xy);
    if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) return false;
    return p.y >= texture2D(uFoundation,uv).r;
  }
`;

// Zero inside. For terrain outside the wall, grade the ground over the
// width of one or two triangles rather than cutting a visible hole.
function distance(ring: Vec2[], x: number, z: number): number {
  let inside = false, best = Infinity;
  for (let i = 0, j = ring.length-1; i < ring.length; j = i++) {
    const [ax,az] = ring[j], [bx,bz] = ring[i];
    const dx = bx-ax, dz = bz-az;
    if ((az > z) !== (bz > z) && x < ax + dx*(z-az)/dz) inside = !inside;
    const t = THREE.MathUtils.clamp(((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz || 1),0,1);
    best = Math.min(best,(ax+t*dx-x)**2 + (az+t*dz-z)**2);
  }
  return inside ? 0 : Math.sqrt(best);
}

/** The Room stays fixed. All samples, including rotated View meshes, are in
 * Room metres. Water and soil use the same multi-height foundation. */
export class GroundFit {
  private readonly bases: Base[];
  private readonly concealed: THREE.Object3D[] = [];
  private readonly changed: { position: THREE.BufferAttribute; before: Float32Array; after: Float32Array }[] = [];
  private cut?: WaterCut;
  private vista = false;

  constructor(room: RoomManifest, private readonly grade: number) {
    const { min,max } = room.bounds;
    const footprint = room.viewGroundFootprint;
    const rings: Vec2[][] = footprint?.polygons?.length ? footprint.polygons :
      [[[min[0],min[2]],[min[0],max[2]],[max[0],max[2]],[max[0],min[2]]]];
    this.bases = room.viewGroundKeepOut === false ? [] : rings.map((ring,i) => {
      const x = ring.map(v=>v[0]), z = ring.map(v=>v[1]);
      return { ring, bottom:footprint?.bottomHeightsMeters?.[i] ?? min[1],
        x0:Math.min(...x), z0:Math.min(...z), x1:Math.max(...x), z1:Math.max(...z) };
    });
  }

  get water(): WaterCut | null {
    if (!this.bases.length) return null;
    if (this.cut) return this.cut;
    const x0=Math.min(...this.bases.map(b=>b.x0)), z0=Math.min(...this.bases.map(b=>b.z0));
    const x1=Math.max(...this.bases.map(b=>b.x1)), z1=Math.max(...this.bases.map(b=>b.z1));
    if (!(x1>x0 && z1>z0)) return null;
    // Scan convert at about 2 cm. A raised platform can shade the water
    // without masking it. A narrow pier underneath it must still win.
    const size = (m:number)=>THREE.MathUtils.clamp(Math.ceil(m*50),32,1024);
    const width = size(x1-x0), height = size(z1-z0);
    const data = new Float32Array(width*height).fill(1e5);
    const column = (x:number)=>THREE.MathUtils.clamp(Math.ceil((x-x0)*width/(x1-x0)-.5),0,width);
    const cross: number[] = [];
    for (const b of this.bases) {
      for (let row=0; row<height; row++) {
        const z = z0+(row+.5)*(z1-z0)/height;
        if (z < b.z0 || z >= b.z1) continue;
        cross.length = 0;
        for (let i=0,j=b.ring.length-1; i<b.ring.length; j=i++) {
          const [ax,az]=b.ring[j], [bx,bz]=b.ring[i];
          if ((az>z)!==(bz>z)) cross.push(ax+(bx-ax)*(z-az)/(bz-az));
        }
        cross.sort((a,b)=>a-b);
        for (let i=0; i+1<cross.length; i+=2) {
          const end = column(cross[i+1]);
          for (let col=column(cross[i]); col<end; col++) {
            const k = row*width+col;
            data[k] = Math.min(data[k],b.bottom-.001);
          }
        }
      }
    }
    const texture = new THREE.DataTexture(data,width,height,THREE.RedFormat,THREE.FloatType);
    texture.needsUpdate = true;
    return this.cut = {box:new THREE.Vector4(x0,z0,x1,z1),texture};
  }

  lower(x:number,y:number,z:number):number {
    let target = y;
    for (const b of this.bases) {
      if (x < b.x0-1 || x > b.x1+1 || z < b.z0-1 || z > b.z1+1 || y < b.bottom-.035) continue;
      const d = distance(b.ring,x,z);
      if (d>=1) continue;
      // Walkable exterior steps can lie up to 30 cm below grade. Leave
      // room for the lowest tread plus the sloping ground between samples.
      // Some foundations go metres deeper, so never dig to their full depth.
      const limit = Math.max(this.grade-.36,b.bottom-.035);
      target = Math.min(target,THREE.MathUtils.lerp(limit,y,THREE.MathUtils.smoothstep(d,.25,1)));
    }
    return target;
  }

  fit(mesh: THREE.Mesh):void {
    const geometry = mesh.geometry;
    if (!this.bases.length || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || geometry.morphAttributes.position) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    if (!this.bases.some(b=>box.max.x >= b.x0-1 && box.min.x <= b.x1+1 &&
      box.max.z >= b.z0-1 && box.min.z <= b.z1+1 && box.max.y > b.bottom-.035)) return;
    const p = geometry.getAttribute('position');
    const delta = new THREE.Vector3(0,1,0).applyMatrix3(new THREE.Matrix3()
      .setFromMatrix4(mesh.matrixWorld).invert());
    const point = new THREE.Vector3();
    let position: THREE.BufferAttribute | undefined;
    for (let i=0; i<p.count; i++) {
      point.fromBufferAttribute(p,i).applyMatrix4(mesh.matrixWorld);
      const dy = this.lower(point.x,point.y,point.z)-point.y;
      if (dy>=-1e-5) continue;
      if (!position) {
        const before = new Float32Array(3*p.count);
        for (let j=0;j<p.count;j++) {
          before[3*j]=p.getX(j); before[3*j+1]=p.getY(j); before[3*j+2]=p.getZ(j);
        }
        const after = before.slice();
        position = new THREE.BufferAttribute(after,3);
        this.changed.push({position,before,after});
        // glTF may re-use a primitive on a second, distant island.
        mesh.geometry = geometry.clone().setAttribute('position',position);
      }
      position.setXYZ(i,p.getX(i)+dy*delta.x,p.getY(i)+dy*delta.y,p.getZ(i)+dy*delta.z);
    }
    if (position) {
      mesh.geometry.computeBoundingBox();
      mesh.geometry.boundingBox!.union(geometry.boundingBox!);
      mesh.geometry.boundingSphere = mesh.geometry.boundingBox!.getBoundingSphere(new THREE.Sphere());
    }
  }

  conceal(obj: THREE.Object3D):void {
    if (obj.visible) {
      this.concealed.push(obj);
      obj.visible = false;
    }
  }

  setVista(enabled:boolean):void {
    if (this.vista === enabled) return;
    this.vista = enabled;
    for (const obj of this.concealed) obj.visible = enabled;
    for (const {position,before,after} of this.changed) {
      position.array = enabled ? before : after;
      position.needsUpdate = true;
    }
  }

  dispose():void {
    this.cut?.texture.dispose();
  }
}
