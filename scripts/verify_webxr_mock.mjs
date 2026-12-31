#!/usr/bin/env node
/**
 * Verifies WebXR capability detection, non-XR graceful fallback, full mock XRSession
 * lifecycle (enter -> stereo frames -> spatial input -> exit recovery), and continuous
 * 60-frame pacing across 5 representative Room x View pairs in real hardware-accelerated Chrome.
 *
 * NOTE: Synthetic WebXR verification validates JS/Three.js integration and stereo pipeline
 * plumbing; it is NOT a substitute for live physical Meta Quest 3 headset verification.
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyProfiles } from './verify_xr_profiles.mjs';
import { spawn } from 'node:child_process';

const port = Number(process.argv[2] || 4183);
const baseUrl = process.env.XR_BASE_URL || `http://127.0.0.1:${port}/`;

const BENCHMARK_PAIRS = [
  { label: 'Horizon Atelier × Alpine Ridge', roomId: 'space.horizon-atelier', viewId: 'destination.alpine-ridge' },
  { label: 'Courtyard Gallery × Chalk Dune Dawn', roomId: 'space.courtyard-gallery', viewId: 'destination.chalk-dune-dawn' },
  { label: 'Lakeside Cabin × Ancient Forest', roomId: 'space.lakeside-cabin', viewId: 'destination.ancient-forest' },
  { label: 'Atrium Loft × Earth from Space', roomId: 'space.atrium-loft', viewId: 'destination.earth-from-space' },
  { label: 'Ocean Line Car × Ocean Line', roomId: 'space.ocean-line-car', viewId: 'destination.ocean-line' },
];

const server = process.env.XR_BASE_URL ? null : spawn(
  'pnpm',
  ['exec', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let stderrBuf = '';
server?.stderr.on('data', (d) => {
  stderrBuf += d.toString();
});

if (server) await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`vite preview timeout on port ${port}: ${stderrBuf}`)), 15000);
  server.stdout.on('data', (d) => {
    if (d.toString().includes(String(port))) {
      clearTimeout(timer);
      resolve();
    }
  });
  server.on('exit', (code) => {
    clearTimeout(timer);
    reject(new Error(`vite preview exited prematurely with code ${code}: ${stderrBuf}`));
  });
});

const browser = await chromium.launch({
  channel: process.env.XR_BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio', ...(process.platform==='darwin'?['--use-gl=angle','--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist']:[])],
});

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function attachErrorCollectors(page) {
  const consoleErrors = [];
  const httpErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('response', (resp) => {
    if (resp.status() >= 400) httpErrors.push(`${resp.status()} ${resp.url()}`);
  });
  return { consoleErrors, httpErrors };
}

async function waitEngineReady(page, timeout = 35000) {
  await page.waitForFunction(
    () => {
      const api = window.__LOCUS_WEB__;
      if (!api) return false;
      const t = api.engine.getTelemetry();
      return !t.loading && t.drawCalls > 0;
    },
    { timeout },
  );
}

try {
  // ---------------------------------------------------------------------------
  // 1. Non-XR browser graceful fallback
  // ---------------------------------------------------------------------------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { consoleErrors, httpErrors } = attachErrorCollectors(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'xr', { value: undefined, configurable: true });
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);
    const tNoXR = await page.evaluate(() => window.__LOCUS_WEB__.engine.getTelemetry());
    assert(tNoXR.xrSupported === false && tNoXR.xrActive === false, `Expected non-XR state, got ${JSON.stringify(tNoXR)}`);

    await page.click('[data-action="vr"]');
    await page.waitForTimeout(250);
    const toast = await page.locator('.locus-toast').innerText();
    assert(toast.toLowerCase().includes('webxr'), `Expected graceful WebXR guidance toast, got: ${toast}`);
    assert(consoleErrors.length === 0, `Non-XR console errors: ${consoleErrors.join(' | ')}`);
    assert(httpErrors.length === 0, `Non-XR HTTP errors: ${httpErrors.join(' | ')}`);
    console.log('PASS 1/4 non-xr-graceful-fallback:', toast);
    await page.close();
  }

  // ---------------------------------------------------------------------------
  // 2. Mock navigator.xr capability detection + rejected-session error recovery
  // ---------------------------------------------------------------------------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { consoleErrors, httpErrors } = attachErrorCollectors(page);
    await page.addInitScript(() => {
      window.__startupProbes=0;
      const fakeXR = {
        isSessionSupported: async (mode) => {
          window.__startupProbes++;
          return mode === 'immersive-vr';
        },
        requestSession: async () => {
          throw new Error('Synthetic test stub: no physical XR display attached');
        },
      };
      Object.defineProperty(navigator, 'xr', { value: fakeXR, configurable: true });
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);
    await page.waitForTimeout(200);

    const xrState = await page.evaluate(() => ({
      telemetry: window.__LOCUS_WEB__.engine.getTelemetry(),
      windows: /\bWindows\b/i.test(navigator.userAgent),
      startupProbes: window.__startupProbes,
      vrBtnAvailable: document.querySelector('[data-action="vr"]')?.classList.contains('is-available') ?? false,
    }));
    assert(xrState.vrBtnAvailable && (xrState.windows
      ? xrState.startupProbes===0 && !xrState.telemetry.xrSupported
      : xrState.startupProbes===1 && xrState.telemetry.xrSupported),
      `WebXR detection failed: ${JSON.stringify(xrState)}`);

    await page.click('[data-action="vr"]');
    await page.waitForTimeout(300);
    const postClick = await page.evaluate(() => ({
      xrActive: window.__LOCUS_WEB__.engine.getTelemetry().xrActive,
      toast: document.querySelector('.locus-toast')?.textContent || '',
    }));
    assert(postClick.xrActive === false && postClick.toast.includes('Synthetic test stub'), `Error recovery failed: ${JSON.stringify(postClick)}`);
    assert(consoleErrors.length === 0, `Error-recovery console errors: ${consoleErrors.join(' | ')}`);
    assert(httpErrors.length === 0, `Error-recovery HTTP errors: ${httpErrors.join(' | ')}`);
    console.log('PASS 2/4 webxr-capability-and-error-recovery:', JSON.stringify(postClick));
    await page.close();
  }

  // ---------------------------------------------------------------------------
  // Windows OpenXR drivers may launch a desktop application on capability
  // queries. Only explicit clicks may contact the runtime.
  {
    const page=await browser.newPage({viewport:{width:1360,height:840},locale:'en-US'});
    const {consoleErrors,httpErrors}=attachErrorCollectors(page);
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'});
      const attempts=window.__attempts=[];
      Object.defineProperty(navigator,'xr',{value:{
        isSessionSupported:async()=>{attempts.push('probe');return false;},
        requestSession:async()=>{
          attempts.push(navigator.userActivation.isActive ? 'click' : 'background');
          if(attempts.length===1) await new Promise(resolve=>{window.__rejectVR=resolve;});
          throw new DOMException('No headset','NotSupportedError');
        },
      }});
    });
    await page.goto(baseUrl+'?scene=totality',{waitUntil:'domcontentloaded'});
    await waitEngineReady(page);
    const shots=process.env.XR_CAPTURE_DIR;
    await page.click('[data-panel=controls]');
    await page.click('[data-guide=VR]');
    await page.locator('.pc-vr-note').waitFor({state:'visible'});
    if(shots) {
      await page.waitForTimeout(350);
      await page.screenshot({path:shots+'/pc-xr-guide.png'});
    }
    await page.keyboard.press('Escape');
    const attempts=()=>page.evaluate(()=>window.__attempts);
    assert((await attempts()).length===0,'The 2D visit must leave SteamVR alone');
    const current=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.camera.fov);
    const fov=await current();
    for(let i=0;i<2;i++) {
      await page.click('[data-action=vr]');
      if(i===0) {
        await page.locator('.locus-toast.is-visible').filter({hasText:'Connecting to VR'}).waitFor();
        if(shots) {
          await page.waitForTimeout(220);
          await page.screenshot({path:shots+'/pc-xr-pending.png'});
        }
        await page.click('[data-action=vr]');
        assert((await attempts()).length===1,'Do not submit twice while the runtime starts');
        await page.evaluate(()=>window.__rejectVR());
      }
      await page.locator('.locus-toast.is-visible').filter({hasText:'OpenXR'}).waitFor({timeout:4000});
      assert(Math.abs((await current())-fov)<.1,'Rejected session must preserve zoom');
    }
    for (const width of [768,360]) {
      await page.setViewportSize({width,height:680});
      const overlap=await page.evaluate(()=>{
        const chip=document.querySelector('[data-room-return]').getBoundingClientRect();
        const text=document.querySelector('.locus-toast').getBoundingClientRect();
        return chip.left<text.right && chip.right>text.left && chip.top<text.bottom && chip.bottom>text.top;
      });
      assert(!overlap,'VR retry must keep Show room clear at width '+width);
    }
    await page.setViewportSize({width:1360,height:840});
    const clicks=await attempts();
    assert(clicks.join(',')==='click,click','Expected one attempt per gesture, got '+clicks);
    assert(!consoleErrors.length && !httpErrors.length,'Unexpected browser errors '+[...consoleErrors,...httpErrors]);
    if(shots) {
      await page.waitForTimeout(300);
      await page.screenshot({path:shots+'/pc-xr-retry.png'});
    }
    console.log('PASS no SteamVR probing during flat browsing, one attempt per click, retry preserves framing');
    await page.close();
  }
  // 3. Full mock XRSession lifecycle: enter -> stereo frame -> input -> exit recovery
  // ---------------------------------------------------------------------------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { consoleErrors, httpErrors } = attachErrorCollectors(page);

    await page.addInitScript((large) => {
      // Ensure makeXRCompatible always resolves on headless WebGL2 contexts
      if (typeof WebGL2RenderingContext !== 'undefined') {
        WebGL2RenderingContext.prototype.makeXRCompatible = async function () {};
      }
      if (typeof WebGLRenderingContext !== 'undefined') {
        WebGLRenderingContext.prototype.makeXRCompatible = async function () {};
      }
      // Force Three.js WebXRManager onto the XRWebGLLayer path so we can back it with a real WebGL2 FBO
      Object.defineProperty(window, 'XRWebGLBinding', { value: undefined, configurable: true });

      const harness = {
        requestedMode: null,
        requestedInit: null,
        requestedRefSpace: null,
        framebufferScaleFactor: null,
        fixedFoveation: null,
        xrFrameCount: 0,
        sessionEnded: false,
        inputSources: [],
        session: null,
      };
      window.__MOCK_XR__ = harness;

      // Symmetric 90° FOV perspective matrix (near=0.06, far=2000) in column-major order
      function makePerspective(fovRad, aspect, near, far) {
        const f = 1.0 / Math.tan(fovRad / 2);
        const nf = 1 / (near - far);
        return new Float32Array([
          f / aspect, 0, 0, 0,
          0, f, 0, 0,
          0, 0, (far + near) * nf, -1,
          0, 0, 2 * far * near * nf, 0,
        ]);
      }

      function makeTranslateMatrix(x, y, z) {
        return new Float32Array([
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          x, y, z, 1,
        ]);
      }

      // Rotate a physical IPD about the tracked head, with room-scale drift.
      function eyeMatrix(delta) {
        const angle = (harness.headYaw ?? 0) * Math.PI / 180;
        const c = Math.cos(angle), s = Math.sin(angle);
        const m = makeTranslateMatrix((harness.headX ?? 0) + delta * c, harness.headY ?? 1.55,
          (harness.headZ ?? 0) - delta * s);
        const pitch = (harness.headPitch ?? 0) * Math.PI / 180;
        const a = Math.cos(pitch), b = Math.sin(pitch);
        m[0] = c; m[2] = -s;
        m[4] = s*b; m[5] = a; m[6] = c*b;
        m[8] = s*a; m[9] = -b; m[10] = c*a;
        return m;
      }

      function controllerMatrix(){
        const h=(harness.yaw ?? 0)*Math.PI/180, p=(harness.pitch ?? 0)*Math.PI/180;
        const c=Math.cos(h), s=Math.sin(h), a=Math.cos(p), b=Math.sin(p);
        return new Float32Array([
          c,0,s,0,
          -s*b,a,c*b,0,
          -s*a,-b,c*a,0,
          harness.aimX ?? .22,harness.aimY ?? 1.15,-.35,1,
        ]);
      }

      class MockXRWebGLLayer {
        constructor(_session, gl, init = {}) {
          const scale = typeof init.framebufferScaleFactor === 'number' ? init.framebufferScaleFactor : 1.0;
          harness.framebufferScaleFactor = scale;
          this.framebufferWidth = Math.round((large ? 3200 : 1440) * scale);
          this.framebufferHeight = this.framebufferWidth / 2;
          this.ignoreDepthValues = false;
          this._foveation = 0;

          // Real WebGL2 FBO so Three.js renders actual stereo left/right eye draw calls cleanly
          // The browser owns this allocation. Leave the app's cached texture
          // bindings intact, including the last star map on a bare View.
          const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
          const prevFrame = gl.getParameter(gl.FRAMEBUFFER_BINDING);
          const prevRender = gl.getParameter(gl.RENDERBUFFER_BINDING);
          const fbo = gl.createFramebuffer();
          const colorTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, colorTex);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA8,
            this.framebufferWidth,
            this.framebufferHeight,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            null,
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

          const depthRb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.framebufferWidth, this.framebufferHeight);

          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
          gl.bindFramebuffer(gl.FRAMEBUFFER, prevFrame);
          gl.bindTexture(gl.TEXTURE_2D, prevTex);
          gl.bindRenderbuffer(gl.RENDERBUFFER, prevRender);

          this.framebuffer = fbo;
          harness.stereo = () => {
            const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            const w=this.framebufferWidth,h=this.framebufferHeight;
            const pixels = new Uint8Array(w*h*4);
            gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            // immersive-vr has an opaque compositor. Sample coverage on
            // leaf edges is not alpha to composite against a white page.
            for(let i=3;i<pixels.length;i+=4)pixels[i]=255;
            gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
            const c=document.createElement('canvas');
            c.width=w; c.height=h;
            const ctx=c.getContext('2d');
            const raster=ctx.createImageData(w,h);
            for(let i=0;i<h;i++) raster.data.set(pixels.subarray((h-i-1)*w*4,(h-i)*w*4),i*w*4);
            ctx.putImageData(raster,0,0);
            return c.toDataURL().split(',')[1];
          };
        }
        get fixedFoveation() {
          return this._foveation;
        }
        set fixedFoveation(v) {
          this._foveation = v;
          harness.fixedFoveation = v;
        }
        getViewport(view) {
          const halfW = Math.floor(this.framebufferWidth / 2);
          const scale = harness.scales?.[view.eye] ?? 1;
          if (harness.applied) harness.applied[view.eye] = scale;
          return {
            x: view.eye === 'left' ? 0 : halfW,
            y: 0,
            width: Math.floor(halfW*scale),
            height: Math.floor(this.framebufferHeight*scale),
          };
        }
      }
      window.XRWebGLLayer = MockXRWebGLLayer;

      function makeButtons() {
        return Array.from({ length: 6 }, () => ({ pressed: false, touched: false, value: 0 }));
      }

      class MockXRSession extends EventTarget {
        constructor() {
          super();
          this.renderState = { depthNear: 0.06, depthFar: 2000, baseLayer: null };
          this.environmentBlendMode = 'opaque';
          this.enabledFeatures = ['local-floor'];
          this._ended = false;
          this._rafIds = new Set();
          this.inputSources = [
            {
              handedness: 'left',
              targetRayMode: 'tracked-pointer',
              targetRaySpace: { __id: 'left-ray' },
              gripSpace: { __id: 'left-grip' },
              gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons() },
            },
            {
              handedness: 'right',
              targetRayMode: 'tracked-pointer',
              targetRaySpace: { __id: 'right-ray' },
              gripSpace: { __id: 'right-grip' },
              gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons() },
            },
          ];
          harness.inputSources = this.inputSources;
          harness.replace = next => {
            const added=next.filter(src=>!this.inputSources.includes(src));
            const removed=this.inputSources.filter(src=>!next.includes(src));
            this.inputSources=harness.inputSources=next;
            this.dispatchEvent(Object.assign(new Event('inputsourceschange'), {added,removed}));
          };
        }
        updateRenderState(next) {
          this.renderState = { ...this.renderState, ...next };
        }
        async requestReferenceSpace(type) {
          harness.requestedRefSpace = type;
          return harness.space=Object.assign(new EventTarget(), { __type: type });
        }
        requestAnimationFrame(cb) {
          if (this._ended) return 0;
          const id = window.requestAnimationFrame((now) => {
            this._rafIds.delete(id);
            if (this._ended) return;
            harness.xrFrameCount++;
            const proj = makePerspective(Math.PI / 2, 1.0, this.renderState.depthNear || 0.06, this.renderState.depthFar || 2000);
            const controls = eye => harness.scales ? {
              recommendedViewportScale: eye === 'left' ? .84 : 1,
              requestViewportScale(value) { harness.scales[eye]=value; },
            } : {};
            const frame = {
              session: this,
              getViewerPose: () => harness.lostTracking ? null : ({
                transform: { matrix: eyeMatrix(0) },
                views: [
                  { ...controls('left'), eye: 'left', transform: { matrix: eyeMatrix(-0.032) }, projectionMatrix: proj },
                  { ...controls('right'), eye: 'right', transform: { matrix: eyeMatrix(0.032) }, projectionMatrix: proj },
                ],
              }),
              getPose: (space) => space?.__id==='untracked' ? null : ({
                transform: {
                  ...(space?.__id==='pinch-grip' ? {position:harness.gripPosition} : {}),
                  matrix: space?.__id==='pinch-grip' ?
                    makeTranslateMatrix(harness.gripPosition.x,harness.gripPosition.y,harness.gripPosition.z) :
                    space && space.__id === 'left-ray'
                      ? makeTranslateMatrix(-0.22, 1.15, -0.35)
                      : controllerMatrix(),
                },
                emulatedPosition: false,
              }),
            };
            if(harness.transientEvent) {
              const phase=harness.transientEvent;
              harness.transientEvent=null;
              const send=type=>this.dispatchEvent(Object.assign(new Event(type),{inputSource:harness.transient,frame}));
              if (phase==='begin' || phase==='tap') send('selectstart');
              if (phase==='tap' || phase==='end') send('select');
              if (phase==='tap' || phase==='end' || phase==='cancel') {
                send('selectend');
                harness.replace([]);
              }
            }
            if(harness.pinch) {
              this.dispatchEvent(Object.assign(new Event('selectstart'),{inputSource:this.inputSources[1],frame}));
              harness.pinch=false;
            }
            cb(now, frame);
          });
          this._rafIds.add(id);
          return id;
        }
        cancelAnimationFrame(id) {
          this._rafIds.delete(id);
          window.cancelAnimationFrame(id);
        }
        async end() {
          if (this._ended) return;
          this._ended = true;
          harness.sessionEnded = true;
          for (const id of this._rafIds) window.cancelAnimationFrame(id);
          this._rafIds.clear();
          this.dispatchEvent(new Event('end'));
        }
      }

      const fakeXR = {
        isSessionSupported: async (mode) => mode === 'immersive-vr',
        requestSession: async (mode, init) => {
          harness.requestedMode = mode;
          harness.requestedInit = init || null;
          const session = new MockXRSession();
          harness.session = session;
          // Fire inputsourceschange shortly after session binds so controller rays connect
          setTimeout(() => {
            if (!session._ended) {
              const ev = new Event('inputsourceschange');
              ev.added = session.inputSources;
              ev.removed = [];
              session.dispatchEvent(ev);
            }
          }, 50);
          return session;
        },
      };
      Object.defineProperty(navigator, 'xr', { value: fakeXR, configurable: true });
    },Boolean(process.env.XR_CAPTURE_DIR));

    await page.goto(baseUrl+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay', { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);

    const beforeEnter = await page.evaluate(() => {
      const eng = window.__LOCUS_WEB__.engine;
      return {
        state: eng.getState(),
        telemetry: eng.getTelemetry(),
      };
    });

    // Enter VR through real UI button
    await page.click('[data-action="vr"]');
    await page.waitForFunction(
      () => window.__LOCUS_WEB__.engine.getTelemetry().xrActive && window.__MOCK_XR__.xrFrameCount >= 5,
      { timeout: 10000 },
    );

    const inXR = await page.evaluate(() => {
      const eng = window.__LOCUS_WEB__.engine;
      const hudHidden = document.querySelector('.locus-hud')?.classList.contains('is-xr-hidden') ?? false;
      const tel = eng.getTelemetry();
      return {
        xrActive: tel.xrActive,
        drawCalls: tel.drawCalls,
        hudHidden,
        rigY: eng.xrRig.position.y,
        rigYaw: eng.xrRig.rotation.y,
        seatFloorY: tel.seatPose?.floorY ?? null,
        refSpace: window.__MOCK_XR__.requestedRefSpace,
        scale: window.__MOCK_XR__.framebufferScaleFactor,
        foveation: window.__MOCK_XR__.fixedFoveation,
        xrFrameCount: window.__MOCK_XR__.xrFrameCount,
      };
    });

    assert(inXR.xrActive === true, `Expected xrActive=true: ${JSON.stringify(inXR)}`);
    assert(inXR.hudHidden === true, `Expected HUD hidden in VR: ${JSON.stringify(inXR)}`);
    assert(inXR.refSpace === 'local-floor', `Expected local-floor reference space, got ${inXR.refSpace}`);
    assert(Math.abs(inXR.scale - 0.9) < 1e-4, `Expected Quest 3 framebufferScaleFactor=0.9, got ${inXR.scale}`);
    assert(Math.abs(inXR.foveation - 0.8) < 1e-4, `Expected Quest 3 fixedFoveation=0.8, got ${inXR.foveation}`);
    assert(Math.abs(inXR.rigY - inXR.seatFloorY) < 1e-4, `Expected xrRig.y=${inXR.seatFloorY}, got ${inXR.rigY}`);
    assert(inXR.drawCalls > 10, `Expected stereo drawCalls > 10, got ${inXR.drawCalls}`);

    const binocular = () => page.evaluate(() => {
      const e=window.__LOCUS_WEB__.engine;
      const [l,r]=e.renderer.xr.getCamera().cameras.map(a=>a.matrixWorld.elements);
      const t=e.getTelemetry().seatPose;
      return {
        x:(l[12]+r[12])*.5,z:(l[14]+r[14])*.5,seat:[t.x,t.z],
        yaw:Math.atan2(l[8]+r[8],l[10]+r[10])-t.yawRadians
      };
    });
    const startEyes=await binocular();
    assert(Math.hypot(startEyes.x-startEyes.seat[0],startEyes.z-startEyes.seat[1]) < .0001,
      'Seat should be centred between the eyes, not at the left eye: '+JSON.stringify(startEyes));

    // Test 3a: read the actual XR framebuffer, not the desktop mirror.
    const capture = async name => {
      if (!process.env.XR_CAPTURE_DIR) return;
      mkdirSync(process.env.XR_CAPTURE_DIR,{recursive:true});
      const data = await page.evaluate(()=>window.__MOCK_XR__.stereo());
      writeFileSync(join(process.env.XR_CAPTURE_DIR,name+'.png'),Buffer.from(data,'base64'));
      const panel = await page.evaluate(()=>{
        const ui=window.__LOCUS_WEB__.engine.spatialMenu;
        return ui.pointable?ui.canvas.toDataURL().split(',')[1]:null;
      });
      if(panel)writeFileSync(join(process.env.XR_CAPTURE_DIR,name+'-panel.png'),Buffer.from(panel,'base64'));
    };
    const frames = async n => {
      const before = await page.evaluate(()=>window.__MOCK_XR__.xrFrameCount);
      await page.waitForFunction(target=>window.__MOCK_XR__.xrFrameCount>=target,before+n,{timeout:8000});
    };
    const press = async (button,x=0,y=1.45,index=1) => {
      await page.evaluate(([x,y])=>Object.assign(window.__MOCK_XR__,{aimX:x,aimY:y}),[x,y]);
      await frames(3);
      await page.evaluate(([i,k])=>{window.__MOCK_XR__.inputSources[k].gamepad.buttons[i].pressed=true;},[button,index]);
      await frames(3);
      await page.evaluate(([i,k])=>{window.__MOCK_XR__.inputSources[k].gamepad.buttons[i].pressed=false;},[button,index]);
      await frames(3);
    };
    await capture('xr-instructions');
    const mode=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.spatialMenu.mode);
    assert(await mode()==='bar','Entry needs a pointable launcher');
    await press(0,0,1.33); // instruction text, not a button
    assert(await mode()==='bar','Missing a small target should not change the panel');
    await press(0,.43,1.33);
    assert(await mode()==='menu','Select the labelled menu button');
    await page.evaluate(()=>{window.__MOCK_XR__.headYaw=115;});
    await frames(6);
    const beforeRecall=await page.evaluate(()=>window.__LOCUS_WEB__.engine.xrRig.rotation.y);
    await press(4);
    assert(await page.evaluate(yaw=>{
      const e=window.__LOCUS_WEB__.engine, ui=e.spatialMenu;
      const target=ui.panel.position.clone().project(e.camera);
      return ui.mode==='menu' && Math.abs(target.x)<.1 && Math.abs(target.y)<.2 && e.xrRig.rotation.y===yaw;
    },beforeRecall),'Recall a lost panel in the current direction without turning the viewer');
    await capture('xr-recalled');
    await press(4);
    assert(await mode()==='hidden','Press the shortcut again to dismiss the visible panel');
    await page.evaluate(()=>{window.__MOCK_XR__.headYaw=0;});
    await frames(6);
    await press(4);
    await press(0,.06,1.84); // Toolbar
    await press(0,-.51,1.18); // bar: Places
    assert(await page.evaluate(()=>{
      const menu=window.__LOCUS_WEB__.engine.spatialMenu;
      return menu.overlay==='places' && menu.section===0;
    }),'The entry bar opens curated scenes, never a different Room');
    await frames(9);
    await capture('xr-entry-places');
    await press(5); // dismiss the overlay
    assert(await mode()==='menu','B in a subpanel should go back');
    // Keep the trigger depressed as the Rooms tab opens a card under it.
    // A replacement controller still reporting that press is not a new click.
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{aimX:-.16,aimY:1.563}));
    await frames(4);
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[1].gamepad.buttons[0].pressed=true;});
    await frames(5);
    const currentRoom=await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      h.held=h.inputSources[1];
      h.replace([h.inputSources[0]]);
      return window.__LOCUS_WEB__.engine.getState().roomId;
    });
    await frames(6);
    await page.evaluate(()=>{const h=window.__MOCK_XR__;h.replace([h.inputSources[0],{...h.held}]);delete h.held;});
    await frames(10);
    assert(await page.evaluate(id=>{
      const e=window.__LOCUS_WEB__.engine,ui=e.spatialMenu;
      return e.getState().roomId===id && !e.getTelemetry().loading && ui.overlay==='places' && ui.section===1;
    },currentRoom),'A held trigger across reconnection cannot select the newly revealed card');
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[1].gamepad.buttons[0].pressed=false;});
    await frames(3);
    await press(5);
    await press(5);
    assert(await mode()==='hidden','B at the top level closes the menu');
    await press(4);
    await capture('xr-explore');
    const aim=async(yaw,pitch)=>{
      await page.evaluate(([yaw,pitch])=>Object.assign(window.__MOCK_XR__,{yaw,pitch}),[yaw,pitch]);
      await frames(6);
    };
    const landingState=()=>page.evaluate(()=> {
      const e=window.__LOCUS_WEB__.engine;
      return {spot:e.spatialMenu.target.destination?.toArray(),pos:e.getState().position,open:e.spatialMenu.aiming,yaw:e.xrRig.rotation.y};
    });
    await press(0,.16,1.45); // Teleport
    await press(0,.26,1.19); // window, no move
    const rejected=await landingState();
    assert(!rejected.open && !rejected.pos,'A window should block a headset teleport');
    await press(4);
    await press(0,.16,1.45);
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{aimX:.26,aimY:1.19}));
    await aim(0,-45);
    const visibleRays = () => page.evaluate(() => {
      let count = 0;
      window.__LOCUS_WEB__.engine.xrRig.traverse(obj => {
        if (obj.visible && obj.name.startsWith('LocusXRControllerRay_')) count++;
      });
      return count;
    });
    assert(await visibleRays() === 0, 'The landing arc replaces the straight ray');
    const table=await landingState();
    assert(table.open&&!table.spot,'A desk is not a walkable destination');
    await capture('xr-protected');
    await aim(-20,-20);
    const edge=await landingState();
    assert(!edge.spot,'A footprint overlapping the window frame is blocked');
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{aimY:1.69}));
    await aim(-20,-37);
    const landing=await landingState();
    await capture('xr-target');
    assert(landing.open && landing.spot && !landing.pos,'Show the clear target before confirmation');
    await press(0,.26,1.69);
    const arrival=await landingState();
    assert(!arrival.open && JSON.stringify(arrival.pos)===JSON.stringify(landing.spot) &&
      arrival.yaw===landing.yaw,'Trigger moves to the previewed spot without rotating the rig');
    await capture('xr-arrived');
    await aim(0,0);
    await press(3);
    await press(4);
    console.log('PASS floor aiming, obstructed hits and explicit confirmation');
    // Simulate a hand input source with a tracked ray and no gamepad.
    const pinch=async(x,y,yaw=0,pitch=0)=>{
      await page.evaluate(([aimX,aimY,yaw,pitch])=>{
        Object.assign(window.__MOCK_XR__,{aimX,aimY,yaw,pitch});
      },[x,y,yaw,pitch]);
      await frames(6);
      await page.evaluate(()=>{window.__MOCK_XR__.pinch=true;});
      await frames(6);
    };
    await press(4);
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__, src=h.inputSources[1];
      h.savedPad=src.gamepad;
      src.hand=new Map();
      src.gamepad=null;
    });
    await pinch(0,1.5);
    await pinch(.16,1.45);
    assert((await landingState()).open,'Pinch should reach floor targeting without a gamepad');
    await pinch(.26,1.69,-20,-37);
    const pinchLand=await landingState();
    assert(!pinchLand.open && pinchLand.pos && pinchLand.pos[2]===arrival.pos[2],'Confirm a previewed landing with a pinch');
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__, src=h.inputSources[1];
      src.hand=null;src.gamepad=h.savedPad;
    });
    await aim(0,0);
    await press(3);
    await press(4);
    console.log('PASS mock XRSession selectstart with a hand and no gamepad');
    const stateXR = ()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
    // Simulate a switch from two pads to a headset exposing eyes, hands,
    // transient input and a single right controller, then to pinch alone.
    await press(4);
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      const [left,right]=h.inputSources;
      h.pads=[left,right];
      const hand=(source)=>({...source,hand:new Map()});
      h.hands=h.pads.map(hand);
      h.replace([]);
      h.replace([
        { ...left, targetRayMode:'gaze', gamepad:null },
        ...h.hands,
        { ...left, targetRayMode:'transient-pointer', gamepad:null, targetRaySpace:{__id:'untracked'} },
        right,
      ]);
    });
    await frames(6);
    const soloPress=(i,x,y)=>press(i,x,y,4);
    const inputState=()=>page.evaluate(()=>{
      const e=window.__LOCUS_WEB__.engine, ui=e.spatialMenu;
      return {mode:ui.mode,overlay:ui.overlay,tab:ui.page,sticks:ui.shownSticks,menu:ui.shownMenu,
        gazePinch:e.xrManager.layout.gazePinch, pinchTravel:e.xrManager.layout.pinchTravel,
        cursors:ui.cursors.map(c=>c.visible), panel:ui.panel.position.toArray(),rig:e.xrRig.position.toArray(),
        feet:e.feet.toArray(),yaw:e.xrRig.rotation.y,limit:ui.atLimit};
    });
    await soloPress(4);
    await soloPress(0,.43,1.71);
    const solo=await inputState();
    await capture('xr-solo');
    assert(solo.mode==='menu' && solo.tab===2 && solo.sticks==='single' && solo.menu==='right' && solo.cursors[4] &&
      !solo.cursors[0] && !solo.cursors[2], 'Ray 5 can open controls without competing hand / gaze cursors');
    await soloPress(4);
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[4].gamepad.axes[3]=-1;});
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().position!==null);
    assert(!!(await stateXR()).position,'The single controller moves the wearer forward');
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[4].gamepad.axes[3]=0;});
    await soloPress(3);
    await soloPress(4);
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      h.replace(h.hands);
    });
    await frames(5);
    const hands=await inputState();
    await capture('xr-hands');
    assert(!hands.gazePinch && !hands.pinchTravel,'Tracked hand rays replace earlier gaze hints');
    assert(hands.menu==='pinch' && hands.sticks==='none' && hands.tab===2,'Hands change open controls in place');
    await pinch(-.43,1.71);
    await pinch(-.43,1.33); // Move
    const steps=await inputState();
    await capture('xr-step');
    assert(steps.overlay==='steps','Reach height steps without switching travel modes');
    const difference=(a,b)=>a.map((v,i)=>v-b[i]);
    const same=(a,b)=>Math.hypot(...difference(a,b))<1e-5;
    const up=[0,.75,0];
    await pinch(.46,1.25); // Rise once
    const raised=await inputState();
    assert(same(difference(raised.rig,steps.rig),up) && same(difference(raised.panel,steps.panel),up) &&
       steps.yaw===raised.yaw,'Pinch lifts by one step and keeps the same panel and heading');
    await frames(8);
    assert(same(raised.rig,(await inputState()).rig),'Never continue to fly on a hover');
    await pinch(.46,1.13); // Lower
    await pinch(-.223,1.39); // 25 cm
    await pinch(-.165,1.25); // Forward
    const advanced=await inputState();
    assert(same(difference(advanced.rig,steps.rig),[-.25*Math.sin(steps.yaw),0,-.25*Math.cos(steps.yaw)]),
      'Step size follows the active choice and the panel heading');
    await pinch(-.165,1.13); // Backward
    await pinch(-.461,1.19); // Left
    await capture('xr-step-side');
    await pinch(.132,1.19); // Right
    assert(same((await inputState()).rig,steps.rig),'Inverse selections return to the start');
    await pinch(.475,1.39); // Done
    assert((await inputState()).mode==='hidden','Done closes the panel');
    await pinch(0,1.5);
    await pinch(-.43,1.33); // Move
    assert((await inputState()).overlay==='steps','Can reopen Move in Fly');
    await pinch(.19,1.39); // 2 m
    for(let i=0;i<10;i++) await pinch(.46,1.25);
    await capture('xr-step-limit');
    const limit=await inputState();
    await pinch(.46,1.25);
    const stop=await inputState();
    assert(stop.limit && same(stop.rig,limit.rig) && same(stop.panel,limit.panel),
      'Vertical flight boundary stops rig and menu together');
    await pinch(-.47,1.39); // Explore
    await pinch(.43,1.71); // Controls
    await capture('xr-steps-help');
    assert((await inputState()).tab===2,'Can read step guidance at the edge of Fly');
    await pinch(-.43,1.71);
    await pinch(-.16,1.45); // Back to seat
    const reset=await stateXR();
    assert(!reset.flying && !reset.position,'Back to seat from hand-only navigation');
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      h.replace([]);
      h.replace(h.pads);
    });
    await frames(5);
    await press(4);
    console.log('PASS five inputs, one controller, hand controls, six step directions and return');
    // A system overlay can suspend animation without a single hidden
    // frame, then return hands several frames before a newly created pad.
    await press(4);
    const beforeOverlay=await inputState();
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__, session=h.session;
      session.visibilityState='visible-blurred';
      session.dispatchEvent(new Event('visibilitychange'));
      h.replace(h.hands);
      session.visibilityState='visible';
      session.dispatchEvent(new Event('visibilitychange'));
    });
    await frames(6);
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__, right={...h.pads[1]};
      right.gamepad.axes=[0,0,.72,-.68];
      right.gamepad.buttons[0].pressed=true;
      h.replace([h.hands[0],right]);
    });
    await frames(7);
    const afterOverlay=await inputState();
    assert((await stateXR()).seatId===reset.seatId && same(beforeOverlay.rig,afterOverlay.rig) &&
      beforeOverlay.yaw===afterOverlay.yaw,'A late controller must not advance the seat, walk or snap');
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      h.pads[1].gamepad.axes=[0,0,0,0];
      h.pads[1].gamepad.buttons[0].pressed=false;
      h.replace(h.pads);
    });
    await frames(6);
    await press(4);
    assert((await inputState()).mode==='menu','The new button press works on release and return');
    console.log('PASS overlay without hidden frames, hands first and a delayed replacement controller');

    const places = async ()=>{
      await press(0,.06,1.84);
      assert(await mode()==='bar','Toolbar restores the entry guide');
      await press(0,-.51,1.18);
    };
    const adjust = ()=>press(0,.28,1.84);
    const back = ()=>press(0,.26,1.84);
    await places();
    await frames(8);
    assert(await page.evaluate(()=>window.__LOCUS_WEB__.engine.spatialMenu.section===1),
      'The toolbar must reopen Rooms after leaving Places for other controls');
    await capture('xr-remembered-rooms');
    await press(0,-.43,1.71);
    await frames(6);
    await capture('xr-places');
    await press(0,.43,1.10); // next page, then switch categories
    await capture('xr-places-next');
    await press(0,.16,1.71);
    await frames(10);
    await capture('xr-views');
    await press(0,.43,1.71);
    await capture('xr-seats');
    await back();
    await places();
    assert(await page.evaluate(()=>window.__LOCUS_WEB__.engine.spatialMenu.section===2),
      'Seat leaves the remembered Views tab intact');
    await back();
    await adjust();
    await capture('xr-room-options');
    await press(0,-.20,1.355); // first interactive row, turn off fire
    assert(Object.values((await stateXR()).interactiveStates).includes('off'),'Room adjustment switches the hearth off');
    await press(0,.52,1.355);
    assert(Object.values((await stateXR()).interactiveStates).includes('full'),'Room adjustment restores the hearth');
    await press(0,.43,1.71); // Playback
    await press(0,.05,1.47);
    assert((await stateXR()).soundVolume===.5,'Playback selection changes volume');
    await back();
    await press(0,0,1.71); // Sky tab
    await capture('xr-sky');
    await press(0,0,1.58); // Rain
    const rainy=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
    assert(rainy.air.weather==='rain' && rainy.seatId===beforeEnter.state.seatId,'Pointing at Rain should not change seats');
    await capture('xr-rain');
    await adjust();
    await press(0,.52,1.58);
    await press(0,.47,1.24);
    const heavy=await stateXR();
    assert(heavy.air.amount===1 && heavy.air.swell===1.8,'Headset weather intensity and swell');
    await capture('xr-adjust');
    await back();
    await press(0,-.44,1.58); // Clear
    const getRig = () => page.evaluate(() => {
      const rig=window.__LOCUS_WEB__.engine.xrRig;
      return [...rig.position.toArray(), ...rig.quaternion.toArray()];
    });
    const sceneBeforeEvent=await stateXR();
    const standing=await getRig();
    await press(0,-.48,1.205); // Solar eclipse. Guide, never turn the user.
    const eclipse = await page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
    assert(eclipse.air.sky==='solar' && eclipse.air.progress>0, 'Select a moving eclipse in VR');
    assert(JSON.stringify(standing)===JSON.stringify(await getRig()), 'Aiming must preserve the physical head pose');
    await capture('xr-guide');
    await press(4);
    await adjust();
    await capture('xr-phases');
    await press(0,.045,1.58);
    const totality=await stateXR();
    assert(!totality.air.playing && totality.air.progress===.5,'Headset eclipse phase scrub');
    assert(JSON.stringify(standing)===JSON.stringify(await getRig()),'Totality must not rotate the user');
    await press(4);
    await press(0,-.48,1.33); // Original
    const original=await stateXR();
    assert(original.air.sky==='original' && original.vista===sceneBeforeEvent.vista &&
      original.air.cycle===sceneBeforeEvent.air.cycle &&
      Math.abs(original.sunHour-sceneBeforeEvent.sunHour)<(original.air.cycle ? .25 : .0001),
      'Restore the clock and its previous playback rate on leaving the eclipse');
    assert(JSON.stringify(standing)===JSON.stringify(await getRig()),'Returning must preserve physical head pose');
    await press(4);
    await press(0,.43,1.71); // Controls tab
    await capture('xr-controls');
    await press(0,0,1.11);
    assert((await inputState()).overlay==='glide','Controls opens Glide choices');
    await capture('xr-glide');
    const comfort=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.glide.settings);
    assert((await comfort()).autoSteps,'Follow stair treads by default');
    await press(0,.43,1.145);
    assert(!(await comfort()).autoSteps,'Reach the stair option in VR');
    await press(0,0,1.145);
    assert((await comfort()).autoSteps,'Restore automatic stairs in VR');
    await press(0,.43,1.59);
    assert((await comfort()).motion==='steps','Step preference is reachable with a controller');
    await press(0,.43,1.48);
    assert((await comfort()).course==='locked','Heading lock is reachable with a controller');
    await capture('xr-glide-steps');
    await press(0,0,1.48);
    await press(0,0,1.59);
    assert((await comfort()).motion==='smooth' && (await comfort()).course==='stepped','Restore Glide defaults');
    await press(4); // Close
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[0].gamepad.axes[3]=-.83;});
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().position!==null);
    await frames(5);
    await capture('xr-glide-moving');
    const shade=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.glide.shade);
    assert((await shade())>.99,'Full peripheral protection before cruising');
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[0].gamepad.axes[3]=0;});
    await page.waitForFunction(()=>!window.__LOCUS_WEB__.engine.shade.mesh.visible);
    const pause = await inputState();
    await frames(5);
    assert(same(pause.feet,(await inputState()).feet) && (await shade())===0,'No drift after letting go');
    const moved=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
    assert(moved.position && moved.seatId===beforeEnter.state.seatId,'Left thumbstick should walk within a seat');
    await press(3);
    assert(await page.evaluate(()=>!window.__LOCUS_WEB__.engine.getState().position),'Thumbstick press should return to seat');
    await capture('xr-room');

    await verifyProfiles({page,stateXR,inputState,press,capture,frames});

    // Right thumbstick +0.9 -> -22.5° (-PI/8) comfort snap-turn
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{headX:.29,headZ:-.15,headYaw:23}));
    await frames(3);
    const pivot=await binocular();
    const yawBeforeSnap = inXR.rigYaw;
    await page.evaluate(() => {
      window.__MOCK_XR__.inputSources[1].gamepad.axes[2] = 0.9;
    });
    await page.waitForFunction(
      (prevYaw) => Math.abs(window.__LOCUS_WEB__.engine.xrRig.rotation.y - prevYaw) > 0.32,
      yawBeforeSnap,
      { timeout: 5000 },
    );
    const yawAfterSnap = await page.evaluate(() => {
      window.__MOCK_XR__.inputSources[1].gamepad.axes[2] = 0;
      return window.__LOCUS_WEB__.engine.xrRig.rotation.y;
    });
    const yawDelta = yawAfterSnap - yawBeforeSnap;
    assert(Math.abs(yawDelta - -Math.PI / 8) < 0.01, `Expected -22.5° (-0.3927 rad) snap-turn, got ${yawDelta}`);

    await frames(3);
    const turned=await binocular();
    assert(Math.hypot(pivot.x-turned.x,pivot.z-turned.z)<.0001,
      'Snap turn translated the binocular centre: '+JSON.stringify({pivot,turned}));
    // A runtime can reset its origin and deliver several frames with
    // no tracking. The new local coordinates must describe the old world pose.
    await page.evaluate(()=>{
      const h=window.__MOCK_XR__;
      Object.assign(h,{headX:0,headZ:0,headYaw:0,lostTracking:true});
      h.inputSources[0].gamepad.axes[3] = -1;
      h.space.dispatchEvent(new Event('reset'));
    });
    await frames(3);
    await page.evaluate(()=>{ window.__MOCK_XR__.lostTracking=false; });
    await frames(15);
    const rebased=await binocular();
    assert(Math.hypot(turned.x-rebased.x,turned.z-rebased.z,turned.yaw-rebased.yaw)<.0001,
      'Runtime reset moved the world: '+JSON.stringify({turned,rebased}));
    assert(await page.evaluate(()=>!window.__LOCUS_WEB__.engine.getState().position),
      'Held stick after reference reset started moving');
    await page.evaluate(()=>{window.__MOCK_XR__.inputSources[0].gamepad.axes[3]=0;});
    await frames(2);
    await press(3);
    console.log('PASS tracking-origin reset preserves world pose and requires fresh input');
    // A trigger away from the UI opens the panel. Grips are neutral
    // and B backs out. Never trade a user's space for a button press.
    const pinned=await stateXR();
    await press(0);
    assert(await mode()==='menu','Trigger reveals controls');
    await press(1);
    await press(5);
    await press(1);
    const unchanged=await stateXR();
    assert(await mode()==='hidden','B closes controls');
    for(const key of ['roomId','viewId','seatId','lightsOn'])assert(pinned[key]===unchanged[key],key+' moved without an explicit selection');
    console.log('PASS trigger, grip and B do not navigate places, seats or lighting');

    assert(await visibleRays() === 0, 'No idle rays should cross the view');

    // Board and operate the train with controller rays, with the desktop
    // HUD hidden. The previous panel tab and rig yaw must not affect aim.
    await frames(3);
    await press(4);
    await press(0,-.43,1.71);
    await places();
    assert(await page.evaluate(()=>window.__LOCUS_WEB__.engine.spatialMenu.section===1),
      'Returning after the controller profile checks keeps their Rooms tab');
    await press(0,-.43,1.71); // explicitly return to Scenes
    if (await page.evaluate(() => window.__LOCUS_WEB__.engine.catalog.views.some(v=>v.id==='destination.sunlit-bay'))) {
      const presets=JSON.parse(readFileSync(new URL('../src/core/scenes.json',import.meta.url),'utf8'));
      // Select the actual tile through its ray target. Keep page positions
      // independent of the editorial order and wait for BOTH dependencies.
      const choose = async(id,pageShot) => {
        const index=presets.findIndex(p=>p.id===id);
        assert(index>=0,'Missing featured Scene '+id);
        for(let i=0;i<Math.floor(index/6);i++) await press(0,.43,1.10);
        await frames(8);
        if (pageShot) await capture(pageShot);
        await press(0,index%2===0?-.31:.33,[1.563,1.417,1.27][Math.floor(index%6/2)]);
        await page.waitForFunction(({room,view})=>{
          const e=window.__LOCUS_WEB__.engine, s=e.getState();
          return s.roomId==='space.'+room && s.viewId==='destination.'+view && !e.getTelemetry().loading;
        },presets[index],{timeout:30000});
        await frames(8);
        assert(!(await stateXR()).vista,id+' must keep its Room');
        assert((await visibleRays())===0,'Selection should dismiss controller beams');
      };
      const reenter = async()=>{
        await press(4);
        await press(0,-.43,1.71); // Explore
        await places();
      };
      await choose('crescent-shore');
      const shoreState=await stateXR();
      assert(!shoreState.vista && shoreState.roomId==='space.horizon-atelier' && shoreState.position && !shoreState.flying,
        'Crescent Shore should open on the terrace with the Room visible');
      const headingError=await page.evaluate(()=>{
        const e=window.__LOCUS_WEB__.engine;
        const expected=e.currentSeatPose.yawRadians-e.getState().yawDeg*Math.PI/180;
        return Math.abs(e.xrRig.rotation.y+e.head.heading-expected);
      });
      assert(Math.cos(headingError)>.9999,'Respect the curated horizontal sightline in VR');
      const coastBudget=[];
      for (const heading of [0,90,180,-90]) {
        await page.evaluate(h=>{window.__MOCK_XR__.headYaw=h;},heading);
        await frames(10);
        const budget=await page.evaluate(()=>{
          const t=window.__LOCUS_WEB__.engine.getTelemetry();
          return [t.drawCalls,t.triangles];
        });
        assert(budget[0]>0 && budget[1]>0,'Render both eyes even at the back of the bay');
        coastBudget.push(budget);
        await capture('xr-shore-'+heading);
      }
      assert(Math.max(...coastBudget.map(pair=>pair[1]))<950000,
        "Distant shoreline meshes should share their cached coverage in both eyes");
      await page.evaluate(()=>{window.__MOCK_XR__.headYaw=0;});
      await frames(6);
      await reenter();
      await choose('atrium-clouds');
      assert((await stateXR()).air.weather==='clear','Cloud sea without snow');
      await capture('xr-atrium');
      await reenter();
      await choose('rainy-crescent','xr-weather-page');
      assert((await stateXR()).air.weather==='rain','Stay inside Courtyard during rain');
      await capture('xr-rain');
      await reenter();
      await choose('reef');
      assert((await stateXR()).air.weather==='clear','No stale rain underwater');
      await capture('xr-reef');
      await reenter();
      await choose('winter');
      const winter=await stateXR();
      assert(!winter.vista && winter.roomId==='space.christmas-cabin-living-room' && winter.air.weather==='snow',
        'Snowy ridge opens in the Christmas cabin with snowfall outside');
      await capture('xr-snow');
      await page.evaluate(()=>{window.__MOCK_XR__.headYaw=160;});
      await frames(8);
      await capture('xr-spruce');
      await page.evaluate(()=>{window.__MOCK_XR__.headYaw=0;});
      await frames(6);
      await reenter();
      await choose('starry-night');
      await capture('xr-galaxy');
      await reenter();
      await choose('orbit');
      await capture('xr-orbit');
      await reenter();
      await choose('cloud-promenade');
      await frames(9);
      await capture('xr-endless-colonnade');
      const depthFar=await page.evaluate(()=>{
        const session=window.__MOCK_XR__.session;
        const previous=session.renderState.depthFar;
        session.updateRenderState({depthFar:1000});
        return previous;
      });
      await frames(5);
      await capture('xr-endless-colonnade-1km');
      await page.evaluate(depthFar=>window.__MOCK_XR__.session.updateRenderState({depthFar}),depthFar);
      await reenter();
      await choose('event-horizon','xr-final-page');
      assert((await stateXR()).roomId==='space.horizon-atelier','Event Horizon opens on the Horizon deck');
      assert((await stateXR()).disc.flow===1,'Accretion disc on arrival');
      await capture('xr-ring');
      await press(4);
      await press(0,0,1.71);
      await capture('xr-disc');
      await press(0,.47,1.57);
      await press(0,-.115,1.45);
      const disc=(await stateXR()).disc;
      assert(disc.flow===2 && disc.doppler===0,'Independently adjust disc motion and beaming in stereo');
      await press(0,.32,1.33);
      assert(!(await stateXR()).motionEnabled,'Hold disc rotation from the headset');
      await press(0,.32,1.33);
      assert((await stateXR()).motionEnabled,'Resume from the same panel');
      await press(4);
      console.log('PASS stereo snowfield and accretion disc controls');
      await reenter();
      await choose('totality');
      const start=await stateXR();
      assert(!start.vista && start.roomId==='space.moon-viewing-tea-deck' &&
        start.air.sky==='solar' && start.air.solarElevation===15 && start.air.progress<.08 &&
        start.air.playing && start.pitchDeg<10 && await mode()==='hidden',
        'Start before totality under an open sky with no aim guide or forced zoom');
      await capture('xr-first-contact');
      await reenter();
      await choose('shallow-bay-lighthouse','xr-shore-page');
      const tower=await stateXR();
      assert(!tower.vista && tower.roomId==='space.lighthouse-lantern-room' &&
        tower.lightsOn && !tower.position,'The lighthouse opens at a real seat with the lights on');
      await capture('xr-lighthouse');
      await reenter();
      await choose('fireworks');
      const show=await stateXR();
      assert(show.air.sky==='fireworks' && show.air.playing && !show.vista && show.roomId==='space.hilltop-villa',
        'Start the fireworks at the villa with the Room showing');
      await capture('xr-fireworks');
      await page.evaluate(()=>{window.__MOCK_XR__.headPitch=30;});
      await frames(5);
      await capture('xr-fireworks-up');
      await page.evaluate(()=>{window.__MOCK_XR__.headPitch=0;});
      await frames(10);
      assert((await stateXR()).air.progress!==show.air.progress,'Fireworks should keep moving in VR');
      console.log('PASS Crescent Shore in four directions and animated Hanabi',JSON.stringify(coastBudget));
      await reenter();
    }
    await capture('xr-before-boarding');
    const raysVisibleInXR = await visibleRays();
    assert(raysVisibleInXR === 2, 'Connected controllers need both rays in the panel');
    let resume;
    const delay = new Promise(resolve => { resume=resolve; });
    await page.route(/room-ocean-line-car-scene.*\.(bin|glb)$/,async route=>{
      await delay;
      await route.continue();
    });
    try {
      await press(0,-.31,1.563); // Ocean Line, featured scene 1
      await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.spatialMenu.mode==='transfer',null,{timeout:3000});
      assert(await visibleRays()===0,'No controller rays across the loading strip');
      await capture('xr-boarding');
    } finally {
      resume();
    }
    await page.waitForFunction(()=>{
      const engine=window.__LOCUS_WEB__.engine;
      return engine.getState().journey?.time>0 && !engine.getTelemetry().loading;
    },null,{timeout:25000});
    assert(await page.evaluate(()=>window.__LOCUS_WEB__.engine.spatialMenu.mode==='hidden'),'Remove transfer UI on arrival');
    const readRide=()=>page.evaluate(()=>window.__LOCUS_WEB__.engine.getState());
    const boarded=await readRide();
    assert(boarded.seatId==='cab' && !boarded.vista && !boarded.journey.paused,'XR boarding should start in the cab');
    await capture('xr-cab');
    await press(4);
    await press(0,.06,1.84);
    await capture('xr-train-bar');
    await press(0,-.155,1.18);
    assert((await inputState()).tab===3,'Ride on the train toolbar goes directly to playback');
    await capture('xr-ride');
    await press(0,-.44,1.33);
    const held=await readRide();
    assert(held.journey.paused,'XR Stop train should hold the route');
    await press(0,.44,1.45);
    const fast=await readRide();
    assert(fast.journey.time===held.journey.time && fast.journey.speed===1.5,'Changing speed should keep the paused frame');
    await press(0,.153,1.71);
    await capture('xr-ride-sky');
    await press(0,.46,1.45);
    const overnight=await readRide();
    assert(overnight.sunHour===0 && overnight.journey.speed===1.5 && overnight.journey.paused,
      'Sky and ride controls should occupy separate hit targets');
    await press(0,-.153,1.71);
    await press(0,0,1.58);
    await press(0,-.44,1.33);
    await press(4);
    const running=await readRide();
    assert(running.air.weather==='rain' && running.journey.time>held.journey.time && running.seatId==='cab',
      'The XR control panel should restart in rain without leaving the cab');
    await capture('xr-driving');
    await press(4);
    await places();
    await press(0,.43,1.71);
    await capture('xr-coach');
    await press(0,.33,1.563); // first row, second seat
    const selected=await stateXR();
    assert(selected.seatId!==running.seatId && selected.journey.time>running.journey.time,
      'Direct seat selection preserves route progress');
    await press(4);
    await places();
    await press(0,.16,1.71);
    await press(0,.43,1.10); // final page wraps to start
    await press(0,-.31,1.563);
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().viewId==='destination.emerald-grotto', null,{timeout:12000});
    await press(4);
    await places();
    await press(0,-.16,1.71);
    await press(0,.43,1.10);
    await press(0,-.31,1.563);
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().roomId==='space.atrium-loft', null,{timeout:12000});
    await frames(12);
    await capture('xr-picked');
    console.log('PASS direct headset selection of all three categories, settings, playback and eclipse phases');
    console.log('PASS stereo cab, moving route, ride controls, speed changes and weather');

    await press(4);
    await places();
    await press(0,.16,1.71); // Views
    await press(0,-.43,1.10); // Back from first to last
    await press(0,.33,1.563);
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getState().viewId==='destination.sunvault',null,{timeout:30000});
    assert(await visibleRays() === 0, 'Rays should hide immediately after selection');
    const reef = [];
    for (const angle of [0,92,180,-92]) {
      await page.evaluate(h=>{window.__MOCK_XR__.headYaw=h;},angle);
      await frames(6);
      const count = await page.evaluate(()=>window.__LOCUS_WEB__.engine.getTelemetry().triangles);
      assert(count>200000 && count<2400000,'Unexpected stereo reef budget at '+angle+': '+count);
      reef.push(count);
      await capture('xr-dive-'+angle);
    }
    assert(new Set(reef).size>1,'Reef culling did not follow the eyes');
    console.log('PASS stereo motion field and four headset headings',reef);

    // Change only the exterior head pose. Keep the chosen seat, room,
    // time and stereo camera rig intact through a simulated ascent.
    const surfaceY = await page.evaluate(() => {
      const e = window.__LOCUS_WEB__.engine;
      const s = e.getState();
      const room = e.catalog.rooms.find(v=>v.id===s.roomId);
      const field = e.catalog.views.find(v=>v.id===s.viewId).flexibleMotion;
      const ground = room.bounds.min[1] + (room.viewGroundFloorOffsetMeters ?? room.seats[0].sourceFloorOffset);
      return ground + field.underwater.surfaceMeters - e.xrRig.position.y;
    });
    for (const [part,offset] of [['under',-.6],['line',0],['above',1.]]) {
      await page.evaluate(h=>Object.assign(window.__MOCK_XR__,{headYaw:20,headY:h}),surfaceY+offset);
      await frames(6);
      await capture('xr-surface-'+part);
      const tri = await page.evaluate(()=>window.__LOCUS_WEB__.engine.getTelemetry().triangles);
      assert(tri>100000 && (offset<.7 ? tri>360000 : tri<340000),'Stereo water transition: '+part+' '+tri);
    }
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{headY:1.55,headYaw:19}));
    await frames(6);
    // Test 3e: Exit VR -> guaranteed state, rig, camera, DPR & HUD recovery
    await page.evaluate(() => window.__LOCUS_WEB__.engine.exitVR());
    await page.waitForFunction(() => !window.__LOCUS_WEB__.engine.getTelemetry().xrActive, { timeout: 5000 });
    await page.waitForTimeout(200);

    const afterExit = await page.evaluate(() => {
      const eng = window.__LOCUS_WEB__.engine;
      const tel = eng.getTelemetry();
      const hudHidden = document.querySelector('.locus-hud')?.classList.contains('is-xr-hidden') ?? false;
      let visibleRays = 0;
      eng.xrRig.traverse((obj) => {
        if (obj.isLine && obj.visible) visibleRays++;
      });
      return {
        xrActive: tel.xrActive,
        hudHidden,
        visibleRays,
        rigPos: [eng.xrRig.position.x, eng.xrRig.position.y, eng.xrRig.position.z],
        rigYaw: eng.xrRig.rotation.y,
        camY: eng.camera.position.y,
        seatEyeY: tel.seatPose?.eyeY ?? null,
        drawCalls: tel.drawCalls,
        sessionEnded: window.__MOCK_XR__.sessionEnded,
      };
    });

    assert(afterExit.xrActive === false && afterExit.sessionEnded === true, `XR did not exit cleanly: ${JSON.stringify(afterExit)}`);
    assert(afterExit.hudHidden === false, `HUD remained hidden after XR exit`);
    assert(afterExit.visibleRays === 0, `Controller rays remained visible after XR exit: ${afterExit.visibleRays}`);
    assert(
      Math.abs(afterExit.rigPos[0]) < 1e-4 && Math.abs(afterExit.rigPos[1]) < 1e-4 && Math.abs(afterExit.rigPos[2]) < 1e-4,
      `xrRig did not reset to origin: ${JSON.stringify(afterExit.rigPos)}`,
    );
    assert(Math.abs(afterExit.rigYaw) < 1e-4, `xrRig rotation did not reset: ${afterExit.rigYaw}`);
    assert(Math.abs(afterExit.camY - afterExit.seatEyeY) < 1e-3, `Desktop eyeY not restored: ${afterExit.camY} vs ${afterExit.seatEyeY}`);
    assert(afterExit.drawCalls > 10, `Desktop rendering did not resume after XR exit`);
    const outYaw=await page.evaluate(()=>window.__LOCUS_WEB__.engine.getState().yawDeg);
    assert(Math.abs(outYaw+19)<.001, 'Preserve last XR direction on the desktop, got '+outYaw);
    // Non-zero physical tracking origin when returning to the headset.
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{headX:-.31,headZ:.14,headYaw:-32}));
    await page.click('[data-action="vr"]');
    await page.waitForFunction(()=>window.__LOCUS_WEB__.engine.getTelemetry().xrActive);
    await frames(5);
    const resumed=await binocular();
    assert(Math.abs(Math.sin(resumed.yaw+outYaw*Math.PI/180))<.0001 &&
      Math.cos(resumed.yaw+outYaw*Math.PI/180)>.9999 &&
      Math.hypot(resumed.x-resumed.seat[0],resumed.z-resumed.seat[1])<.0001,
      'Re-enter with desktop heading and headset-centred origin: '+JSON.stringify(resumed));
    await page.evaluate(()=>window.__MOCK_XR__.session.end());
    await page.waitForFunction(()=>!window.__LOCUS_WEB__.engine.getTelemetry().xrActive);
    console.log('PASS binocular alignment, offset stationary snap, exit direction and repeated entry');
    assert(consoleErrors.length === 0, `Mock XR lifecycle console errors: ${consoleErrors.join(' | ')}`);
    assert(httpErrors.length === 0, `Mock XR lifecycle HTTP errors: ${httpErrors.join(' | ')}`);

    console.log(
      'PASS 3/4 mock-xrsession-enter-frame-input-exit:',
      JSON.stringify({
        scale: inXR.scale,
        foveation: inXR.foveation,
        xrFrames: inXR.xrFrameCount,
        stereoDrawCalls: inXR.drawCalls,
        raysVisibleInXR,
        snapTurnDeg: +((yawDelta * 180) / Math.PI).toFixed(1),
        buttonsPreservePlace:true,
        recoveredEyeY: +afterExit.camY.toFixed(3),
      }),
    );
    // The first session has no optional dynamic viewport API. Re-enter
    // through the real button with an asymmetric compositor recommendation.
    await page.evaluate(()=>Object.assign(window.__MOCK_XR__,{scales:{},applied:{}}));
    await page.click('[data-action="vr"]');
    await page.waitForFunction(()=>{
      const {applied}=window.__MOCK_XR__;
      const t=window.__LOCUS_WEB__.engine.getTelemetry();
      return t.xrActive && applied.left===.84 && applied.right===.84 && t.xrRequestedScale===.84;
    },null,{timeout:12000});
    await page.evaluate(()=>window.__LOCUS_WEB__.engine.exitVR());
    await page.waitForFunction(()=>{
      const t=window.__LOCUS_WEB__.engine.getTelemetry();
      return !t.xrActive && t.xrRequestedScale===1;
    });
    assert(!consoleErrors.length && !httpErrors.length, 'XR viewport errors: '+[...consoleErrors,...httpErrors].join(' | '));
    console.log('PASS two-eye dynamic viewport, new session and full-scale desktop recovery');
    await page.close();
  }

  // ---------------------------------------------------------------------------
  // 4. Continuous 60-frame pacing benchmark across 5 representative Room x View pairs
  // ---------------------------------------------------------------------------
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const { consoleErrors, httpErrors } = attachErrorCollectors(page);

    // This last pass measures the flat viewer and should not wake SteamVR.
    await page.addInitScript(()=>Object.defineProperty(navigator,'xr',{value:undefined,configurable:true}));
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);

    const results = [];
    for (const pair of BENCHMARK_PAIRS) {
      await page.evaluate(
        async ({ roomId, viewId }) => {
          const eng = window.__LOCUS_WEB__.engine;
          if (eng.getState().roomId !== roomId) {
            await eng.selectRoom(roomId);
          }
          if (eng.getState().viewId !== viewId) {
            await eng.selectView(viewId);
          }
        },
        { roomId: pair.roomId, viewId: pair.viewId },
      );
      await waitEngineReady(page);
      // Warmup 15 frames so shader compilation & lazy texture uploads settle
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            let n = 0;
            const step = () => {
              if (++n >= 15) resolve();
              else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }),
      );

      const metrics = await page.evaluate(async () => {
        const samples = [];
        let last = performance.now();
        await new Promise((resolve) => {
          const step = (now) => {
            samples.push(now - last);
            last = now;
            if (samples.length >= 60) resolve();
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
        const sorted = [...samples].sort((a, b) => a - b);
        const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
        const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
        const eng = window.__LOCUS_WEB__.engine;
        const r = eng.renderer.info.render;
        const m = eng.renderer.info.memory;
        return {
          avgMs: +avg.toFixed(2),
          p95Ms: +p95.toFixed(2),
          estFps: +(1000 / Math.max(0.1, avg)).toFixed(1),
          drawCalls: r.calls,
          triangles: r.triangles,
          geometries: m.geometries,
          textures: m.textures,
        };
      });

      assert(metrics.drawCalls > 0 && metrics.triangles > 0, `Empty render on ${pair.label}: ${JSON.stringify(metrics)}`);
      results.push({ pair: pair.label, roomId: pair.roomId, viewId: pair.viewId, ...metrics });
    }

    assert(consoleErrors.length === 0, `Benchmark console errors: ${consoleErrors.join(' | ')}`);
    assert(httpErrors.length === 0, `Benchmark HTTP errors: ${httpErrors.join(' | ')}`);

    console.log('PASS 4/4 multi-scene-60frame-benchmark:');
    for (const row of results) {
      console.log(
        `  ${row.pair.padEnd(36)} | avg=${String(row.avgMs).padStart(5)}ms p95=${String(row.p95Ms).padStart(5)}ms (${String(row.estFps).padStart(5)} fps) | calls=${String(row.drawCalls).padStart(3)} tris=${String(row.triangles).padStart(7)} geo=${String(row.geometries).padStart(3)} tex=${String(row.textures).padStart(2)}`,
      );
    }
    console.log('BENCHMARK_JSON:', JSON.stringify(results));
    await page.close();
  }

  console.log('\nALL WEBXR MOCK & BENCHMARK CHECKS PASSED');
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}
