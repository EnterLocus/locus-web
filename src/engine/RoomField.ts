import * as THREE from 'three';
import type { Bounds3 } from '../types/catalog';

/**
 * One survey of the static Room for both navigation and weather. Standable surfaces
 * and clearance must be queried at the current floor, not just at the roof. Keep a
 * vertical bitset per column and a separate top surface for rain/snow on the GPU.
 */
export class RoomField {
  readonly spacing: number;
  readonly width: number;
  readonly depth: number;
  readonly roof: Float32Array;
  private readonly rows: number;
  private readonly solids: Uint32Array;
  private readonly support: Uint32Array;
  private readonly step = 0.05;

  private movingSolids?: Uint32Array;
  private resample?: () => void;
  roofRevision = 0;

  constructor(readonly bounds: Bounds3, root: THREE.Object3D, moving?: ReadonlySet<THREE.Mesh>) {
    const [x, y, z] = bounds.min;
    const [X, Y, Z] = bounds.max;
    this.spacing = Math.max(0.075, (X - x) / 400, (Z - z) / 400);
    this.width = Math.ceil((X - x) / this.spacing) + 1;
    this.depth = Math.ceil((Z - z) / this.spacing) + 1;
    this.rows = Math.ceil(((Y - y) / this.step + 2) / 32);
    this.solids = new Uint32Array(this.width * this.depth * this.rows);
    this.support = new Uint32Array(this.solids.length);
    this.roof = new Float32Array(this.width * this.depth).fill(-1000);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const origin = new THREE.Vector3(x, y, z);
    const scale = new THREE.Vector3(1 / this.spacing, 1 / this.step, 1 / this.spacing);
    const sample = (obj: THREE.Mesh, grid: Uint32Array) => {
      const pos = obj.geometry.getAttribute('position');
      if (!pos) return;
      const index = obj.geometry.index;
      const vertex = (v: THREE.Vector3, i: number) => v.fromBufferAttribute(pos, index ? index.getX(i) : i)
        .applyMatrix4(obj.matrixWorld).sub(origin).multiply(scale);
      const n = index ? index.count : pos.count;
      const mirrored = obj.matrixWorld.determinant() < 0;
      for (let i = 0; i < n - 2; i += 3) {
        vertex(a, i); vertex(b, i + 1); vertex(c, i + 2);
        this.triangle(a, b, c, grid, mirrored);
      }
    };
    const panels: THREE.Mesh[] = [];
    root.updateWorldMatrix(true, true);
    root.traverseVisible(obj => {
      if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.SkinnedMesh) return;
      // Transparent glazing blocks a landing ray. Additive light volumes don't.
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (mats.every(m => m.blending === THREE.AdditiveBlending)) return;
      if (moving?.has(obj)) panels.push(obj);
      else sample(obj,this.solids);
    });
    if (panels.length) {
      // The static survey never contains a closed door or its ambient
      // shadow. Revisit only moving geometry, reusing all three grids.
      const grid = this.movingSolids = new Uint32Array(this.solids.length);
      const roof = this.roof.slice();
      this.resample = () => {
        grid.fill(0);
        this.roof.set(roof);
        for (const panel of panels) {
          panel.updateWorldMatrix(true,false);
          sample(panel,grid);
        }
      };
      this.resample();
    }
  }

  updateMoving(settled: boolean) {
    this.resample?.();
    // Upload the revised roof texture once at the end of a sequence.
    if (settled && this.resample) this.roofRevision++;
  }

  /** Downsample packed surface hits without a second mesh traversal.
   * Two empty cells on either side prevent false hits at a clamped edge.
   * Bound the volume independently of tall towers and wide terraces. */
  occluders() {
    const {min, max} = this.bounds;
    const size = Math.max(this.spacing, (max[0]-min[0])/208,
      (max[1]-min[1])/156, (max[2]-min[2])/208);
    // Keep voxel centres aligned through the four mip levels used for
    // contact shadows. Odd subdivisions can sample different cells on
    // tile GPUs and desktop drivers, particularly under seat cushions.
    const padded = (extent: number) => Math.ceil((extent/size+5)/16)*16;
    const width = padded(max[0]-min[0]);
    const height = padded(max[1]-min[1]);
    const depth = padded(max[2]-min[2]);
    const data = new Uint8Array(width*height*depth);
    const horizontal = this.spacing/size, vertical = this.step/size;
    for (let i=0; i<this.solids.length; i++) {
      let bits = this.solids[i];
      if (!bits) continue;
      const col = Math.floor(i/this.rows);
      const x = 2 + Math.round((col%this.width)*horizontal);
      const z = 2 + Math.round(Math.floor(col/this.width)*horizontal);
      const offset = x+z*width*height;
      while (bits) {
        const level = (i%this.rows)*32+31-Math.clz32(bits & -bits);
        data[offset+(2+Math.round(level*vertical))*width] = 255;
        bits &= bits-1;
      }
    }
    return {data,width,height,depth,size};
  }

  // Sweep parallel to the longest edge. Sample in 3D so thin panes
  // still block a landing ray even with zero horizontal projection.
  private triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, grid: Uint32Array, mirrored:boolean): void {
    const ab = a.distanceToSquared(b), bc = b.distanceToSquared(c), ac = a.distanceToSquared(c);
    if (bc > ab && bc >= ac) { const t = a; a = c; c = t; }
    else if (ac > ab) { const t = b; b = c; c = t; }
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const ex = c.x - a.x, ey = c.y - a.y, ez = c.z - a.z;
    // A vertical face also occupies every intermediate height. Without
    // a true support plane the same column can be climbed once per frame.
    const nx = (dy*ez - dz*ey)*this.step;
    const ny = (dz*ex - dx*ez)*this.spacing;
    const nz = (dx*ey - dy*ex)*this.step;
    // Only the upper face supports feet. Sampling both sides of a low
    // cushion would make its underside and top look like two stairs.
    const flipped = mirrored !== (bc > ab || ac > ab);
    const walkable = (flipped ? ny < 0 : ny > 0) && ny*ny > nx*nx+nz*nz;
    const along = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) * 1.45));
    const t = (dx * ex + dy * ey + dz * ez) / (Math.max(ab, bc, ac) || 1);
    const across = Math.max(1, Math.ceil(Math.hypot(ex - t * dx, ey - t * dy, ez - t * dz) * 1.6));
    for (let j = 0; j <= across; j++) {
      const v = j / across;
      const x = a.x + ex * v, y = a.y + ey * v, z = a.z + ez * v;
      const steps = Math.ceil((1 - v) * along);
      const inv = (1 - v) / (steps || 1);
      for (let i = 0; i <= steps; i++) {
        const u = i * inv;
        const ix = Math.round(x + dx * u), iz = Math.round(z + dz * u);
        const h = y + dy * u, iy = Math.round(h);
        if (ix < 0 || iz < 0 || ix >= this.width || iz >= this.depth || iy < 0 || iy >= this.rows * 32) continue;
        const column = iz * this.width + ix;
        const word = column*this.rows + (iy >> 5), bit = 1 << (iy & 31);
        grid[word] |= bit;
        if (walkable && grid === this.solids) this.support[word] |= bit;
        const top = this.bounds.min[1] + h * this.step;
        if (top > this.roof[column]) this.roof[column] = top;
      }
    }
  }

  private column(x: number, z: number): number {
    const ix = Math.round((x - this.bounds.min[0]) / this.spacing);
    const iz = Math.round((z - this.bounds.min[2]) / this.spacing);
    return ix < 0 || iz < 0 || ix >= this.width || iz >= this.depth ? -1 : iz * this.width + ix;
  }

  /** Sample a small footprint so leaves, beams and narrow doorways don't
   * cause the indoor rain filter to switch hard as the listener moves. */
  shelter(x: number, y: number, z: number): number {
    let covered=0;
    for (let i=-2; i<=2; i++) for (let j=-2; j<=2; j++) {
      const c=this.column(x+i*.36,z+j*.36);
      if (c>=0 && this.roof[c]>y+.09) covered++;
    }
    return covered/25;
  }

  private occupied(column: number, low: number, high: number, grid = this.solids): number {
    if (column < 0) return -1;
    const base = column * this.rows;
    low = Math.max(0, low);
    high = Math.min(this.rows * 32 - 1, high);
    for (let i = high; i >= low; i--) {
      const slot = base + (i >> 5);
      const bits = this.movingSolids && grid === this.solids ? grid[slot] | this.movingSolids[slot] : grid[slot];
      if (bits & (1 << (i & 31))) return i;
    }
    return -1;
  }

  /** Feet stay on the current storey. Allow one stair tread and reject a drop-off. */
  floorAt(x: number, z: number, y: number): number | null {
    const floor = Math.round((y - this.bounds.min[1]) / this.step);
    const column = this.column(x,z);
    // Prefer the continuous floor under the chair to the underside of the
    // cushion. A step is allowed only where the previous floor ends.
    const level = this.occupied(column,floor-1,floor+1,this.support);
    const h = level >= 0 ? level : this.occupied(column,floor-6,floor+4,this.support);
    return h < 0 ? null : this.bounds.min[1] + h * this.step;
  }

  /** Reuse the room survey for overhead clearance. Examine the full
   * interval so that even a thin lintel stops a rising column of gas. */
  clearAbove(x: number, z: number, fromY: number, toY: number, radius: number): boolean {
    const low = Math.floor((fromY - this.bounds.min[1]) / this.step);
    const high = Math.ceil((toY - this.bounds.min[1]) / this.step);
    const steps = Math.max(1, Math.ceil(radius / this.spacing));
    for (let i = -steps; i <= steps; ++i) {
      for (let j = -steps; j <= steps; ++j) {
        const column = this.column(x + radius * i / steps, z + radius * j / steps);
        if (column < 0 || this.occupied(column, low, high) >= 0) return false;
      }
    }
    return true;
  }

  /** Sample intervals between the planes of the grid. The whole arc is
   * tested, so a thin window can block a seemingly open floor beyond. */
  blocksRay(x:number, y:number, z:number):boolean {
    const j=Math.round((y-this.bounds.min[1])/this.step);
    return this.occupied(this.column(x,z),j,j)>=0;
  }

  /** Keep the whole landing pad on the current storey, away from edges,
   * chairs, tables and low ceilings. No exceptions for escaping a seat. */
  landingFloor(x:number,z:number,level:number,eye:number):number|null {
    const y=this.floorAt(x,z,level);
    if(y===null) return null;
    const base=Math.round((y-this.bounds.min[1])/this.step);
    const head=base+Math.ceil((eye+.17)/this.step);
    // One probe per grid column. An evenly spaced 3x3 stencil skips
    // narrow window panes between its centre and outer samples.
    const radius=Math.ceil(.20/this.spacing);
    for (let i=-radius;i<=radius;i++) for(let j=-radius;j<=radius;j++){
      const px=x+i*this.spacing, pz=z+j*this.spacing;
      const floor=this.floorAt(px,pz,y);
      if(floor===null || Math.abs(floor-y)>.06) return null;
      if(this.occupied(this.column(px,pz),base+2,head)>=0) return null;
    }
    return y;
  }

  // A tread needs the width of a passage but can be shallow. Look for
  // transverse continuity in four orientations plus a neighbour across
  // its depth. Reject chair undersides, poles and narrow wall mouldings.
  private broad(x:number,z:number,h:number):boolean {
    const level=(dx:number,dz:number) =>
      this.occupied(this.column(x+dx,z+dz),h-1,h+1,this.support)>=0;
    for (let i=0;i<4;i++) {
      const a=i===0 ? 1 : i===2 ? 0 : Math.SQRT1_2;
      const b=i===2 ? 1 : i===0 ? 0 : i===1 ? Math.SQRT1_2 : -Math.SQRT1_2;
      if (!level(-.13*b,.13*a) && !level(.13*b,-.13*a)) continue;
      // Count the total width, rather than requiring the visitor to be
      // centred on a narrow staircase.
      let span=0;
      for(let j=1;j<=6 && level(.12*j*a,.12*j*b);j++) span++;
      for(let j=1;span<6 && level(-.12*j*a,-.12*j*b);j++) span++;
      if (span>=6) return true;
    }
    return false;
  }

  /** Only track nearby, broad supports. A void holds the last elevation.
   * Integrate long stepped moves too, so a 1.1 m stride never skips an
   * entire run of stairs. Solids and the roof never block free travel. */
  followStairs(feet:THREE.Vector3, dx:number, dz:number):void {
    const n=Math.ceil(Math.hypot(dx,dz)/.075);
    for (let j=1;j<=n;j++) {
      const x=feet.x+dx*j/n, z=feet.z+dz*j/n;
      const current=Math.round((feet.y-this.bounds.min[1])/this.step);
      const c=this.column(x,z);
      const h=this.occupied(c,current-5,current+4,this.support);
      // Suppress carpet seams, the riser's lip and centimetre-scale
      // differences between a precise seat pose and the room survey.
      if (h<0 || Math.abs(current-h)<2 || !this.broad(x,z,h)) continue;
      feet.y=this.bounds.min[1]+h*this.step;
    }
    feet.x+=dx;
    feet.z+=dz;
  }
}
