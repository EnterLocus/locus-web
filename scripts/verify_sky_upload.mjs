#!/usr/bin/env node
// Check the actual GPU upload after the 8K swap. A correctly sized image
// and plausible thumbnails cannot detect copies from the wrong source rows.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright';
import {preview} from 'vite';

const server = process.argv[2] ? null : await preview({configFile:false,
  preview:{host:'127.0.0.1',port:0}});
const base = process.argv[2] || 'http://127.0.0.1:'+server.httpServer.address().port+'/';
const kind = process.env.ENGINE || 'chrome';
const browser = await ({chrome:chromium,firefox,webkit})[kind].launch(kind==='chrome' ?
  {channel:'chrome',args:['--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist']} :
  kind==='firefox' ? {firefoxUserPrefs:{'webgl.force-enabled':true}} : {});
try {
  const page=await browser.newPage({viewport:{width:1180,height:726}});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,240));});
  await page.goto(base+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay'+
    '&seat=terrace-chair&vista=1&hour=0&sky=moon&phase=.43&pitch=25&motion=0');
  await page.waitForFunction(()=>{
    const engine=window.__LOCUS_WEB__?.engine;
    const u=engine?.viewRenderer.active?.skyMat.uniforms;
    return u?.uPanoDay.value.image.width===8192 && u.uTerrainMix.value===1;
  },null,{timeout:60000});
  const results=await page.evaluate(async()=>{
    const {catalog,viewRenderer,renderer}=window.__LOCUS_WEB__.engine;
    const uniforms=viewRenderer.active.skyMat.uniforms, gl=renderer.getContext();
    const {starsUrl,moonUrl,elevationUrl,galaxyUrl}=catalog.sharedSky;
    const pano=catalog.views.find(v=>v.id==='destination.tropical-shallow-bay').panorama.url8k;
    const outputs=[];
    for (const [name,path,channels] of [['uPanoDay',pano,3],['uMilkyMap',galaxyUrl,3],
        ['uLuna',moonUrl,3],['uStars',starsUrl,1],['uDiscDetail',elevationUrl,1]]) {
      const src=performance.getEntriesByType('resource').find(e=>e.name.endsWith('/'+path));
      if(!src)throw new Error('Missing source for '+name);
      const img=new Image();
      img.crossOrigin='anonymous';
      img.src=src.name;
      await img.decode();
      // Use the HTML image decoder as the reference. Clip in X only and
      // compare all rows, including the edges between 512-row transfers.
      const w=29, h=img.naturalHeight;
      const canvas=document.createElement('canvas');
      canvas.width=w; canvas.height=h;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const bytes=new Uint8Array(w*h*4);
      const tex=renderer.properties.get(uniforms[name].value).__webglTexture;
      const fb=gl.createFramebuffer(), bound=gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      let error=0, peak=0, total=0;
      try {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER,fb);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
        if(gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
          throw new Error('Cannot inspect '+name);
        for(const f of [.073,.276,.517,.946]){
          const x=Math.floor(f*img.naturalWidth);
          ctx.drawImage(img,-x,0);
          const rgba=ctx.getImageData(0,0,w,h).data;
          gl.readPixels(x,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
          for(let y=0;y<h;y++)for(let dx=0;dx<w;dx++)for(let c=0;c<channels;c++){
            const delta=Math.abs(bytes[4*(w*y+dx)+c]-rgba[4*(w*(h-1-y)+dx)+c]);
            peak=Math.max(peak,delta);
            error+=delta;
            total++;
          }
        }
      } finally {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER,bound);
        gl.deleteFramebuffer(fb);
      }
      outputs.push({name,rows:h,peak,mean:error/total,glError:gl.getError()});
    }
    return outputs;
  });
  console.table(results);
  assert.deepEqual(errors,[]);
  for (const {name,peak,mean,glError} of results) {
    assert.equal(glError,0,name);
    assert.ok(mean<1 && peak<10,name+' failed the bottom-up image comparison in '+kind);
  }
  console.log('PASS 8K cloud, moon, relief, stars and galaxy uploads in '+kind);
} finally {
  await browser.close();
  await server?.close();
}
