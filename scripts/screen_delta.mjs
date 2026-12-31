// Compare two browser screenshots in the same fixed CSS pixel region.
// Read the displayed image so this includes actual shader compilation,
// exposure and compositing in each browser.
export async function screenDelta(p, clip, interval = 364, action) {
  const capture=async()=> (await p.screenshot({clip})).toString('base64');
  const a=await capture();
  await action?.();
  await p.waitForTimeout(interval);
  const b=await capture();
  return p.evaluate(async ([a,b])=>{
    async function pixels(s) {
      const img=new Image();
      img.src='data:image/png;base64,'+s;
      await img.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.canvas.width=img.width;
      ctx.canvas.height=img.height;
      ctx.drawImage(img,0,0);
      return ctx.getImageData(0,0,img.width,img.height).data;
    }
    const x=await pixels(a),y=await pixels(b);
    return x.reduce((sum,v,i)=>sum+Math.abs(v-y[i]),0)/x.length;
  },[a,b]);
}
