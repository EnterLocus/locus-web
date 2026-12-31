import * as THREE from 'three';

/** Unsigned, big-endian normalized height. RG8 can be linearly sampled
 * before reconstructing height, including across the panorama seam. */
export function reliefProfile(data:Uint8Array, maxSize:number) {
  if (data.length!==16384) throw new Error('Invalid skyline profile');
  const w = Math.min(maxSize,data.length/2);
  const profile = new Float32Array(w);
  const bytes = new Uint8Array(w*2);
  for (let i=0;i<w;i++) {
    const j = 2*Math.floor((i+.5)*(data.length/2)/w);
    bytes[2*i]=data[j];
    bytes[2*i+1]=data[j+1];
    profile[i]=((data[j]*256+data[j+1])/65535-.5)*180;
  }
  const texture = new THREE.DataTexture(bytes,w,1,THREE.RGFormat);
  texture.wrapS=THREE.RepeatWrapping;
  texture.minFilter=texture.magFilter=THREE.LinearFilter;
  texture.needsUpdate=true;
  return {texture,ridge:profile};
}

/**
 * Some sky masks include the daylight cumulus in the foreground. Separate
 * the holes in the sky from the connected skyline. Work once in plate
 * space; never search the panorama or rely on a View identifier per pixel.
 * Canvas rows start at the north pole, longitude is periodic.
 */
export function skyLayers(mask: Uint8ClampedArray, w: number, h: number): Uint8Array | null {
  const edge = Math.floor(h*.498);
  const ground = new Uint8Array((edge+1)*w);
  const todo = new Uint32Array((edge+1)*w);
  let n=0;
  const take = (i: number) => {
    if (!ground[i] && mask[4*i] < 172) {
      ground[i]=1;
      todo[n++]=i;
    }
  };
  for(let i=edge*w;i<ground.length;i++) take(i);
  while(n) {
    const i=todo[--n];
    const col=i%w;
    if (i>=w) take(i-w);
    if (i<edge*w) take(i+w);
    take(i+(col===0 ? w-1:-1));
    take(i+(col===w-1 ? 1-w:1));
  }
  let detached = 0;
  const out = new Uint8Array(w*h*2);
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const k=y*w+x, index=2*((h-y-1)*w+x);
    const sky=mask[4*k];
    const onLand = y>=edge || ground[k] || ground[k+1] || ground[k-1] || ground[k+w] || ground[k-w];
    const amount = onLand || sky > 249 ? 0 : 255-sky;
    if (amount>128) detached++;
    out[index] = sky + amount;
    out[index+1] = amount;
  }
  return detached > w*h*.0001 ? out : null;
}

/**
 * First light is set by the connected terrain underneath the moving sky.
 * Walk from the equator to the first clear pixel. A detached cloud cannot
 * become a permanent peak. Use fractional coverage at its silhouette.
 */
export function skylineProfile(mask: Uint8ClampedArray, w: number, h: number): Float32Array {
  const edge=Math.floor(h/2);
  const profile=new Float32Array(w);
  for(let x=0;x<w;x++) {
    let y=edge-1;
    while(y>0 && mask[(y*w+x)*4]<32) y--;
    const cover=1-mask[(y*w+x)*4]/255;
    profile[x]=(edge-1-y+cover)*180/h;
  }
  return profile;
}

export function splitSkyTexture(tex: THREE.Texture, extractClouds:boolean): {
  ridge: Float32Array; layers:THREE.DataTexture|null;
} | null {
  const image = tex.image as HTMLImageElement;
  if (!image || image.width<128) return null;
  // Bound temporary memory independently of the high-resolution colour plate.
  const w=Math.min(2048,image.width), h=Math.round(w/2);
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d');
  if(!ctx) return null;
  try {
    ctx.drawImage(image,0,0,w,h);
    const pixels=ctx.getImageData(0,0,w,h).data;
    const ridge=skylineProfile(pixels,w,h);
    const rg=extractClouds ? skyLayers(pixels,w,h) : null;
    if (!rg) return {ridge,layers:null};
    const result = new THREE.DataTexture(rg,w,h,THREE.RGFormat);
    result.wrapS=THREE.RepeatWrapping;
    result.minFilter = result.magFilter=THREE.LinearFilter;
    result.needsUpdate=true;
    return {ridge,layers:result};
  } catch {
    // A tainted canvas must not prevent the unmodified sky mask from working.
    return null;
  } finally {
    canvas.width=canvas.height=1;
  }
}
