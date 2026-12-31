import * as THREE from 'three';

// The nearby turf is split into many quantised patches. At a steep angle
// even a sub-pixel join between patches can expose a distant mountainside.
// Put soil below this surface, including its lowest foundation cut. Keep
// the edge inside the surveyed meadow, not under clifftops or islands.
const radius = 9.5;
const sides = 32;
const cell = .5;
const size = 2 * radius / cell;

export class TurfSurvey {
  private readonly turf = new Uint8Array(size*size);
  private bottom = Infinity;
  private top = -Infinity;

  // Reuse the transformed positions and vertical cuts from planting.
  include(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, da:number, db:number, dc:number) {
    const x0 = Math.min(a.x,b.x,c.x), x1 = Math.max(a.x,b.x,c.x);
    const z0 = Math.min(a.z,b.z,c.z), z1 = Math.max(a.z,b.z,c.z);
    const x = Math.max(0,x0,-x1), z = Math.max(0,z0,-z1);
    if (x*x + z*z > radius*radius) return;
    this.bottom = Math.min(this.bottom,a.y+da,b.y+db,c.y+dc);
    this.top = Math.max(this.top,a.y,b.y,c.y);

    const first = (p:number) => Math.max(0,Math.ceil((p+radius)/cell-.5));
    const last = (p:number) => Math.min(size-1,Math.floor((p+radius)/cell-.5));
    const right = last(x1), back = last(z1);
    const bx=b.x-a.x, bz=b.z-a.z, cx=c.x-a.x, cz=c.z-a.z;
    const area = bx*cz-bz*cx;
    if (!area) return;
    for (let j=first(z0);j<=back;j++) {
      const v=(j+.5)*cell-radius-a.z;
      for (let i=first(x0);i<=right;i++) {
        const u=(i+.5)*cell-radius-a.x;
        const f=(u*cz-v*cx)/area, g=(v*bx-u*bz)/area;
        if (f>=0 && g>=0 && f+g<=1) this.turf[j*size+i]=1;
      }
    }
  }

  seal(stage: THREE.Group) {
    for (let j=0;j<size;j++) {
      for (let i=0;i<size;i++) {
        if (this.turf[j*size+i]) continue;
        const x=(i+.5)*cell-radius, z=(j+.5)*cell-radius;
        if (x*x+z*z<=radius*radius) return;
      }
    }
    if (!Number.isFinite(this.bottom)) return;
    return new Subsoil(stage,this.bottom-.06,this.top+.05);
  }
}

// A convex, opaque receiver gives the CPU a conservative visibility test.
// No depth readback, previous-frame query or assumptions about head motion.
export class Subsoil {
  private readonly surface: THREE.Mesh;
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private stereo = false;
  // Leave a margin inside the inscribed circle for rasterisation.
  private readonly inner2 = (radius*Math.cos(Math.PI/sides)-.1)**2;

  constructor(stage: THREE.Group, private readonly height: number, private readonly top: number) {
    this.surface = new THREE.Mesh(
      new THREE.CircleGeometry(radius,sides),
      new THREE.MeshBasicMaterial({ color:0x544d38 }),
    );
    this.surface.name = 'Subsoil';
    this.surface.rotation.x = -Math.PI*.5;
    this.surface.position.y = height-stage.position.y;
    this.surface.visible = false;
    stage.add(this.surface);
  }

  private above(eye: THREE.Vector3) {
    return eye.y > this.top && eye.x*eye.x+eye.z*eye.z < this.inner2;
  }

  update(cam: THREE.Camera, xr: THREE.ArrayCamera|null) {
    this.stereo = !!xr;
    if (xr && xr.cameras.length!==2) {
      this.surface.visible = false;
      return;
    }
    this.a.setFromMatrixPosition((xr ? xr.cameras[0] : cam).matrixWorld);
    if (xr) this.b.setFromMatrixPosition(xr.cameras[1].matrixWorld);
    this.surface.visible = this.above(this.a) && (!xr || this.above(this.b));
  }

  private behind(box: THREE.Box3, eye: THREE.Vector3) {
    // The top face projects farthest from the eye on this plane. If its
    // four corners are inside, the whole box must be hidden by the soil.
    const t=(eye.y-this.height)/(eye.y-box.max.y);
    const x=Math.max(Math.abs((1-t)*eye.x+t*box.min.x),Math.abs((1-t)*eye.x+t*box.max.x));
    const z=Math.max(Math.abs((1-t)*eye.z+t*box.min.z),Math.abs((1-t)*eye.z+t*box.max.z));
    return x*x+z*z < this.inner2;
  }

  covers(box: THREE.Box3) {
    return this.surface.visible && box.max.y<this.height-.03 && this.behind(box,this.a)
      && (!this.stereo || this.behind(box,this.b));
  }
}
