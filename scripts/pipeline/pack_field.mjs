// LFM1 ("LFM1 mesh layout", public Package v2 reference) -> compact WebGL
// vertex buffers. Keep the original 24 coefficients in order. A per-batch
// decode matrix lets the GPU use integers directly, including in motion.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptEncoder as encoder, MeshoptSimplifier as decimator } from 'meshoptimizer';

const source = readFileSync(process.argv[2]);
const output = process.argv[3];
const check = (ok,message) => { if (!ok) throw new Error(message); };
const count = source.readUInt32LE(4);
check(source.toString('ascii',0,4)==='LFM1' && count>=1 && count<=96 &&
  !source.readUInt32LE(8) && !source.readUInt32LE(12),'Invalid LFM1 signature or patch count');
const compact = process.argv.includes('--compact');
await encoder.ready;
if (compact) await decimator.ready;


const precision = [16,16,16,16, 9,9,9,4, 10,10,10,15, 11,11,11,15, 13,13,12,13, 16,16,12,12];
const steps = precision.map(b=>2**b-1);
const maxFile = 8*1024*1024;
let files = 0, batchBytes=0, batch = [], triangles=0;
function flush() {
  if (!batch.length) return;
  writeFileSync(join(output,'field-'+(files++)+'.bin'),Buffer.concat(batch));
  batchBytes=0;
  batch=[];
}
// Decimate within one motion group only, retaining the actual 24-channel
// vertices. Never run this on the flat surface disk. Its high density is
// needed by the run-time wave displacement. Keep normal and pigment
// boundaries and give fins a tighter absolute error budget than the bed.
function smaller(vertices,indices,placement) {
  if (indices.length<240 || vertices[indices[0]*24+7]===1) return indices;
  const byKind = new Map();
  for(let n=0;n<indices.length;n+=3) {
    const kind=vertices[indices[n]*24+7];
    if (!byKind.has(kind)) byKind.set(kind,[]);
    byKind.get(kind).push(indices[n],indices[n+1],indices[n+2]);
  }
  const weights=[0,0,0,0, .018,.018,.018, 3, .06,.06,.06,.001, .16,.16,.16,0];
  let out=0;
  for (const [kind,block] of byKind) {
    const orbit = !!vertices[block[0]*24+3];
    // Budgets are (target fraction, absolute error in metres). Thin
    // kelp and coral need the perimeter even where their volume is tiny.
    // Preserve all grass ribbons and the water grid above.
    const [keep,tolerance] = orbit ? [.27,.010] :
      kind===0 || kind===2 ? [.016,.021] :
      kind===3 ? [.098,.041] :
      kind===5 ? [.655,.005] :
      kind===7 ? [1,0] :
      kind>=11 ? [.57,.010] : [.62,.01];
    const source = new Uint32Array(block);
    const [reduced] = keep===1 || block.length<48 ? [source,0] :
      decimator.simplifyWithAttributes(source,vertices,24,vertices,24,weights,null,
        3*Math.ceil(keep*source.length/3),tolerance,['Sparse','ErrorAbsolute']);
    const result=reduced.length ? reduced : source;
    indices.set(result,out);
    out+=result.length;
  }
  return indices.subarray(0,out);
}
function pack(vertices, indices, placement) {
  // Keep seams precise by quantising each field locally. A kilometre-wide
  // surface and the fins on a fish cannot share a position grid.
  const [remap,nv] = encoder.reorderMesh(indices,true,true);
  const lo = new Float32Array(24).fill(Infinity);
  const hi = new Float32Array(24).fill(-Infinity);
  for(let i=0;i<remap.length;i++) {
    if(remap[i]===0xffffffff) continue;
    for(let k=0;k<24;k++) {
      const f=vertices[i*24+k];
      check(Number.isFinite(f),'Nonfinite field sample');
      lo[k]=Math.min(f,lo[k]);
      hi[k]=Math.max(f,hi[k]);
    }
  }
  const q=hi.map((v,i)=>v===lo[i]?0:steps[i]/(v-lo[i]));
  const span=hi.map((v,i)=>(v-lo[i])*65535/steps[i]);
  const packed = new Uint16Array(nv*24);
  for(let i=0;i<remap.length;i++){
    if(remap[i]===0xffffffff) continue;
    for(let k=0;k<24;k++) packed[remap[i]*24+k]=Math.round((vertices[i*24+k]-lo[k])*q[k]);
  }
  const verticesOut=encoder.encodeVertexBuffer(new Uint8Array(packed.buffer),nv,48);
  const indexOut=encoder.encodeIndexBuffer(new Uint8Array(indices.buffer,indices.byteOffset,indices.byteLength),indices.length,4);
  const header = new Uint32Array([nv,indices.length,verticesOut.length,indexOut.length,placement]);
  const blocks=[new Uint8Array(header.buffer),new Uint8Array(lo.buffer),new Uint8Array(span.buffer),verticesOut,indexOut];
  const size=blocks.reduce((sum,b)=>sum+b.byteLength,0);
  check(size<=24*1024*1024,'Oversized LFM1 batch');
  if(batchBytes+size>maxFile) flush();
  batch.push(...blocks,Buffer.alloc(-size & 3));
  batchBytes+=size+(-size & 3);
  triangles+=indices.length/3;
}

// An orbit moves a whole animal, but some authored poses face across or
// against that path. In a lateral swimmer the head has a rigid core and
// the tail has the largest horizontal excursions. Align the rest pose
// with the tangent, preserving some angular variation within a shoal.
// Vertical flapping / drifting organisms do not have such a tail.
function alignSwimmers(v) {
  const shoal = new Map();
  for(let j=0;j<v.length;j+=24) {
    if(Math.abs(v[j+3])<.00001 || v[j+15]===0) continue;
    const body=[v[j+3],v[j+15],v[j+20],v[j+21]].join(',');
    if(!shoal.has(body)) shoal.set(body,[]);
    shoal.get(body).push(j);
  }
  for(const points of shoal.values()) {
    if(points.length<24) continue;
    let sweep=0, vertical=0, cx=0, cz=0;
    for(const j of points) {
      sweep=Math.max(sweep,Math.hypot(v[j+12],v[j+14]));
      vertical=Math.max(vertical,Math.abs(v[j+13]));
      cx+=v[j]; cz+=v[j+2];
    }
    if(sweep<.002 || sweep<vertical) continue;
    cx/=points.length; cz/=points.length;
    let hx=0,hz=0,tx=0,tz=0,h=0,t=0;
    for(const j of points) {
      const w=Math.hypot(v[j+12],v[j+14])/sweep;
      if(w<.15) {hx+=v[j];hz+=v[j+2];h++;}
      if(w>.47) {tx+=v[j];tz+=v[j+2];t++;}
    }
    if(!t||!h) continue;
    const j=points[0];
    const dx=hx/h-tx/t, dz=hz/h-tz/t;
    if(Math.hypot(dx,dz)<2*sweep) continue; // ambiguous, preserve the source
    const x=v[j+3]*(cz+v[j+21]), z=-v[j+3]*(cx+v[j+20]);
    const angle=Math.atan2(dx*z-dz*x,dx*x+dz*z);
    const turn=angle-Math.min(.18,Math.max(-.18,angle));
    const c=Math.cos(turn), s=Math.sin(turn);
    for(const i of points) {
      for(const k of [i,i+4,i+12]) {
        const ox=k===i?cx:0, oz=k===i?cz:0;
        const x=v[k]-ox, z=v[k+2]-oz;
        v[k]=ox+x*c-z*s; v[k+2]=oz+z*c+x*s;
      }
    }
  }
}

let offset = 16;
for(let i=0;i<count;i++) {
  const nv=source.readUInt32LE(offset);
  const ni=source.readUInt32LE(offset+4);
  const placement=source.readUInt32LE(offset+8);
  check(nv>0 && ni>0 && ni%3===0 && !source.readUInt32LE(offset+12),'Invalid LFM1 patch header');
  offset+=16;
  check(offset+nv*96+ni*4<=source.length,'Truncated LFM1');
  const v=new Float32Array(source.buffer,source.byteOffset+offset,nv*24);
  offset+=nv*96;
  const ids=new Uint32Array(source.buffer,source.byteOffset+offset,ni);
  offset+=ni*4;
  // Separate the large surface so the tiny nearby plants retain precision.
  // A shared angular velocity and pivot give each school its own moving
  // bounding volume. No CPU vertex transforms are needed for culling.
  alignSwimmers(v);
  const subsets=new Map();
  for(let j=0;j<ni;j+=3) {
    const a=ids[j], b=ids[j+1], c=ids[j+2];
    check(Math.max(a,b,c)<nv,'LFM1 index outside patch');
    const surface=v[24*a+7]===1;
    check((v[24*b+7]===1)===surface && (v[24*c+7]===1)===surface,'Mixed water triangle');
    const start=24*a;
    const orbit=v[start+3];
    // Avoid assigning far bedrock and all nearby growth to a single giant
    // enclosing sphere. Triangle families already have distinct vertices.
    const near=compact && placement>1 && !surface && v[start+7]!==3;
    const tag=orbit ? [orbit,...v.subarray(start+20,start+24)].join(',') : near ? 2 : Number(surface);
    if(!subsets.has(tag)) subsets.set(tag,[]);
    subsets.get(tag).push(a,b,c);
  }
  for(const subset of subsets.values()) {
    if(subset.length) {
      const tris=new Uint32Array(subset);
      pack(v,compact ? smaller(v,tris,placement) : tris,placement);
    }
  }
}
check(offset===source.length,'LFM1 length mismatch');
flush();
console.log(JSON.stringify({files,triangles}));
