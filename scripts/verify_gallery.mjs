// Traverse the published catalog through public controls in the same WebGL
// context. Pair every room and view once, including editorial journeys.
// Also capture outdoor views to inspect details beyond the room framing.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {preview} from 'vite';

const out = process.argv[2] || 'scratch/gallery';
const server = process.argv[3] ? null : await preview({configFile:false, preview:{host:'127.0.0.1',port:0}});
const base = process.argv[3] || 'http://127.0.0.1:'+server.httpServer.address().port+'/';
await mkdir(out,{recursive:true});
const browser = await chromium.launch({channel:'chrome',args:['--use-angle=metal','--ignore-gpu-blocklist']});
const errors = [];
try {
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(45000);
  page.on('console', m=>{ if(m.type()==='error') errors.push(m.text().slice(-400)); });
  page.on('pageerror', e=>errors.push(String(e)));
  page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
  const wait=async(room,view)=>{
    await page.waitForFunction(([room,view])=>{
      const t=window.__LOCUS_WEB__?.engine.getTelemetry();
      return t && !t.loading && t.drawCalls>0 &&
        (!room || t.roomId===room) && (!view || t.viewId===view);
    },[room,view]);
  };
  const select = async(what,id) => {
    await page.click('[data-panel=places]');
    await page.click('[data-places-tab="'+what+'s"]');
    await page.click('[data-'+what+'-id="'+id+'"]');
    if (await page.getAttribute('[data-panel=places]','aria-expanded')==='true') {
      await page.keyboard.press('Escape');
    }
    await wait(what==='room'?id:null,what==='view'?id:null);
  };
  const capture= async(name)=>{
    await page.screenshot({path:join(out,name+'.png'),style:'.locus-hud,.locus-toast{visibility:hidden!important}'});
  };
  // Two material tiles can decode a shared vertex to different positions.
  // Check the real compressed mesh in View-only mode, before any cuts to
  // fit the Room. A few subpixel openings become a dotted line on snow.
  const checkMeadow = async () => {
    const {edges, open} = await page.evaluate(() => {
      const unmatched = new Set();
      let edges = 0;
      window.__LOCUS_WEB__.engine.scene.traverse(mesh => {
        if (!mesh.material?.userData?.locusSward) return;
        const {attributes:{position}, index} = mesh.geometry;
        const p = mesh.position.clone();
        const ids = [];
        for (let i=0; i<position.count; i++) {
          p.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
          if (p.x*p.x+p.z*p.z<144) ids[i]=[p.x,p.y,p.z].join(',');
        }
        for (let i=0; i<index.count; i+=3) {
          for (let j=0; j<3; j++) {
            const a=ids[index.getX(i+j)], b=ids[index.getX(i+(j+1)%3)];
            if (!a || !b || a===b) continue;
            edges++;
            if (!unmatched.delete(b+'/'+a)) unmatched.add(a+'/'+b);
          }
        }
      });
      return {edges,open:unmatched.size};
    });
    assert.ok(edges>1000,'Expected the near meadow in the converted landscape');
    assert.equal(open,0,'Every edge within the first 12 m should meet another tile exactly');
  };
  // A fold can remain invisible in the uncompressed source. Measure the
  // winding against the smooth normals after the browser decodes the GLB.
  const checkSnow = async () => {
    const result = await page.evaluate(() => {
      let faces=0, folded=0;
      window.__LOCUS_WEB__.engine.scene.traverse(mesh => {
        if (!mesh.material?.userData?.locusFirn) return;
        const {attributes:{position,normal},index}=mesh.geometry;
        const [p,b,c,n,v]=Array.from({length:5},()=>mesh.position.clone());
        for(let i=0;i<index.count;i+=3){
          const x=index.getX(i),y=index.getX(i+1),z=index.getX(i+2);
          p.fromBufferAttribute(position,x);
          b.fromBufferAttribute(position,y).sub(p);
          c.fromBufferAttribute(position,z).sub(p);
          n.fromBufferAttribute(normal,x).add(v.fromBufferAttribute(normal,y)).add(v.fromBufferAttribute(normal,z));
          if(!(b.cross(c).dot(n)>0)) folded++;
          faces++;
        }
      });
      return {faces,folded};
    });
    assert.ok(result.faces>0,'Missing snow surface');
    assert.equal(result.folded,0,'Snow faces must be nonzero and follow the authored normal');
    console.log('PASS decoded snow surface',result);
  };
  await page.goto(base);
  await wait();
  const {rooms,views,journeys=[]}=await page.evaluate(()=>window.__LOCUS_WEB__.engine.catalog);
  const order = [...views];
  for (const pair of journeys) {
    const a = rooms.findIndex(x=>x.id===pair.roomId);
    const b = order.findIndex(x=>x.id===pair.viewId);
    if (a>=0 && a<order.length && b>=0) [order[a],order[b]]=[order[b],order[a]];
  }
  for(let i=0;i<Math.max(rooms.length,views.length);i++) {
    const room=rooms[i%rooms.length], view=order[i%views.length];
    const id=String(i).padStart(2,'0');
    await select('room', room.id);
    await select('view', view.id);
    await wait(room.id, view.id);
    await page.waitForTimeout(860);
    await capture('room-'+id);
    await page.keyboard.press('o');
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().vista);
    await page.waitForTimeout(480);
    await capture('view-'+id);
    if (view.midground?.stats?.windBlades) await checkMeadow();
    if (view.sky?.skylineUrl) await checkSnow();
    await page.keyboard.press('o');
    const t=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getTelemetry());
    console.log(id,t.roomId,t.viewId,t.seatId,t.drawCalls,t.triangles,t.fps);
    assert.deepEqual(errors,[]);
  }
  console.log('PASS',rooms.length,'Rooms and',views.length,'Views in a single session');
} finally {
  await browser.close();
  await server?.close();
}
