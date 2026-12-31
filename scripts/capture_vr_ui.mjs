#!/usr/bin/env node
/**
 * Standalone Mock-WebXR visual capture harness for Locus Web's spatial VR UI.
 *
 * Captures 9 key VR UI states in headless hardware-accelerated Chrome, writing BOTH:
 *   - `<name>.png`       — high-resolution left-eye render read back from the real WebGL2 XR FBO
 *   - `<name>-panel.png` — exact 1:1 crop of the live SpatialMenu canvas texture for pixel-level audit
 * plus `manifest.json` summarizing detected hit boxes, hover verification, and any browser errors.
 *
 * Usage:
 *   node scripts/capture_vr_ui.mjs <baseUrl> <outDir>
 *
 * Example:
 *   node scripts/capture_vr_ui.mjs http://127.0.0.1:4173/ .scratch/vr-ui-captures
 */
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const rawBaseUrl = process.argv[2];
const rawOutDir = process.argv[3];

if (!rawBaseUrl || rawBaseUrl === '--help' || rawBaseUrl === '-h') {
  console.error('Usage: node scripts/capture_vr_ui.mjs <baseUrl> [outDir]');
  console.error('Example: node scripts/capture_vr_ui.mjs http://127.0.0.1:4173/ .scratch/vr-ui-captures');
  process.exit(rawBaseUrl ? 0 : 1);
}

const baseUrl = new URL(rawBaseUrl).toString();
const outDir = resolve(rawOutDir || '.scratch/vr-ui-captures');
mkdirSync(outDir, { recursive: true });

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

/**
 * Injects a spec-authentic WebXR mock (supporting both Apple Vision Pro transient-pointer
 * and paired Meta Quest Touch controllers) plus non-invasive canvas label telemetry so hit
 * boxes can be discovered dynamically without hardcoded pixel coordinates.
 */
async function installMockXR(page, { initialProfile = 'quest', forcedLanguage = null } = {}) {
  await page.addInitScript(({ initialProfile, forcedLanguage }) => {
    if (forcedLanguage) {
      try {
        localStorage.setItem('locus-web.language', forcedLanguage);
      } catch {
        // Ignore storage restrictions.
      }
    }

    // Non-invasive 2D canvas label tracking: records drawn strings and their transformed
    // canvas-space positions whenever clearRect starts a fresh SpatialMenu paint.
    if (typeof CanvasRenderingContext2D !== 'undefined') {
      const origClearRect = CanvasRenderingContext2D.prototype.clearRect;
      const origFillText = CanvasRenderingContext2D.prototype.fillText;

      CanvasRenderingContext2D.prototype.clearRect = function (x, y, w, h) {
        let sx = 1, sy = 1;
        try {
          const m = this.getTransform();
          sx = Math.abs(m.a) || 1;
          sy = Math.abs(m.d) || 1;
        } catch {
          // Ignore transform read failures.
        }
        if (x === 0 && y === 0 && w * sx >= this.canvas.width - 2 && h * sy >= this.canvas.height - 2) {
          this.canvas.__drawnLabels = [];
        }
        return origClearRect.call(this, x, y, w, h);
      };

      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        if (text != null && String(text).trim()) {
          const list = this.canvas.__drawnLabels || (this.canvas.__drawnLabels = []);
          let px = x;
          let py = y;
          let dpr = 1;
          try {
            const m = this.getTransform();
            px = m.a * x + m.c * y + m.e;
            py = m.b * x + m.d * y + m.f;
            dpr = Math.abs(m.a) || 1;
          } catch {
            // Fall back to raw coordinates.
          }
          list.push({ text: String(text).trim(), x: px, y: py, dpr });
        }
        return maxWidth === undefined
          ? origFillText.call(this, text, x, y)
          : origFillText.call(this, text, x, y, maxWidth);
      };
    }

    if (typeof WebGL2RenderingContext !== 'undefined') {
      WebGL2RenderingContext.prototype.makeXRCompatible = async function () {};
    }
    if (typeof WebGLRenderingContext !== 'undefined') {
      WebGLRenderingContext.prototype.makeXRCompatible = async function () {};
    }
    // Use the XRWebGLLayer path backed by a real WebGL2 FBO so we read the exact XR render.
    Object.defineProperty(window, 'XRWebGLBinding', { value: undefined, configurable: true });

    const makeButtons = () => Array.from({ length: 6 }, () => ({ pressed: false, touched: false, value: 0 }));

    function makeQuestPads() {
      return [
        {
          handedness: 'left',
          targetRayMode: 'tracked-pointer',
          profiles: ['oculus-touch-v3', 'oculus-touch', 'generic-trigger-squeeze-thumbstick'],
          targetRaySpace: { __id: 'left-ray' },
          gripSpace: { __id: 'left-grip' },
          gamepad: { connected: true, mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: makeButtons() },
        },
        {
          handedness: 'right',
          targetRayMode: 'tracked-pointer',
          profiles: ['oculus-touch-v3', 'oculus-touch', 'generic-trigger-squeeze-thumbstick'],
          targetRaySpace: { __id: 'right-ray' },
          gripSpace: { __id: 'right-grip' },
          gamepad: { connected: true, mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: makeButtons() },
        },
      ];
    }

    function makeAvpTransient() {
      return {
        handedness: 'none',
        targetRayMode: 'transient-pointer',
        profiles: ['generic-button-invisible', 'generic-button'],
        targetRaySpace: { __id: 'pinch' },
        gripSpace: { __id: 'pinch-grip' },
      };
    }

    const harness = {
      profile: initialProfile,
      xrFrameCount: 0,
      sessionEnded: false,
      session: null,
      inputSources: [],
      questPads: makeQuestPads(),
      transient: makeAvpTransient(),
      gripPosition: { x: 0.14, y: 1.18, z: -0.34 },
      transientEvent: null,
      headX: 0,
      headY: 1.55,
      headZ: 0,
      headYaw: 0,
      aimOrigin: { x: 0.22, y: 1.15, z: -0.35 },
      aimTarget: null,
      aimPitchDeg: -26,
      aimYawDeg: 0,
      leftOrigin: { x: -0.22, y: 1.15, z: -0.35 },
      leftPitchDeg: -28,
      framebufferWidth: 0,
      framebufferHeight: 0,
    };
    window.__MOCK_XR__ = harness;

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

    function makeEulerRayMatrix(ox, oy, oz, yawDeg, pitchDeg) {
      const h = (yawDeg * Math.PI) / 180;
      const p = (pitchDeg * Math.PI) / 180;
      const c = Math.cos(h), s = Math.sin(h);
      const a = Math.cos(p), b = Math.sin(p);
      return new Float32Array([
        c, 0, s, 0,
        -s * b, a, c * b, 0,
        -s * a, -b, c * a, 0,
        ox, oy, oz, 1,
      ]);
    }

    function makeLookAtRayMatrix(origin, target) {
      let zx = origin.x - target.x;
      let zy = origin.y - target.y;
      let zz = origin.z - target.z;
      const zLen = Math.hypot(zx, zy, zz) || 1;
      zx /= zLen; zy /= zLen; zz /= zLen;

      // up = (0, 1, 0), xAxis = normalize(up x zAxis)
      let xx = zz;
      let xy = 0;
      let xz = -zx;
      const xLen = Math.hypot(xx, xy, xz);
      if (xLen < 1e-5) {
        xx = 1; xy = 0; xz = 0;
      } else {
        xx /= xLen; xy /= xLen; xz /= xLen;
      }

      // yAxis = zAxis x xAxis
      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;

      return new Float32Array([
        xx, xy, xz, 0,
        yx, yy, yz, 0,
        zx, zy, zz, 0,
        origin.x, origin.y, origin.z, 1,
      ]);
    }

    function eyeMatrix(delta) {
      const angle = ((harness.headYaw ?? 0) * Math.PI) / 180;
      const c = Math.cos(angle), s = Math.sin(angle);
      const m = makeTranslateMatrix(
        (harness.headX ?? 0) + delta * c,
        harness.headY ?? 1.55,
        (harness.headZ ?? 0) - delta * s,
      );
      m[0] = c; m[2] = -s; m[8] = s; m[10] = c;
      return m;
    }

    function rightRayMatrix() {
      if (harness.aimTarget) {
        return makeLookAtRayMatrix(harness.aimOrigin, harness.aimTarget);
      }
      return makeEulerRayMatrix(
        harness.aimOrigin.x,
        harness.aimOrigin.y,
        harness.aimOrigin.z,
        harness.aimYawDeg,
        harness.aimPitchDeg,
      );
    }

    function leftRayMatrix() {
      return makeEulerRayMatrix(
        harness.leftOrigin.x,
        harness.leftOrigin.y,
        harness.leftOrigin.z,
        0,
        harness.leftPitchDeg,
      );
    }

    harness.aimAtCanvasPixel = (cx, cy) => {
      const api = window.__LOCUS_WEB__;
      const eng = api?.engine;
      const ui = eng?.spatialMenu;
      if (!ui?.panel || !ui?.canvas || !eng?.xrRig) return false;
      const geomParams = ui.panel.geometry?.parameters;
      const panelW = geomParams?.width ?? 1.38;
      const panelH = geomParams?.height ?? (panelW * ui.canvas.height) / Math.max(1, ui.canvas.width);
      // SpatialMenu hit boxes live in logical coordinates (e.g. 1080x740 backed at 2x = 2160x1480).
      let dpr = 1;
      try {
        const t = (ui.ctx || ui.canvas.getContext('2d'))?.getTransform?.();
        if (t && Math.abs(t.a) > 0.5) dpr = Math.abs(t.a);
      } catch {
        // Fallback below.
      }
      if (dpr === 1 && ui.canvas.width >= 2000) dpr = 2;
      const logicalW = ui.canvas.width / dpr;
      const logicalH = ui.canvas.height / dpr;
      const lx = (cx / logicalW - 0.5) * panelW;
      const ly = (0.5 - cy / logicalH) * panelH;
      const p = ui.panel.position.clone().set(lx, ly, 0);
      ui.panel.updateMatrixWorld(true);
      eng.xrRig.updateMatrixWorld(true);
      ui.panel.localToWorld(p);
      eng.xrRig.worldToLocal(p);
      harness.aimTarget = { x: p.x, y: p.y, z: p.z };
      return true;
    };

    harness.clearAim = () => {
      harness.aimTarget = null;
      harness.aimYawDeg = 0;
      harness.aimPitchDeg = -28;
    };

    class MockXRWebGLLayer {
      constructor(_session, gl, init = {}) {
        const scale = typeof init.framebufferScaleFactor === 'number' ? init.framebufferScaleFactor : 1.0;
        // 3200 x 1200 stereo FBO -> 1600 x 1200 (4:3) per eye at scale=1.0 (1440 x 1080 at 0.9)
        this.framebufferWidth = Math.round(3200 * scale);
        this.framebufferHeight = Math.round(1200 * scale);
        harness.framebufferWidth = this.framebufferWidth;
        harness.framebufferHeight = this.framebufferHeight;
        this.ignoreDepthValues = false;
        this._foveation = 0;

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

        harness.captureEye = (eye = 'left') => {
          const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          const halfW = Math.floor(this.framebufferWidth / 2);
          const h = this.framebufferHeight;
          const x0 = eye === 'right' ? halfW : 0;
          const pixels = new Uint8Array(halfW * h * 4);
          gl.readPixels(x0, 0, halfW, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
          gl.bindFramebuffer(gl.FRAMEBUFFER, prev);

          const c = document.createElement('canvas');
          c.width = halfW;
          c.height = h;
          const ctx = c.getContext('2d');
          const raster = ctx.createImageData(halfW, h);
          for (let row = 0; row < h; row++) {
            raster.data.set(
              pixels.subarray((h - row - 1) * halfW * 4, (h - row) * halfW * 4),
              row * halfW * 4,
            );
          }
          ctx.putImageData(raster, 0, 0);
          return {
            pngBase64: c.toDataURL('image/png').split(',')[1],
            width: halfW,
            height: h,
          };
        };
      }

      get fixedFoveation() {
        return this._foveation;
      }
      set fixedFoveation(v) {
        this._foveation = v;
      }
      getViewport(view) {
        const halfW = Math.floor(this.framebufferWidth / 2);
        return {
          x: view.eye === 'left' ? 0 : halfW,
          y: 0,
          width: halfW,
          height: this.framebufferHeight,
        };
      }
    }
    window.XRWebGLLayer = MockXRWebGLLayer;

    class MockXRSession extends EventTarget {
      constructor() {
        super();
        this.renderState = { depthNear: 0.06, depthFar: 2000, baseLayer: null };
        this.environmentBlendMode = 'opaque';
        this.enabledFeatures = ['local-floor'];
        this._ended = false;
        this._rafIds = new Set();
        this.inputSources = harness.profile === 'quest' ? harness.questPads : [];
        harness.inputSources = this.inputSources;

        harness.replace = (next) => {
          const added = next.filter((src) => !this.inputSources.includes(src));
          const removed = this.inputSources.filter((src) => !next.includes(src));
          this.inputSources = harness.inputSources = next;
          this.dispatchEvent(Object.assign(new Event('inputsourceschange'), { added, removed }));
        };

        harness.setProfile = (profile) => {
          harness.profile = profile;
          if (profile === 'quest') {
            for (const pad of harness.questPads) {
              pad.gamepad.axes = [0, 0, 0, 0];
              for (const btn of pad.gamepad.buttons) btn.pressed = false;
            }
            harness.replace(harness.questPads);
          } else {
            harness.replace([]);
          }
        };
      }

      updateRenderState(next) {
        this.renderState = { ...this.renderState, ...next };
      }

      async requestReferenceSpace(type) {
        return Object.assign(new EventTarget(), { __type: type });
      }

      requestAnimationFrame(cb) {
        if (this._ended) return 0;
        const id = window.requestAnimationFrame((now) => {
          this._rafIds.delete(id);
          if (this._ended) return;
          harness.xrFrameCount++;
          const halfW = Math.floor((harness.framebufferWidth || 2880) / 2);
          const height = harness.framebufferHeight || 1080;
          const aspect = halfW / Math.max(1, height);
          const proj = makePerspective(
            (80 * Math.PI) / 180,
            aspect,
            this.renderState.depthNear || 0.06,
            this.renderState.depthFar || 2000,
          );
          const frame = {
            session: this,
            getViewerPose: () => ({
              transform: { matrix: eyeMatrix(0) },
              views: [
                { eye: 'left', transform: { matrix: eyeMatrix(-0.032) }, projectionMatrix: proj },
                { eye: 'right', transform: { matrix: eyeMatrix(0.032) }, projectionMatrix: proj },
              ],
            }),
            getPose: (space) => {
              if (space?.__id === 'pinch-grip') {
                const g = harness.gripPosition;
                return {
                  transform: { position: g, matrix: makeTranslateMatrix(g.x, g.y, g.z) },
                  emulatedPosition: false,
                };
              }
              if (space?.__id === 'left-ray') {
                return { transform: { matrix: leftRayMatrix() }, emulatedPosition: false };
              }
              return { transform: { matrix: rightRayMatrix() }, emulatedPosition: false };
            },
          };

          if (harness.transientEvent) {
            const phase = harness.transientEvent;
            harness.transientEvent = null;
            const send = (type) =>
              this.dispatchEvent(Object.assign(new Event(type), { inputSource: harness.transient, frame }));
            if (phase === 'begin' || phase === 'tap' || phase === 'calibrate') send('selectstart');
            if (phase === 'tap' || phase === 'end') send('select');
            if (phase === 'tap' || phase === 'end' || phase === 'cancel' || phase === 'calibrate') {
              send('selectend');
              harness.replace([]);
            }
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
      requestSession: async () => {
        const session = new MockXRSession();
        harness.session = session;
        setTimeout(() => {
          if (!session._ended && session.inputSources.length > 0) {
            session.dispatchEvent(
              Object.assign(new Event('inputsourceschange'), {
                added: session.inputSources,
                removed: [],
              }),
            );
          }
        }, 40);
        return session;
      },
    };
    Object.defineProperty(navigator, 'xr', { value: fakeXR, configurable: true });
  }, { initialProfile, forcedLanguage });
}

async function waitEngineReady(page, timeout = 35000) {
  await page.waitForFunction(
    () => {
      const api = window.__LOCUS_WEB__;
      if (!api) return false;
      const tel = api.engine.getTelemetry();
      return !tel.loading && tel.drawCalls > 0;
    },
    { timeout },
  );
}

async function stepXRFrames(page, count = 4) {
  const before = await page.evaluate(() => window.__MOCK_XR__.xrFrameCount);
  await page.waitForFunction(
    (target) => window.__MOCK_XR__.xrFrameCount >= target,
    before + count,
    { timeout: 10000 },
  );
}

async function calibrateAvpTransient(page) {
  await page.evaluate(() => {
    const h = window.__MOCK_XR__;
    h.setProfile('avp');
    h.clearAim();
    // Present a transient-pointer with gripSpace and immediately cancel (selectstart + selectend,
    // no select) so WebXRSessionManager + InputLayout lock into AVP gazePinch / pinchTravel mode
    // without triggering a click or dismissing the arrival dock.
    h.replace([h.transient]);
    h.transientEvent = 'calibrate';
  });
  await stepXRFrames(page, 6);
}

async function switchToQuest(page) {
  await page.evaluate(() => {
    const h = window.__MOCK_XR__;
    h.clearAim();
    h.setProfile('quest');
  });
  await stepXRFrames(page, 6);
}

async function getMenuSnapshot(page) {
  return page.evaluate(() => {
    const eng = window.__LOCUS_WEB__?.engine;
    const ui = eng?.spatialMenu;
    const layout = eng?.xrManager?.layout;
    if (!ui) return null;

    const drawn = ui.canvas?.__drawnLabels || [];
    let dpr = 1;
    try {
      const t = (ui.ctx || ui.canvas?.getContext?.('2d'))?.getTransform?.();
      if (t && Math.abs(t.a) > 0.5) dpr = Math.abs(t.a);
    } catch {
      // Fallback below.
    }
    if (dpr === 1 && (ui.canvas?.width ?? 0) >= 2000) dpr = 2;

    const actions = Array.isArray(ui.actions)
      ? ui.actions.map((b, index) => {
          const labels = drawn
            .filter((d) => {
              const lx = d.x / (d.dpr || dpr);
              const ly = d.y / (d.dpr || dpr);
              return lx >= b.x - 6 && lx <= b.x + b.w + 6 && ly >= b.y - 6 && ly <= b.y + b.h + 6;
            })
            .map((d) => d.text);
          const meta = [];
          for (const key of ['id', 'key', 'label', 'title', 'name', 'tab', 'sheet', 'actionId', 'tooltip']) {
            if (typeof b[key] === 'string' && b[key].trim()) meta.push(b[key].trim());
          }
          const fnHint = typeof b.action === 'function' ? String(b.action).slice(0, 180) : '';
          return { index, x: b.x, y: b.y, w: b.w, h: b.h, labels, meta, fnHint };
        })
      : [];

    const hovered = Array.isArray(ui.hovered) ? [...ui.hovered] : [];

    return {
      mode: ui.mode ?? null,
      overlay: ui.overlay ?? null,
      page: ui.page ?? null,
      tab: ui.tab ?? ui.activeTab ?? null,
      section: ui.section ?? null,
      sheet: ui.sheet ?? null,
      visible: Boolean(ui.panel?.visible),
      pointable: Boolean(ui.pointable),
      open: Boolean(ui.open),
      canvasW: ui.canvas?.width ?? 0,
      canvasH: ui.canvas?.height ?? 0,
      sticks: layout?.sticks ?? null,
      menuInput: layout?.menu ?? null,
      gazePinch: Boolean(layout?.gazePinch),
      pinchTravel: Boolean(layout?.pinchTravel),
      hovered,
      actionCount: actions.length,
      actions,
      drawnLabels: drawn.map((d) => d.text),
    };
  });
}

function matchAction(actions, { labelPatterns = [], metaPatterns = [], fnPatterns = [] }) {
  for (const pat of labelPatterns) {
    const found = actions.find((a) => a.labels.some((txt) => pat.test(txt)));
    if (found) return found;
  }
  for (const pat of metaPatterns) {
    const found = actions.find((a) => a.meta.some((m) => pat.test(m)));
    if (found) return found;
  }
  for (const pat of fnPatterns) {
    const found = actions.find((a) => pat.test(a.fnHint));
    if (found) return found;
  }
  return null;
}

/**
 * Finds a live hit box on SpatialMenu, aims the real mock XR ray at its center to verify
 * pointer hover, and activates it with a real XR trigger press (Quest) or transient tap (AVP).
 */
async function clickMenuAction(page, matchers, { profile = 'quest', settleFrames = 5 } = {}) {
  const snap = await getMenuSnapshot(page);
  if (!snap) return { found: false, hoverVerified: false };
  const target = matchAction(snap.actions, matchers);
  if (!target) return { found: false, hoverVerified: false, availableLabels: snap.drawnLabels };

  const cx = target.x + target.w / 2;
  const cy = target.y + target.h / 2;

  await page.evaluate(([x, y]) => {
    window.__MOCK_XR__.aimAtCanvasPixel(x, y);
  }, [cx, cy]);
  await stepXRFrames(page, 4);

  let hoverVerified = false;
  if (profile === 'quest') {
    hoverVerified = await page.evaluate((idx) => {
      const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
      if (!ui) return false;
      if (Array.isArray(ui.hovered)) return ui.hovered.includes(idx) || ui.hovered.some((h) => h >= 0);
      return false;
    }, target.index);

    await page.evaluate(() => {
      window.__MOCK_XR__.inputSources[1].gamepad.buttons[0].pressed = true;
    });
    await stepXRFrames(page, 2);
    await page.evaluate(() => {
      window.__MOCK_XR__.inputSources[1].gamepad.buttons[0].pressed = false;
    });
    if (settleFrames > 0) await stepXRFrames(page, settleFrames);
  } else {
    await page.evaluate(() => {
      const h = window.__MOCK_XR__;
      h.replace([h.transient]);
      h.transientEvent = 'tap';
    });
    if (settleFrames > 0) await stepXRFrames(page, settleFrames);
  }

  await page.evaluate(() => window.__MOCK_XR__.clearAim());
  if (settleFrames > 0) await stepXRFrames(page, 2);

  return {
    found: true,
    hoverVerified,
    matchedLabels: target.labels,
    matchedMeta: target.meta,
    box: { x: target.x, y: target.y, w: target.w, h: target.h },
  };
}

async function pressQuestButton(page, handIndex, buttonIndex) {
  await page.evaluate(
    ([hand, btn]) => {
      const src = window.__MOCK_XR__.inputSources[hand];
      if (src?.gamepad?.buttons?.[btn]) src.gamepad.buttons[btn].pressed = true;
    },
    [handIndex, buttonIndex],
  );
  await stepXRFrames(page, 3);
  await page.evaluate(
    ([hand, btn]) => {
      const src = window.__MOCK_XR__.inputSources[hand];
      if (src?.gamepad?.buttons?.[btn]) src.gamepad.buttons[btn].pressed = false;
    },
    [handIndex, buttonIndex],
  );
  await stepXRFrames(page, 5);
}

/**
 * Waits until all lazy-loaded cover thumbnails currently queued in PlaceThumbnails have
 * finished decoding, then ticks XR frames so SpatialMenu redraws and uploads the texture.
 */
async function waitForThumbnails(page, timeoutMs = 4500) {
  try {
    await page.waitForFunction(
      () => {
        const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
        const thumbs = ui?.thumbnails;
        if (!thumbs) return true;
        for (const val of Object.values(thumbs)) {
          if (val instanceof Map) {
            if (val.size === 0) continue;
            for (const img of val.values()) {
              if (img instanceof HTMLImageElement && !img.complete) return false;
            }
          }
        }
        return true;
      },
      { timeout: timeoutMs },
    );
  } catch {
    // Proceed even if an individual optional thumbnail times out.
  }
  await stepXRFrames(page, 8);
}

/**
 * Waits until ~1.0s has elapsed into a 3-second dismiss countdown (~67% ring remaining),
 * honoring an exposed countdown property if available and falling back to wall-clock elapsed.
 */
async function waitForCountdownMidpoint(page, targetElapsedSec = 1.0, startMs = Date.now()) {
  const maxWaitMs = 1800;

  while (Date.now() - startMs < maxWaitMs) {
    const state = await page.evaluate(() => {
      const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
      if (!ui) return null;
      const timerKeys = [
        'dismissTimer',
        'dismissRemaining',
        'reopenTimer',
        'countdownTimer',
        'countdown',
        'pillTimer',
        'toastTimer',
        'hint',
      ];
      for (const k of timerKeys) {
        const v = ui[k];
        if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 4.0) {
          return { key: k, remaining: v, visible: Boolean(ui.panel?.visible), mode: ui.mode };
        }
      }
      return { key: null, remaining: null, visible: Boolean(ui.panel?.visible), mode: ui.mode };
    });

    if (state?.remaining !== null && state.remaining <= 3.0 - targetElapsedSec + 0.08) {
      return state;
    }
    if (state?.remaining === null && Date.now() - startMs >= targetElapsedSec * 1000 - 40) {
      return state;
    }
    await stepXRFrames(page, 2);
  }
  return null;
}

/**
 * Captures BOTH the full left-eye VR viewport (`<name>.png`) and a crisp 1:1 cropped PNG of
 * the SpatialMenu canvas texture (`<name>-panel.png`, zero resampling, 24px margin around
 * non-transparent pixels).
 */
async function captureShot(page, name, notes = {}) {
  await stepXRFrames(page, 3);

  const eye = await page.evaluate(() => window.__MOCK_XR__.captureEye('left'));
  const eyeBuf = Buffer.from(eye.pngBase64, 'base64');
  const eyePath = join(outDir, `${name}.png`);
  writeFileSync(eyePath, eyeBuf);

  const panel = await page.evaluate((pad) => {
    const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
    if (!ui) return null;

    const extractCrop = (srcCanvas) => {
      const w = srcCanvas.width;
      const h = srcCanvas.height;
      const ctx = srcCanvas.getContext('2d');
      if (!ctx || w === 0 || h === 0) return null;
      const { data } = ctx.getImageData(0, 0, w, h);
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        const rowOffset = y * w * 4;
        for (let x = 0; x < w; x++) {
          if (data[rowOffset + x * 4 + 3] > 2) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) {
        return {
          pngBase64: srcCanvas.toDataURL('image/png').split(',')[1],
          width: w,
          height: h,
          fullWidth: w,
          fullHeight: h,
          empty: true,
        };
      }
      const sx = Math.max(0, minX - pad);
      const sy = Math.max(0, minY - pad);
      const ex = Math.min(w, maxX + 1 + pad);
      const ey = Math.min(h, maxY + 1 + pad);
      const sw = ex - sx;
      const sh = ey - sy;
      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      out.getContext('2d').drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return {
        pngBase64: out.toDataURL('image/png').split(',')[1],
        width: sw,
        height: sh,
        fullWidth: w,
        fullHeight: h,
        crop: { x: sx, y: sy, w: sw, h: sh },
        empty: false,
      };
    };

    try {
      const candidates = [];
      if (ui.canvas instanceof HTMLCanvasElement) candidates.push(ui.canvas);
      for (const val of Object.values(ui)) {
        if (val instanceof HTMLCanvasElement && !candidates.includes(val)) candidates.push(val);
      }
      let best = null;
      for (const c of candidates) {
        const res = extractCrop(c);
        if (res && !res.empty) {
          best = res;
          break;
        }
        if (!best && res) best = res;
      }
      return best;
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }, 24);

  let panelPath = null;
  let panelHash = null;
  if (panel?.pngBase64) {
    const panelBuf = Buffer.from(panel.pngBase64, 'base64');
    panelPath = join(outDir, `${name}-panel.png`);
    writeFileSync(panelPath, panelBuf);
    panelHash = createHash('sha256').update(panelBuf).digest('hex').slice(0, 12);
  }

  const snap = await getMenuSnapshot(page);
  const summary = {
    name,
    viewportFile: `${name}.png`,
    viewportSize: `${eye.width}x${eye.height}`,
    panelFile: panelPath ? `${name}-panel.png` : null,
    panelSize: panel?.width ? `${panel.width}x${panel.height}` : null,
    panelFullSize: panel?.fullWidth ? `${panel.fullWidth}x${panel.fullHeight}` : null,
    panelEmpty: Boolean(panel?.empty),
    panelError: panel?.error ?? null,
    panelHash,
    mode: snap?.mode ?? null,
    overlay: snap?.overlay ?? null,
    page: snap?.page ?? null,
    tab: snap?.tab ?? null,
    visible: snap?.visible ?? false,
    sticks: snap?.sticks ?? null,
    gazePinch: snap?.gazePinch ?? false,
    labelsSample: (snap?.drawnLabels ?? []).slice(0, 10),
    ...notes,
  };

  console.log(
    `CAPTURED ${name.padEnd(28)} | eye=${summary.viewportSize} panel=${String(summary.panelSize || 'none').padEnd(11)}` +
      ` | mode=${String(summary.mode).padEnd(8)} sticks=${String(summary.sticks).padEnd(6)} empty=${summary.panelEmpty}`,
  );
  return summary;
}

async function openPlacesSheet(page, { profile = 'quest', zh = false } = {}) {
  const matchers = zh
    ? {
        labelPatterns: [/^地点$/, /^场景$/, /^places$/i],
        metaPatterns: [/^places$/i, /^scenes$/i],
        fnPatterns: [/['"]places['"]|placeTab\(0\)|openPlaces/i],
      }
    : {
        labelPatterns: [/^places$/i, /^scenes$/i],
        metaPatterns: [/^places$/i, /^scenes$/i],
        fnPatterns: [/['"]places['"]|placeTab\(0\)|openPlaces/i],
      };

  let res = await clickMenuAction(page, matchers, { profile });
  if (!res.found) {
    // Fallback: directly open Places via SpatialMenu API if layout didn't expose a Places button.
    await page.evaluate(() => {
      const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
      if (!ui) return;
      if (typeof ui.openSheet === 'function') ui.openSheet('places');
      else if (typeof ui.openTab === 'function') ui.openTab('places');
      else if (typeof ui.selectTab === 'function') ui.selectTab('places');
      else if (typeof ui.placeTab === 'function') {
        ui.mode = 'menu';
        ui.placeTab(0);
        ui.dirty = true;
      }
    });
    await stepXRFrames(page, 6);
    res = { ...res, fallbackUsed: true };
  }
  await waitForThumbnails(page);
  return res;
}

async function openSheetByName(page, { labelPatterns, metaPatterns, fnPatterns, apiNames, fallbackPage }) {
  let res = await clickMenuAction(page, { labelPatterns, metaPatterns, fnPatterns }, { profile: 'quest' });
  if (!res.found) {
    // In modal overlay layouts (e.g. Places overlay), back out once and retry.
    const backed = await clickMenuAction(
      page,
      { labelPatterns: [/back|返回|‹/i], metaPatterns: [/back/i], fnPatterns: [/overlay\s*=\s*null|back\(/i] },
      { profile: 'quest' },
    );
    if (backed.found) {
      res = await clickMenuAction(page, { labelPatterns, metaPatterns, fnPatterns }, { profile: 'quest' });
    }
  }
  if (!res.found) {
    await page.evaluate(
      ([names, pageNum]) => {
        const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
        if (!ui) return;
        for (const fnName of ['openSheet', 'openTab', 'selectTab', 'setTab']) {
          if (typeof ui[fnName] === 'function') {
            ui[fnName](names[0]);
            return;
          }
        }
        ui.mode = 'menu';
        ui.overlay = null;
        if (typeof pageNum === 'number') ui.page = pageNum;
        ui.dirty = true;
      },
      [apiNames, fallbackPage],
    );
    await stepXRFrames(page, 6);
    res = { ...res, fallbackUsed: true };
  }
  await stepXRFrames(page, 6);
  return res;
}

async function scrollPlacesSheet(page) {
  const readScrollState = async () =>
    page.evaluate(() => {
      const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
      const b64 = ui?.canvas?.toDataURL('image/png') || '';
      return {
        scrollOffset: typeof ui?.scrollOffset === 'number' ? ui.scrollOffset : null,
        maxScroll: typeof ui?.maxScroll === 'number' ? ui.maxScroll : null,
        sheet: typeof ui?.sheet === 'number' ? ui.sheet : null,
        b64,
      };
    });

  const digest = (b64) => (b64 ? createHash('sha256').update(b64).digest('hex').slice(0, 12) : null);
  const initial = await readScrollState();
  const initialHash = digest(initial.b64);

  const hasScrolled = (cur) => {
    if (cur.scrollOffset !== null && initial.scrollOffset !== null) {
      return cur.scrollOffset > initial.scrollOffset + 20;
    }
    return digest(cur.b64) !== initialHash;
  };

  // Strategy 1: real Quest right thumbstick Y scroll (downward)
  await page.evaluate(() => {
    const pad = window.__MOCK_XR__.inputSources[1]?.gamepad;
    if (pad) pad.axes[3] = 0.85;
  });
  await stepXRFrames(page, 24);
  await page.evaluate(() => {
    const pad = window.__MOCK_XR__.inputSources[1]?.gamepad;
    if (pad) pad.axes[3] = 0;
  });
  await stepXRFrames(page, 6);
  let cur = await readScrollState();
  if (hasScrolled(cur)) {
    await waitForThumbnails(page);
    return { method: 'right-thumbstick', scrollOffset: cur.scrollOffset, maxScroll: cur.maxScroll };
  }

  // Strategy 2: click live Scroll down / Next button via real XR ray + trigger
  const clicked = await clickMenuAction(
    page,
    {
      labelPatterns: [/scroll\s*down/i, /^next/i, /向下滚动/, /[▼↓›]/],
      metaPatterns: [/scroll.*down|next/i],
      fnPatterns: [/scroll\(|sheet\s*=/i],
    },
    { profile: 'quest' },
  );
  if (clicked.found) {
    // Click a second time if smooth scroll moves in small increments so the scrollbar visibly shifts
    await clickMenuAction(
      page,
      {
        labelPatterns: [/scroll\s*down/i, /向下滚动/, /[▼↓]/],
        metaPatterns: [/scroll.*down/i],
      },
      { profile: 'quest' },
    );
    await waitForThumbnails(page);
    cur = await readScrollState();
    if (hasScrolled(cur)) {
      return { method: 'xr-button', scrollOffset: cur.scrollOffset, maxScroll: cur.maxScroll, ...clicked };
    }
  }

  // Strategy 3: invoke SpatialMenu scroll method / property directly
  const directMethod = await page.evaluate(() => {
    const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
    if (!ui) return null;
    const step = typeof ui.maxScroll === 'number' && ui.maxScroll > 0 ? Math.min(260, Math.round(ui.maxScroll * 0.45)) : 260;
    if (typeof ui.scroll === 'function') {
      ui.scroll(step);
      return `ui.scroll(${step})`;
    }
    if (typeof ui.scrollBy === 'function') {
      ui.scrollBy(step);
      return `ui.scrollBy(${step})`;
    }
    if (typeof ui.scrollTo === 'function') {
      ui.scrollTo(step);
      return `ui.scrollTo(${step})`;
    }
    for (const prop of ['scrollOffset', 'scrollY', 'placesScroll', 'scrollTop']) {
      if (typeof ui[prop] === 'number') {
        ui[prop] += step;
        ui.dirty = true;
        return `ui.${prop}+=${step}`;
      }
    }
    if (typeof ui.sheet === 'number') {
      ui.sheet = ui.sheet + 1;
      ui.dirty = true;
      return 'ui.sheet++';
    }
    return null;
  });
  await waitForThumbnails(page);
  cur = await readScrollState();
  return { method: directMethod || 'none', scrollOffset: cur.scrollOffset, maxScroll: cur.maxScroll };
}

async function dismissForCountdown(page, { profile }) {
  // Ensure menu/dock is currently open before dismissing so the 3s countdown activates.
  const before = await getMenuSnapshot(page);
  if (!before?.visible || (!before.pointable && !before.open)) {
    if (profile === 'quest') {
      await pressQuestButton(page, 0, 4);
    } else {
      await page.evaluate(() => window.__LOCUS_WEB__?.engine?.spatialMenu?.toggle?.());
      await stepXRFrames(page, 5);
    }
  }

  // Prefer real user dismissal: Quest X/Menu shortcut (left button 4) or Close / × button.
  let method = 'close-button';
  const dismissStartMs = Date.now();
  if (profile === 'quest') {
    method = 'quest-x-button';
    await pressQuestButton(page, 0, 4);
    const afterX = await getMenuSnapshot(page);
    if (afterX?.pointable || afterX?.open) {
      const closed = await clickMenuAction(
        page,
        {
          labelPatterns: [/^close$/i, /^[×✕]$/, /^done$/i],
          metaPatterns: [/^close$|^dismiss$/i],
          fnPatterns: [/this\.hide\(|dismiss\(/i],
        },
        { profile, settleFrames: 2 },
      );
      if (closed.found) method = 'close-button';
    }
  } else {
    const closed = await clickMenuAction(
      page,
      {
        labelPatterns: [/^close$/i, /^[×✕]$/, /^done$/i],
        metaPatterns: [/^close$|^dismiss$/i],
        fnPatterns: [/this\.hide\(|dismiss\(/i],
      },
      { profile, settleFrames: 2 },
    );
    if (!closed.found) {
      method = 'ui.toggle()';
      await page.evaluate(() => {
        const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
        if (ui?.open || ui?.pointable) ui.toggle?.();
      });
      await stepXRFrames(page, 2);
    }
  }

  const countdownState = await waitForCountdownMidpoint(page, 1.0, dismissStartMs);
  return { method, countdownState };
}

const browser = await chromium.launch({
  channel: process.env.XR_BROWSER || 'chrome',
  headless: true,
  args: [
    '--mute-audio',
    ...(process.platform === 'darwin'
      ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist']
      : []),
  ],
});

const report = {
  baseUrl,
  outDir,
  capturedAt: new Date().toISOString(),
  shots: [],
  errors: { en: null, zh: null },
};

try {
  // =========================================================================
  // Session A: English (en-US) — Shots 01 through 08
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' });
    const errors = attachErrorCollectors(page);
    await installMockXR(page, { initialProfile: 'avp', forcedLanguage: 'en' });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);

    // Enter VR through real UI button
    await page.click('[data-action="vr"]');
    await page.waitForFunction(
      () => window.__LOCUS_WEB__?.engine?.getTelemetry()?.xrActive && window.__MOCK_XR__.xrFrameCount >= 5,
      { timeout: 12000 },
    );

    // 1. Arrival floating glass Dock on AVP (transient-pointer mode)
    await calibrateAvpTransient(page);
    report.shots.push(await captureShot(page, '01-avp-dock', { profile: 'avp' }));

    // 2. Arrival floating glass Dock + Quest controller navigation hint
    await switchToQuest(page);
    await page.evaluate(() => {
      const ui = window.__LOCUS_WEB__?.engine?.spatialMenu;
      if (ui && ui.mode !== 'bar' && ui.mode !== 'dock') {
        ui.begin?.();
      }
    });
    await stepXRFrames(page, 6);
    report.shots.push(await captureShot(page, '02-quest-dock-hint', { profile: 'quest' }));

    // 3. Open Places sheet showing 3-column Scenes cover card grid + Dock underneath
    const placesAction = await openPlacesSheet(page, { profile: 'quest', zh: false });
    const shot3 = await captureShot(page, '03-places-scenes', {
      profile: 'quest',
      interaction: placesAction,
    });
    report.shots.push(shot3);

    // 4. Places sheet after scrolling down (smooth scroll + scrollbar position)
    const scrollResult = await scrollPlacesSheet(page);
    const shot4 = await captureShot(page, '04-places-scrolled', {
      profile: 'quest',
      scroll: scrollResult,
    });
    shot4.scrollChangedPixels = shot4.panelHash !== shot3.panelHash;
    report.shots.push(shot4);

    // 5. Sky / Weather / Ride sheet
    const skyAction = await openSheetByName(page, {
      labelPatterns: [/^sky(\s*&\s*weather)?$/i, /^weather$/i, /^ride$/i],
      metaPatterns: [/^sky$/i, /^weather$/i, /^ride$/i],
      fnPatterns: [/['"]sky['"]|open\(1\)|page\s*=\s*1/i],
      apiNames: ['sky', 'weather', 'ride'],
      fallbackPage: 1,
    });
    report.shots.push(await captureShot(page, '05-sky-sheet', { profile: 'quest', interaction: skyAction }));

    // 6. Settings / Glide / Controls sheet
    const settingsAction = await openSheetByName(page, {
      labelPatterns: [/^settings$/i, /^controls$/i, /^glide$/i, /^adjust$/i],
      metaPatterns: [/^settings$/i, /^controls$/i, /^glide$/i],
      fnPatterns: [/['"]settings['"]|['"]controls['"]|open\(2\)|page\s*=\s*2/i],
      apiNames: ['settings', 'controls', 'glide'],
      fallbackPage: 2,
    });
    report.shots.push(await captureShot(page, '06-settings-sheet', { profile: 'quest', interaction: settingsAction }));

    // 7. 3-second AVP countdown pill right after closing the menu (t ≈ 1.0s)
    await calibrateAvpTransient(page);
    const avpDismiss = await dismissForCountdown(page, { profile: 'avp' });
    report.shots.push(await captureShot(page, '07-dismiss-avp-countdown', { profile: 'avp', dismiss: avpDismiss }));

    // 8. 3-second Quest controller countdown pill (t ≈ 1.0s)
    await switchToQuest(page);
    const questDismiss = await dismissForCountdown(page, { profile: 'quest' });
    report.shots.push(
      await captureShot(page, '08-dismiss-quest-countdown', { profile: 'quest', dismiss: questDismiss }),
    );

    report.errors.en = errors;
    await page.close();
  }

  // =========================================================================
  // Session B: Simplified Chinese (zh-CN) — Shot 09
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
    const errors = attachErrorCollectors(page);
    await installMockXR(page, { initialProfile: 'quest', forcedLanguage: 'zh-Hans' });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitEngineReady(page);

    await page.click('[data-action="vr"]');
    await page.waitForFunction(
      () => window.__LOCUS_WEB__?.engine?.getTelemetry()?.xrActive && window.__MOCK_XR__.xrFrameCount >= 5,
      { timeout: 12000 },
    );
    await stepXRFrames(page, 6);

    // 9. Chinese (zh-CN) Places + Dock check
    const zhPlacesAction = await openPlacesSheet(page, { profile: 'quest', zh: true });
    report.shots.push(
      await captureShot(page, '09-places-zh', {
        profile: 'quest',
        locale: 'zh-CN',
        interaction: zhPlacesAction,
      }),
    );

    report.errors.zh = errors;
    await page.close();
  }

  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`\nSaved ${report.shots.length} VR UI captures (+ 1:1 panel crops) to ${outDir}`);
  const errCount =
    (report.errors.en?.consoleErrors?.length ?? 0) +
    (report.errors.en?.httpErrors?.length ?? 0) +
    (report.errors.zh?.consoleErrors?.length ?? 0) +
    (report.errors.zh?.httpErrors?.length ?? 0);
  if (errCount > 0) {
    console.warn(`WARNING: ${errCount} console/HTTP error(s) recorded in manifest.json`);
  }
} finally {
  await browser.close();
}
