import * as THREE from 'three';
import type { RoomField } from '../engine/RoomField';

const gravity=.118, slices=44, sides=6;

/** Straight ray from eye to pointer followed by a ballistic arc. Return the
 * first surface, even if it is not a plausible destination. */
export function landing(field:RoomField, eye:THREE.Vector3, origin:THREE.Vector3,
  ray:THREE.Vector3, floor:number, target:THREE.Vector3):number {
  const steps=Math.ceil(eye.distanceTo(origin)/.026);
  for(let i=1;i<steps;i++) {
    target.lerpVectors(eye,origin,i/steps);
    if (field.blocksRay(target.x,target.y,target.z)) return -1;
  }
  for(let i=0;i<=480;i++){
    const t=i*.016;
    target.copy(origin).addScaledVector(ray,t);
    target.y-=t*t*gravity;
    if(field.blocksRay(target.x,target.y,target.z)){
      const y=field.landingFloor(target.x,target.z,floor,Math.max(1.25,eye.y-floor));
      if(y===null || Math.abs(y-target.y)>.047 || t<.32) return -1;
      target.y=y;
      return t;
    }
    if(target.y<floor-.34) break;
  }
  return -1;
}

/**
 * Shared binocular geometry at true world depth. A ring means the entire
 * footprint fits. A cross marks a collision. Never move on button release,
 * a timeout or a tracking loss. Confirmation uses the last displayed hit.
 */
export class LandingTarget {
  readonly root=new THREE.Group();
  private readonly origin=new THREE.Vector3();
  private readonly ray=new THREE.Vector3();
  private readonly eye=new THREE.Vector3();
  private readonly hit=new THREE.Vector3();
  private readonly right=new THREE.Vector3();
  private readonly normal=new THREE.Vector3();
  private readonly up=new THREE.Vector3(0,1,0);
  private readonly vertices=new THREE.BufferAttribute(new Float32Array((slices+1)*sides*3),3);
  private readonly paint=new THREE.MeshBasicMaterial({color:0xffcf89,toneMapped:false,fog:false,side:THREE.DoubleSide});
  private readonly tube=new THREE.Mesh(new THREE.BufferGeometry(),this.paint);
  private readonly ghost=new THREE.MeshBasicMaterial({
    color:0xffdfab,fog:false,toneMapped:false,transparent:true,opacity:.46,
    depthFunc:THREE.GreaterDepth,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,
  });
  private readonly hiddenArc = new THREE.BufferGeometry();
  private readonly hiddenRing = new THREE.RingGeometry(.127,.154,48);
  private readonly marker=new THREE.Group();
  private readonly pad=new THREE.Mesh(new THREE.RingGeometry(.127,.154,48),this.paint);
  private readonly pointerCone=new THREE.Mesh(new THREE.ConeGeometry(.041,.081,20),this.paint);
  private readonly core=new THREE.Mesh(new THREE.CircleGeometry(.025,20),this.paint);
  private readonly cross=new THREE.Group();
  private readonly bar=new THREE.PlaneGeometry(.093,.018);
  private pointer:THREE.Object3D|null=null;
  private permitted=false;
  private localFloor=0;

  constructor() {
    const indices:number[]=[];
    for(let i=0;i<slices;i++) for(let j=0;j<sides;j++){
      const a=i*sides+j,b=i*sides+(j+1)%sides;
      indices.push(a,b,b+sides,a,b+sides,a+sides);
    }
    this.tube.geometry.setAttribute('position',this.vertices.setUsage(THREE.DynamicDrawUsage));
    this.tube.geometry.setIndex(indices);
    this.tube.frustumCulled=false;
    for(const s of [-1,1]){
      const part=new THREE.Mesh(this.bar,this.paint);
      part.rotation.z=s*Math.PI/4;
      this.cross.add(part);
    }
    this.marker.rotation.x=-Math.PI/2;
    this.pointerCone.rotation.x=-Math.PI*.5;
    this.pointerCone.position.z=.23;
    this.marker.add(this.pad,this.core,this.pointerCone);
    // Furniture can hide most of a valid landing from a seated eye.
    // Draw only the hidden portions in a softer second pass at the same
    // disparity. A dashed outline distinguishes this from a landing on
    // the furniture itself, even where the whole circle is occluded.
    this.hiddenArc.setAttribute('position',this.vertices);
    this.hiddenArc.setIndex(indices.filter((_,i)=>Math.floor(i/(6*sides))%3!==2));
    const arcs = Array.from(this.hiddenRing.index!.array);
    this.hiddenRing.setIndex(arcs.filter((_,i)=>Math.floor(i/6)%4!==3));
    for(const obj of [this.tube,this.pad,this.pointerCone,...this.cross.children]){
      const line=obj as THREE.Mesh;
      const hidden = line===this.pad ? this.hiddenRing : line===this.tube ? this.hiddenArc : line.geometry;
      const behind=new THREE.Mesh(hidden,this.ghost);
      behind.frustumCulled=false;
      behind.renderOrder=19;
      obj.add(behind);
    }
    this.root.name='Locus landing target';
    this.root.add(this.tube,this.marker,this.cross);
    this.root.visible=false;
  }

  start(pointer:THREE.Object3D|null, floor:number):void{
    this.pointer=pointer;
    this.permitted=false;
    this.localFloor=floor;
    this.root.visible=false;
  }

  accepts(pointer:THREE.Object3D|null):boolean {
    return !this.pointer || this.pointer === pointer && this.pointer.visible;
  }

  get destination():THREE.Vector3|null{
    return this.permitted && this.root.visible ? this.hit : null;
  }

  update(field:RoomField,camera:THREE.Camera):void {
    const source=this.pointer ?? camera;
    if(!source.visible){this.root.visible=false;this.permitted=false;return;}
    this.root.visible=true;
    camera.getWorldPosition(this.eye);
    source.getWorldPosition(this.origin);
    this.ray.set(0,0,-1).transformDirection(source.matrixWorld);
    const t=landing(field,this.eye,this.origin,this.ray,this.localFloor,this.hit);
    this.permitted=t>=0;
    this.cross.visible=!this.permitted;
    this.marker.visible=this.permitted;
    this.tube.visible=this.permitted && this.pointer!==null;
    this.paint.color.setHex(this.permitted ? 0xffcf89 : 0xff8e77);
    this.ghost.color.copy(this.paint.color);
    if(!this.permitted) {
      this.cross.position.copy(this.hit);
      this.cross.position.lerp(this.eye,.035);
      camera.getWorldQuaternion(this.cross.quaternion);
      return;
    }
    this.marker.position.copy(this.hit);
    this.marker.position.y+=.032;
    if(!this.tube.visible) return;
    this.right.crossVectors(this.ray,this.up);
    if(this.right.lengthSq()<1e-6) this.right.set(1,0,0);
    else this.right.normalize();
    for(let i=0;i<=slices;i++){
      const u=i*t/slices;
      const x=this.origin.x+u*this.ray.x, z=this.origin.z+u*this.ray.z;
      const y=this.origin.y+u*this.ray.y-gravity*u*u;
      this.normal.copy(this.ray);
      this.normal.y-=2*gravity*u;
      this.normal.cross(this.right).normalize();
      const r=.0035+.0013*u;
      for(let j=0;j<sides;j++){
        const rad=j*2*Math.PI/sides, c=r*Math.cos(rad), s=r*Math.sin(rad);
        this.vertices.setXYZ(i*sides+j, x+c*this.right.x+s*this.normal.x, y+s*this.normal.y,z+c*this.right.z+s*this.normal.z);
      }
    }
    this.vertices.needsUpdate=true;
  }

  hide():void{this.root.visible=false;this.permitted=false;this.pointer=null;}

  dispose():void{
    this.hide();
    this.paint.dispose();
    this.ghost.dispose();
    this.hiddenArc.dispose();
    this.hiddenRing.dispose();
    this.tube.geometry.dispose();
    this.pad.geometry.dispose();
    this.core.geometry.dispose();
    this.pointerCone.geometry.dispose();
    this.bar.dispose();
  }
}
