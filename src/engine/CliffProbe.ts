import * as THREE from 'three';

// A single radial strip records the actual faces looking back at the sea.
// Store the side view of the stacks, not just their top down silhouettes.
// The map is shared by all wave facets and both eyes. Build it when the
// model arrives. No extra render passes or frame buffers are needed in XR.
export function cliffProbe(
  outcrops: THREE.Mesh[], floor: number, small: boolean,
): THREE.DataTexture | undefined {
  if (!outcrops.length || typeof document === 'undefined') return;
  const width = small ? 1024 : 2048, height = width / 12 | 0;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const distance = new Float32Array(width * height).fill(Infinity);
  // Only low-frequency colour survives reflection by the rippled sea.
  const canvas = document.createElement('canvas');
  const size = canvas.width = canvas.height = 160;
  const ctx = canvas.getContext('2d', { willReadFrequently:true });
  if (!ctx) return;
  const maps = new Map<THREE.Texture, Uint8ClampedArray>();
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const uv = new THREE.Vector2(), transform = new THREE.Matrix3();
  const tau = Math.PI * 2;
  let painted = false;
  for (const mesh of outcrops) {
    const mat = mesh.material;
    if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.map?.image) continue;
    const image = mat.map;
    let pixels = maps.get(image);
    if (!pixels) {
      // WebGL can also receive compressed, external or otherwise unreadable
      // images. Keep the geometric reflection in those cases.
      try {
        ctx.drawImage(image.image, 0, 0, size, size);
        pixels = ctx.getImageData(0, 0, size, size).data;
      } catch { continue; }
      maps.set(image, pixels);
      image.updateMatrix();
    }
    const g = mesh.geometry;
    const position = g.getAttribute('position'), coords = g.getAttribute('uv');
    const normal = g.getAttribute('normal');
    if (!coords || !normal) continue;
    const vertices = new Float32Array(position.count * 6);
    transform.getNormalMatrix(mesh.matrixWorld);
    for (let i = 0, j = 0; i < position.count; i++, j+=6) {
      p.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
      n.fromBufferAttribute(normal,i).applyMatrix3(transform).normalize();
      uv.set(coords.getX(i),coords.getY(i)).applyMatrix3(image.matrix);
      vertices[j] = width * (.5 + Math.atan2(p.z,p.x)/tau);
      vertices[j+1] = height * ((p.y-floor+2)/16);
      vertices[j+2] = Math.hypot(p.x,p.z);
      vertices[j+3] = uv.x;
      vertices[j+4] = image.flipY ? 1-uv.y : uv.y;
      vertices[j+5] = .89 + .25*n.y + .16*n.x - .15*n.z;
    }
    const count = g.index?.count ?? position.count;
    const get = (i:number) => g.index ? g.index.getX(i)*6 : i*6;
    for (let i=0; i<count; i+=3) {
      const a=get(i), b=get(i+1), c=get(i+2), v=vertices;
      const ax=v[a], ay=v[a+1];
      const dx=v[b]-ax-width*Math.round((v[b]-ax)/width), dy=v[b+1]-ay;
      const ex=v[c]-ax-width*Math.round((v[c]-ax)/width), ey=v[c+1]-ay;
      const det=dx*ey-dy*ex;
      if (Math.abs(det)<1e-6) continue;
      const x0=Math.ceil(ax+Math.min(0,dx,ex)-.5), x1=Math.floor(ax+Math.max(0,dx,ex)-.5);
      const y0=Math.max(0,Math.ceil(ay+Math.min(0,dy,ey)-.5));
      const y1=Math.min(height-1,Math.floor(ay+Math.max(0,dy,ey)-.5));
      for(let y=y0; y<=y1; y++) {
        for(let x=x0; x<=x1; x++) {
          const u=((x+.5-ax)*ey-(y+.5-ay)*ex)/det;
          const w=((y+.5-ay)*dx-(x+.5-ax)*dy)/det;
          const t=1.-u-w;
          if (u<0 || w<0 || t<0) continue;
          const r=t*v[a+2]+u*v[b+2]+w*v[c+2];
          const id=y*width+(x & (width-1));
          if (distance[id] <= r) continue;
          distance[id]=r;
          const s=t*v[a+3]+u*v[b+3]+w*v[c+3];
          const h=t*v[a+4]+u*v[b+4]+w*v[c+4];
          const sample=4*(Math.floor((s-Math.floor(s))*size) + size*Math.floor((h-Math.floor(h))*size));
          const light=t*v[a+5]+u*v[b+5]+w*v[c+5];
          rgba[id*4]=pixels[sample]*light;
          rgba[id*4+1]=pixels[sample+1]*light;
          rgba[id*4+2]=pixels[sample+2]*light;
          rgba[id*4+3]=255;
          painted=true;
        }
      }
    }
  }
  if (!painted) return;
  const atlas = new THREE.DataTexture(new Uint8Array(rgba.buffer),width,height);
  atlas.name = 'Sea stacks, radial shoreline profile';
  atlas.wrapS = THREE.RepeatWrapping;
  atlas.generateMipmaps = true;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  atlas.needsUpdate = true;
  return atlas;
}
