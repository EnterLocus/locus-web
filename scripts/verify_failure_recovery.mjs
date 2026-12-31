#!/usr/bin/env node
/**
 * Failure-recovery and concurrent-switching regression test suite for Locus Web.
 * Exercises real failure & race scenarios in hardware-accelerated Chrome against
 * `vite preview` (default port 4188):
 *   A. Room GLB 503 failure -> intact previous Room fallback -> successful retry
 *   B. View panorama 503 failure -> intact previous View & Room fallback -> successful retry
 *   C. Initial startup Room GLB 503 failure -> Retry overlay recovery ([data-action="retry-load"])
 *   D. Rapid concurrent switching races (selectRoom, selectView, and mixed pair bursts with
 *      40ms stagger and 600ms delayed first response -> only last-requested pair wins)
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const port = Number(process.argv[2] || 4188);
const previewOutDir = process.env.LOCUS_PREVIEW_OUT_DIR || process.argv[3] || '';
const baseUrl = `http://127.0.0.1:${port}/`;
const STORAGE_KEY = 'locus-web.session.v1';

const previewArgs = ['exec', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
if (previewOutDir) {
  previewArgs.push('--outDir', previewOutDir);
}

const server = spawn('pnpm', previewArgs, {
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderrBuf = '';
server.stderr.on('data', (d) => {
  stderrBuf += d.toString();
});

await new Promise((resolve, reject) => {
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

const checks = [];

function assertCheck(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) {
    throw new Error(`CHECK FAILED: ${name}${detail ? ` (${detail})` : ''}`);
  }
}

function createDeferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function normalizeAssetSuffix(relativePath) {
  return '/' + String(relativePath || '').replace(/^\/+/, '');
}

function primaryPanoUrl(view) {
  return (
    view.celestial?.backgroundPanoramaUrl ||
    view.water?.regions?.[0]?.contactCalibration?.sourcePanoramaUrl ||
    view.panorama?.url ||
    ''
  );
}

function assertConciseError(name, text) {
  const trimmed = String(text || '').trim();
  const ok =
    trimmed.length > 0 &&
    trimmed.length <= 180 &&
    !/https?:\/\//i.test(trimmed) &&
    !trimmed.includes('127.0.0.1') &&
    !trimmed.includes('localhost:') &&
    !/\bat\s+\S+\s*\(/i.test(trimmed);
  assertCheck(name, ok, `message=${JSON.stringify(trimmed)}`);
}

async function waitAnimationFrames(page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0;
        const step = () => {
          if (++i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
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
  await waitAnimationFrames(page, 4);
}

async function waitNotLoading(page, timeout = 35000) {
  await page.waitForFunction(
    () => {
      const api = window.__LOCUS_WEB__;
      return Boolean(api && !api.engine.getTelemetry().loading);
    },
    { timeout },
  );
  await waitAnimationFrames(page, 4);
}

async function installToastObserver(page) {
  await page.evaluate(() => {
    if (window.__LOCUS_TEST_TOAST_MO__) {
      window.__LOCUS_TEST_TOAST_MO__.disconnect();
    }
    window.__LOCUS_TEST_TOASTS__ = [];
    const el = document.querySelector('.locus-toast');
    if (!el) return;
    const record = () => {
      if (el.classList.contains('is-visible')) {
        const txt = (el.textContent || '').trim();
        if (txt && window.__LOCUS_TEST_TOASTS__[window.__LOCUS_TEST_TOASTS__.length - 1] !== txt) {
          window.__LOCUS_TEST_TOASTS__.push(txt);
        }
      }
    };
    const mo = new MutationObserver(record);
    mo.observe(el, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      characterData: true,
      subtree: true,
    });
    window.__LOCUS_TEST_TOAST_MO__ = mo;
  });
}

async function readSnapshot(page) {
  return page.evaluate((storageKey) => {
    const api = window.__LOCUS_WEB__;
    const state = api.engine.getState();
    const telemetry = api.engine.getTelemetry();
    const titlePill = (document.querySelector('.locus-title-pill')?.textContent || '').trim();
    const titleRoom = (document.querySelector('.locus-title-room')?.textContent || '').trim();
    const titleView = (document.querySelector('.locus-title-view')?.textContent || '').trim();
    const toastEl = document.querySelector('.locus-toast');
    const toastVisible = Boolean(toastEl?.classList.contains('is-visible'));
    const toastText = (toastEl?.textContent || '').trim();
    const observedToasts = Array.isArray(window.__LOCUS_TEST_TOASTS__) ? [...window.__LOCUS_TEST_TOASTS__] : [];
    let stored = null;
    try {
      const raw = window.localStorage.getItem(storageKey);
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    return {
      state,
      telemetry,
      titlePill,
      titleRoom,
      titleView,
      toastVisible,
      toastText,
      observedToasts,
      stored,
    };
  }, STORAGE_KEY);
}

async function readRetryOverlayState(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector('.locus-retry-overlay');
    const btn = document.querySelector('[data-action="retry-load"]');
    const msg = document.querySelector('.locus-retry-msg');
    const overlayStyle = overlay ? getComputedStyle(overlay) : null;
    const isVisibleClass = Boolean(overlay?.classList.contains('is-visible'));
    const opacity = overlayStyle ? Number.parseFloat(overlayStyle.opacity) : 0;
    const pointerEvents = overlayStyle ? overlayStyle.pointerEvents : 'none';
    return {
      hasOverlay: Boolean(overlay),
      hasButton: Boolean(btn),
      isVisibleClass,
      opacity,
      pointerEvents,
      visuallyShown: Boolean(overlay && btn && isVisibleClass && opacity > 0.5 && pointerEvents !== 'none'),
      visuallyHidden: !overlay || (!isVisibleClass && opacity < 0.05 && pointerEvents === 'none'),
      message: (msg?.textContent || '').trim(),
    };
  });
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
});

const allPageErrors = [];

async function openIsolatedPage() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => {
    allPageErrors.push(err.message || String(err));
  });
  return { context, page };
}

try {
  // Read live catalog dynamically so assertions never hardcode defaultRoomId / hashed filenames
  const catalogRes = await fetch(`${baseUrl}cdn/catalog.json`);
  assertCheck('catalog-fetch-ok', catalogRes.ok, `status=${catalogRes.status}`);
  const catalog = await catalogRes.json();
  const defaultRoom = catalog.rooms.find((r) => r.id === catalog.defaultRoomId) ?? catalog.rooms[0];
  const defaultView = catalog.views.find((v) => v.id === catalog.defaultViewId) ?? catalog.views[0];
  const atriumRoom = catalog.rooms.find((r) => r.id === 'space.atrium-loft');
  const auroraView = catalog.views.find((v) => v.id === 'destination.aurora-black-ice-shore');
  assertCheck(
    'catalog-has-target-entries',
    Boolean(defaultRoom && defaultView && atriumRoom && auroraView),
    JSON.stringify({
      defaultRoom: defaultRoom?.id,
      defaultView: defaultView?.id,
      atrium: atriumRoom?.id,
      aurora: auroraView?.id,
    }),
  );

  // ===========================================================================
  // Scenario A: Room GLB 503 failure -> intact fallback -> successful retry
  // ===========================================================================
  {
    const { context, page } = await openIsolatedPage();
    try {
      await page.goto(baseUrl+'?room='+defaultRoom.id+'&view='+defaultView.id, { waitUntil: 'domcontentloaded' });
      await waitEngineReady(page);
      const before = await readSnapshot(page);
      assertCheck(
        'A-initial-default-loaded',
        before.telemetry.triangles > 5000 &&
          before.state.roomId === defaultRoom.id &&
          before.telemetry.roomId === defaultRoom.id &&
          before.stored?.roomId === defaultRoom.id,
        JSON.stringify({
          roomId: before.state.roomId,
          triangles: before.telemetry.triangles,
          storedRoom: before.stored?.roomId,
        }),
      );

      await installToastObserver(page);

      let requestCount = 0;
      const firstBlocked = createDeferred();
      const secondAllowed = createDeferred();
      // An unavailable model includes its optional transfer representation.
      // Keep this scenario on the canonical path for both attempts.
      await page.route('**/*room-atrium-loft-scene-gzip-*.bin', route =>
        route.fulfill({status:503,body:'Unavailable model part'}));
      await page.route('**/*room-atrium-loft-scene*.glb', async (route) => {
        requestCount += 1;
        if (requestCount === 1) {
          await route.fulfill({
            status: 503,
            headers: { 'Cache-Control': 'no-store' },
            contentType: 'text/plain',
            body: 'Service Unavailable',
          });
          firstBlocked.resolve();
        } else {
          await route.continue();
          secondAllowed.resolve();
        }
      });

      await page.click('[data-panel=places]');
      await page.click('[data-places-tab=rooms]');
      const atriumCard = page.locator('[data-room-id="space.atrium-loft"]');
      await atriumCard.waitFor({ state: 'visible', timeout: 5000 });
      await atriumCard.click();

      await firstBlocked.promise;
      await waitNotLoading(page);
      const afterFail = await readSnapshot(page);

      const triRatioDiff = Math.abs(afterFail.telemetry.triangles - before.telemetry.triangles) / before.telemetry.triangles;
      assertCheck(
        'A-room-503-keeps-previous-geometry-intact',
        requestCount === 1 && afterFail.telemetry.triangles > 5000 && triRatioDiff <= 0.05,
        `requestCount=${requestCount}, beforeTris=${before.telemetry.triangles}, afterFailTris=${afterFail.telemetry.triangles}, diff=${(triRatioDiff * 100).toFixed(2)}%`,
      );
      assertCheck(
        'A-room-503-preserves-state-telemetry-title-storage',
        afterFail.state.roomId === before.state.roomId &&
          afterFail.state.viewId === before.state.viewId &&
          afterFail.state.seatId === before.state.seatId &&
          afterFail.telemetry.roomId === before.telemetry.roomId &&
          afterFail.telemetry.viewId === before.telemetry.viewId &&
          afterFail.titleRoom === before.titleRoom &&
          afterFail.titlePill.includes(before.titleRoom) &&
          !afterFail.titlePill.includes(atriumRoom.title) &&
          afterFail.stored?.roomId === before.state.roomId &&
          afterFail.stored?.viewId === before.state.viewId,
        JSON.stringify({
          beforeRoom: before.state.roomId,
          afterStateRoom: afterFail.state.roomId,
          afterTelRoom: afterFail.telemetry.roomId,
          afterTitle: afterFail.titlePill,
          afterStoredRoom: afterFail.stored?.roomId,
        }),
      );

      const shownToast = afterFail.toastVisible
        ? afterFail.toastText
        : afterFail.observedToasts[afterFail.observedToasts.length - 1] || '';
      assertConciseError('A-room-503-concise-toast-without-raw-url', shownToast);

      // Second click (unblocked): must fire a second request and switch cleanly
      await page.click('[data-panel=places]');
      await page.click('[data-places-tab=rooms]');
      const prevRoomSelected = await page
        .locator(`[data-room-id="${before.state.roomId}"]`)
        .getAttribute('aria-pressed');
      assertCheck('A-room-drawer-still-highlights-previous-room', prevRoomSelected === 'true', String(prevRoomSelected));
      await atriumCard.waitFor({ state: 'visible', timeout: 5000 });
      await atriumCard.click();

      await secondAllowed.promise;
      await waitEngineReady(page);
      const afterRetry = await readSnapshot(page);

      assertCheck(
        'A-room-retry-fires-second-request-and-commits',
        requestCount === 2 &&
          afterRetry.state.roomId === 'space.atrium-loft' &&
          afterRetry.telemetry.roomId === 'space.atrium-loft' &&
          afterRetry.titleRoom === atriumRoom.title &&
          afterRetry.titlePill.includes(atriumRoom.title) &&
          afterRetry.stored?.roomId === 'space.atrium-loft' &&
          afterRetry.telemetry.triangles > 5000 &&
          afterRetry.telemetry.triangles !== before.telemetry.triangles,
        JSON.stringify({
          requestCount,
          roomId: afterRetry.state.roomId,
          telRoom: afterRetry.telemetry.roomId,
          title: afterRetry.titlePill,
          storedRoom: afterRetry.stored?.roomId,
          beforeTris: before.telemetry.triangles,
          afterRetryTris: afterRetry.telemetry.triangles,
        }),
      );
    } finally {
      await context.close();
    }
  }

  // ===========================================================================
  // Scenario B: View panorama 503 failure -> intact fallback -> successful retry
  // ===========================================================================
  {
    const { context, page } = await openIsolatedPage();
    try {
      await page.goto(baseUrl+'?room='+defaultRoom.id+'&view='+defaultView.id, { waitUntil: 'domcontentloaded' });
      await waitEngineReady(page);
      const before = await readSnapshot(page);
      assertCheck('B-initial-default-loaded', before.telemetry.triangles > 5000, `tris=${before.telemetry.triangles}`);

      await installToastObserver(page);

      let requestCount = 0;
      const firstBlocked = createDeferred();
      const secondAllowed = createDeferred();
      await page.route('**/*view-aurora-black-ice-shore-pano-4k*.webp', async (route) => {
        requestCount += 1;
        if (requestCount === 1) {
          await route.fulfill({
            status: 503,
            headers: { 'Cache-Control': 'no-store' },
            contentType: 'text/plain',
            body: 'Service Unavailable',
          });
          firstBlocked.resolve();
        } else {
          await route.continue();
          secondAllowed.resolve();
        }
      });

      await page.click('[data-panel=places]');
      await page.click('[data-places-tab=views]');
      const auroraCard = page.locator('[data-view-id="destination.aurora-black-ice-shore"]');
      await auroraCard.waitFor({ state: 'visible', timeout: 5000 });
      await auroraCard.click();

      await firstBlocked.promise;
      await waitNotLoading(page);
      const afterFail = await readSnapshot(page);

      const triRatioDiff = Math.abs(afterFail.telemetry.triangles - before.telemetry.triangles) / before.telemetry.triangles;
      assertCheck(
        'B-view-503-preserves-previous-view-and-room-intact',
        requestCount === 1 &&
          afterFail.telemetry.triangles > 5000 &&
          triRatioDiff <= 0.05 &&
          afterFail.state.roomId === before.state.roomId &&
          afterFail.state.viewId === before.state.viewId &&
          afterFail.state.seatId === before.state.seatId &&
          afterFail.state.lightsOn === before.state.lightsOn &&
          afterFail.telemetry.roomId === before.telemetry.roomId &&
          afterFail.telemetry.viewId === before.telemetry.viewId &&
          afterFail.titleRoom === before.titleRoom &&
          afterFail.titleView === before.titleView &&
          afterFail.stored?.roomId === before.state.roomId &&
          afterFail.stored?.viewId === before.state.viewId,
        JSON.stringify({
          requestCount,
          beforeView: before.state.viewId,
          afterStateView: afterFail.state.viewId,
          afterTelView: afterFail.telemetry.viewId,
          beforeLights: before.state.lightsOn,
          afterLights: afterFail.state.lightsOn,
          afterTitle: afterFail.titlePill,
          afterStoredView: afterFail.stored?.viewId,
          beforeTris: before.telemetry.triangles,
          afterFailTris: afterFail.telemetry.triangles,
        }),
      );

      const shownToast = afterFail.toastVisible
        ? afterFail.toastText
        : afterFail.observedToasts[afterFail.observedToasts.length - 1] || '';
      assertConciseError('B-view-503-concise-toast-without-raw-url', shownToast);

      // Second click (unblocked): must retry and commit Aurora view cleanly
      await page.click('[data-panel=places]');
      await page.click('[data-places-tab=views]');
      const prevViewSelected = await page
        .locator(`[data-view-id="${before.state.viewId}"]`)
        .getAttribute('aria-pressed');
      assertCheck('B-view-drawer-still-highlights-previous-view', prevViewSelected === 'true', String(prevViewSelected));
      await auroraCard.waitFor({ state: 'visible', timeout: 5000 });
      await auroraCard.click();

      await secondAllowed.promise;
      await waitEngineReady(page);
      const afterRetry = await readSnapshot(page);

      assertCheck(
        'B-view-retry-fires-second-request-and-commits',
        requestCount === 2 &&
          afterRetry.state.viewId === 'destination.aurora-black-ice-shore' &&
          afterRetry.telemetry.viewId === 'destination.aurora-black-ice-shore' &&
          afterRetry.state.roomId === before.state.roomId &&
          afterRetry.titleView === auroraView.title &&
          afterRetry.titleRoom === before.titleRoom &&
          afterRetry.stored?.viewId === 'destination.aurora-black-ice-shore' &&
          afterRetry.telemetry.triangles > 6000 &&
          afterRetry.telemetry.drawCalls >= 10,
        JSON.stringify({
          requestCount,
          viewId: afterRetry.state.viewId,
          telView: afterRetry.telemetry.viewId,
          roomId: afterRetry.state.roomId,
          title: afterRetry.titlePill,
          storedView: afterRetry.stored?.viewId,
          tris: afterRetry.telemetry.triangles,
          drawCalls: afterRetry.telemetry.drawCalls,
        }),
      );
    } finally {
      await context.close();
    }
  }

  // ===========================================================================
  // Scenario C: Initial startup load failure -> Retry button recovery
  // ===========================================================================
  {
    const { context, page } = await openIsolatedPage();
    try {
      const defaultSceneSuffix = normalizeAssetSuffix(defaultRoom.sceneUrl);
      let requestCount = 0;
      const firstBlocked = createDeferred();
      const secondAllowed = createDeferred();

      await page.route(
        (url) => url.pathname.endsWith(defaultSceneSuffix),
        async (route) => {
          requestCount += 1;
          if (requestCount === 1) {
            await route.fulfill({
              status: 503,
              headers: { 'Cache-Control': 'no-store' },
              contentType: 'text/plain',
              body: 'Service Unavailable',
            });
            firstBlocked.resolve();
          } else {
            await route.continue();
            secondAllowed.resolve();
          }
        },
      );

      await page.goto(baseUrl+'?room='+defaultRoom.id+'&view='+defaultView.id, { waitUntil: 'domcontentloaded' });
      await firstBlocked.promise;
      await waitNotLoading(page);

      // Wait for Retry overlay transition so opacity & pointer-events settle
      await page.waitForFunction(
        () => {
          const overlay = document.querySelector('.locus-retry-overlay');
          const btn = document.querySelector('[data-action="retry-load"]');
          if (!overlay || !btn) return false;
          const st = getComputedStyle(overlay);
          return overlay.classList.contains('is-visible') && Number.parseFloat(st.opacity) > 0.5 && st.pointerEvents !== 'none';
        },
        { timeout: 10000 },
      );

      const retryShown = await readRetryOverlayState(page);
      const retryBtn = page.locator('[data-action="retry-load"]');
      assertCheck(
        'C-startup-503-shows-retry-overlay-and-button',
        requestCount === 1 && retryShown.visuallyShown && (await retryBtn.isVisible()),
        JSON.stringify({ requestCount, retryShown }),
      );
      assertConciseError('C-startup-503-concise-overlay-message', retryShown.message);
      assertCheck('C-retry-only-no-empty-hud-or-duplicate-toast',
        !await page.locator('.locus-hud').isVisible()
        && !await page.locator('.locus-toast.is-visible').count()
        && await retryBtn.evaluate(el => document.activeElement === el));

      // Click Retry button and verify clean recovery
      await retryBtn.click();
      await secondAllowed.promise;
      await waitEngineReady(page);

      await page.waitForFunction(
        () => {
          const overlay = document.querySelector('.locus-retry-overlay');
          if (!overlay) return true;
          const st = getComputedStyle(overlay);
          return !overlay.classList.contains('is-visible') && Number.parseFloat(st.opacity) < 0.05 && st.pointerEvents === 'none';
        },
        { timeout: 10000 },
      );

      const retryHidden = await readRetryOverlayState(page);
      const afterRetry = await readSnapshot(page);
      assertCheck(
        'C-startup-retry-recovers-space-and-hides-overlay',
        requestCount === 2 &&
          retryHidden.visuallyHidden &&
          afterRetry.telemetry.triangles > 5000 &&
          afterRetry.state.roomId === defaultRoom.id &&
          afterRetry.state.viewId === defaultView.id &&
          afterRetry.telemetry.roomId === defaultRoom.id &&
          afterRetry.telemetry.viewId === defaultView.id &&
          afterRetry.titleRoom === defaultRoom.title &&
          afterRetry.titleView === defaultView.title &&
          afterRetry.stored?.roomId === defaultRoom.id &&
          afterRetry.stored?.viewId === defaultView.id,
        JSON.stringify({
          requestCount,
          retryHidden,
          state: { roomId: afterRetry.state.roomId, viewId: afterRetry.state.viewId },
          telemetry: {
            roomId: afterRetry.telemetry.roomId,
            viewId: afterRetry.telemetry.viewId,
            triangles: afterRetry.telemetry.triangles,
            loading: afterRetry.telemetry.loading,
          },
          title: afterRetry.titlePill,
          stored: afterRetry.stored,
        }),
      );
    } finally {
      await context.close();
    }
  }

  // ===========================================================================
  // Scenario D: Rapid concurrent switching race (40ms stagger + 600ms late arrival)
  // ===========================================================================
  {
    const { context, page } = await openIsolatedPage();
    try {
      await page.goto(baseUrl+'?room='+defaultRoom.id+'&view='+defaultView.id, { waitUntil: 'domcontentloaded' });
      await waitEngineReady(page);
      await installToastObserver(page);

      // Pick 3 distinct non-default rooms (lightweight first; final winner guaranteed >10k visible tris)
      const nonDefaultRooms = catalog.rooms.filter((r) => r.id !== defaultRoom.id);
      const pickRoom = (id) => nonDefaultRooms.find((r) => r.id === id);
      const room1 = pickRoom('space.cloud-garden-cabin') ?? nonDefaultRooms[0];
      const room2 = pickRoom('space.free-capsule') ?? nonDefaultRooms.find((r) => r.id !== room1.id);
      const room3 =
        pickRoom('space.courtyard-gallery') ??
        pickRoom('space.atrium-loft') ??
        nonDefaultRooms.find((r) => r.id !== room1.id && r.id !== room2.id);

      // Pick 4 distinct non-default views without midground so fast pairs finish well under 600ms
      const nonDefaultViews = catalog.views.filter((v) => v.id !== defaultView.id);
      const pickView = (id) => nonDefaultViews.find((v) => v.id === id);
      const view1 = pickView('destination.emerald-grotto') ?? nonDefaultViews[0];
      const view2 = pickView('destination.graniteperch') ?? nonDefaultViews.find((v) => v.id !== view1.id);
      const view3 =
        pickView('destination.chalk-dune-dawn') ??
        nonDefaultViews.find((v) => v.id !== view1.id && v.id !== view2.id);
      const view4 =
        pickView('destination.sunlit-cloud-walkway') ??
        nonDefaultViews.find((v) => v.id !== view1.id && v.id !== view2.id && v.id !== view3.id) ??
        null;

      assertCheck(
        'D-picked-distinct-race-targets',
        Boolean(room1 && room2 && room3 && view1 && view2 && view3),
        JSON.stringify({
          rooms: [room1?.id, room2?.id, room3?.id],
          views: [view1?.id, view2?.id, view3?.id, view4?.id ?? null],
        }),
      );

      // --- Race D1: 3 rapid selectView calls (40ms stagger, 600ms delay on view1 pano) ---
      let view1DelayHits = 0;
      const view1DelayedPromises = [];
      const view1Suffix = normalizeAssetSuffix(primaryPanoUrl(view1));
      await page.route(
        (url) => url.pathname.endsWith(view1Suffix),
        async (route) => {
          view1DelayHits += 1;
          const done = createDeferred();
          view1DelayedPromises.push(done.promise);
          await new Promise((r) => setTimeout(r, 600));
          try {
            await route.continue();
          } finally {
            done.resolve();
          }
        },
      );

      await page.evaluate(
        async ({ v1, v2, v3 }) => {
          const eng = window.__LOCUS_WEB__.engine;
          void eng.selectView(v1);
          await new Promise((r) => setTimeout(r, 40));
          void eng.selectView(v2);
          await new Promise((r) => setTimeout(r, 40));
          void eng.selectView(v3);
        },
        { v1: view1.id, v2: view2.id, v3: view3.id },
      );

      await waitEngineReady(page);
      assertCheck('D1-delayed-first-view-request-intercepted', view1DelayHits >= 1, `hits=${view1DelayHits}`);
      await Promise.all(view1DelayedPromises);
      await page.waitForTimeout(350);
      await waitNotLoading(page);

      const afterD1 = await readSnapshot(page);
      assertCheck(
        'D1-rapid-view-race-last-pair-wins',
        afterD1.telemetry.loading === false &&
          afterD1.state.roomId === defaultRoom.id &&
          afterD1.state.viewId === view3.id &&
          afterD1.telemetry.roomId === defaultRoom.id &&
          afterD1.telemetry.viewId === view3.id &&
          afterD1.titleRoom === defaultRoom.title &&
          afterD1.titleView === view3.title &&
          afterD1.stored?.roomId === defaultRoom.id &&
          afterD1.stored?.viewId === view3.id &&
          afterD1.telemetry.triangles > 6000 &&
          afterD1.telemetry.drawCalls >= 10 &&
          afterD1.observedToasts.length === 0,
        JSON.stringify({
          view1DelayHits,
          expected: { roomId: defaultRoom.id, viewId: view3.id },
          actualState: { roomId: afterD1.state.roomId, viewId: afterD1.state.viewId },
          actualTel: {
            roomId: afterD1.telemetry.roomId,
            viewId: afterD1.telemetry.viewId,
            loading: afterD1.telemetry.loading,
            triangles: afterD1.telemetry.triangles,
            drawCalls: afterD1.telemetry.drawCalls,
          },
          title: afterD1.titlePill,
          stored: afterD1.stored,
          toasts: afterD1.observedToasts,
        }),
      );

      // --- Race D2: 3 rapid selectRoom calls on lightweight view3 (40ms stagger, 600ms delay on room1 GLB) ---
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      let room1DelayHits = 0;
      const room1DelayedPromises = [];
      const room1Suffix = normalizeAssetSuffix(room1.sceneUrl);
      await page.route(
        (url) => url.pathname.endsWith(room1Suffix),
        async (route) => {
          room1DelayHits += 1;
          const done = createDeferred();
          room1DelayedPromises.push(done.promise);
          await new Promise((r) => setTimeout(r, 600));
          try {
            await route.continue();
          } finally {
            done.resolve();
          }
        },
      );

      const d2Start = Date.now();
      await page.evaluate(
        async ({ r1, r2, r3 }) => {
          const eng = window.__LOCUS_WEB__.engine;
          void eng.selectRoom(r1);
          await new Promise((r) => setTimeout(r, 40));
          void eng.selectRoom(r2);
          await new Promise((r) => setTimeout(r, 40));
          void eng.selectRoom(r3);
        },
        { r1: room1.id, r2: room2.id, r3: room3.id },
      );

      // Wait until the winning pair settles AND any 600ms delayed first request has definitely resolved (or elapsed)
      await waitEngineReady(page);
      if (room1DelayedPromises.length > 0) {
        await Promise.all(room1DelayedPromises);
      } else {
        const remaining = Math.max(0, 750 - (Date.now() - d2Start));
        if (remaining > 0) await page.waitForTimeout(remaining);
      }
      await page.waitForTimeout(350);
      await waitNotLoading(page);

      const afterD2 = await readSnapshot(page);
      assertCheck(
        'D2-rapid-room-race-last-pair-wins',
        afterD2.telemetry.loading === false &&
          afterD2.state.roomId === room3.id &&
          afterD2.state.viewId === view3.id &&
          afterD2.telemetry.roomId === room3.id &&
          afterD2.telemetry.viewId === view3.id &&
          afterD2.titleRoom === room3.title &&
          afterD2.titleView === view3.title &&
          afterD2.stored?.roomId === room3.id &&
          afterD2.stored?.viewId === view3.id &&
          afterD2.telemetry.triangles > 5000 &&
          afterD2.observedToasts.length === 0,
        JSON.stringify({
          room1DelayHits,
          expected: { roomId: room3.id, viewId: view3.id },
          actualState: { roomId: afterD2.state.roomId, viewId: afterD2.state.viewId },
          actualTel: {
            roomId: afterD2.telemetry.roomId,
            viewId: afterD2.telemetry.viewId,
            loading: afterD2.telemetry.loading,
            triangles: afterD2.telemetry.triangles,
          },
          title: afterD2.titlePill,
          stored: afterD2.stored,
          toasts: afterD2.observedToasts,
        }),
      );

      // --- Race D3: Mixed selectView + selectRoom across 3 different pairs (40ms stagger, 600ms late first pair) ---
      if (view4) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        let mixDelayHits = 0;
        const mixDelayedPromises = [];
        const mixFirstPanoSuffix = normalizeAssetSuffix(primaryPanoUrl(view4));
        await page.route(
          (url) => url.pathname.endsWith(mixFirstPanoSuffix),
          async (route) => {
            mixDelayHits += 1;
            const done = createDeferred();
            mixDelayedPromises.push(done.promise);
            await new Promise((r) => setTimeout(r, 600));
            try {
              await route.continue();
            } finally {
              done.resolve();
            }
          },
        );

        // Pair 1: (room3, view4 [delayed 600ms]) -> Pair 2: (atriumRoom, view4) -> Pair 3: (defaultRoom, defaultView)
        await page.evaluate(
          async ({ vFirst, rMid, rLast, vLast }) => {
            const eng = window.__LOCUS_WEB__.engine;
            void eng.selectView(vFirst);
            await new Promise((r) => setTimeout(r, 40));
            void eng.selectRoom(rMid);
            await new Promise((r) => setTimeout(r, 40));
            void eng.selectRoom(rLast);
            void eng.selectView(vLast);
          },
          {
            vFirst: view4.id,
            rMid: atriumRoom.id,
            rLast: defaultRoom.id,
            vLast: defaultView.id,
          },
        );

        await waitEngineReady(page);
        assertCheck('D3-mixed-delayed-first-pair-intercepted', mixDelayHits >= 1, `hits=${mixDelayHits}`);
        await Promise.all(mixDelayedPromises);
        await page.waitForTimeout(350);
        await waitNotLoading(page);

        const afterD3 = await readSnapshot(page);
        assertCheck(
          'D3-mixed-rapid-pair-race-last-pair-wins',
          afterD3.telemetry.loading === false &&
            afterD3.state.roomId === defaultRoom.id &&
            afterD3.state.viewId === defaultView.id &&
            afterD3.telemetry.roomId === defaultRoom.id &&
            afterD3.telemetry.viewId === defaultView.id &&
            afterD3.titleRoom === defaultRoom.title &&
            afterD3.titleView === defaultView.title &&
            afterD3.stored?.roomId === defaultRoom.id &&
            afterD3.stored?.viewId === defaultView.id &&
            afterD3.telemetry.triangles > 5000 &&
            afterD3.observedToasts.length === 0,
          JSON.stringify({
            mixDelayHits,
            expected: { roomId: defaultRoom.id, viewId: defaultView.id },
            actualState: { roomId: afterD3.state.roomId, viewId: afterD3.state.viewId },
            actualTel: {
              roomId: afterD3.telemetry.roomId,
              viewId: afterD3.telemetry.viewId,
              loading: afterD3.telemetry.loading,
              triangles: afterD3.telemetry.triangles,
            },
            title: afterD3.titlePill,
            stored: afterD3.stored,
            toasts: afterD3.observedToasts,
          }),
        );
      }
    } finally {
      await context.close();
    }
  }

  // E. The packed transfer is optional. A bad part falls back only for the
  // affected model, and must not publish a half-loaded pair or leave stale HUD.
  const ride = catalog.journeys?.[0];
  const train = catalog.rooms.find(r => r.id === ride?.roomId);
  const track = catalog.views.find(v => v.id === ride?.viewId)?.midground;
  if (train?.gzipParts && track?.gzipParts) {
    for (const failure of ['short', 'missing', 'unsupported']) {
      const { page, context } = await openIsolatedPage();
      try {
        const files = [];
        page.on('request', req => files.push(req.url()));
        if (failure === 'unsupported') {
          await page.addInitScript(() => { delete window.DecompressionStream; });
        } else {
          await page.route('**/' + train.gzipParts[0].url, r =>
            r.fulfill({ status: failure === 'short' ? 200 : 503, body: 'truncated' }));
        }
        await page.goto(baseUrl + '?room=' + ride.roomId + '&view=' + ride.viewId, {waitUntil:'domcontentloaded'});
        await waitEngineReady(page);
        const riding = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().journey?.time);
        const requested = suffix => files.some(f => f.endsWith(suffix));
        assertCheck('transfer-'+failure+'-recovers', riding > 0 && requested(train.sceneUrl)
          && !await page.locator('.locus-loading.is-visible').count());
        assertCheck('transfer-'+failure+'-independent', failure === 'unsupported'
          ? requested(track.glbUrl) && !requested(train.gzipParts[0].url)
          : !requested(track.glbUrl) && requested(track.gzipParts[0].url));
      } finally {
        await context.close();
      }
    }
  }

  assertCheck('zero-uncaught-pageerrors', allPageErrors.length === 0, allPageErrors.join(' | '));

  console.log(`\nALL FAILURE-RECOVERY CHECKS PASSED: ${checks.length}`);
  for (const c of checks) {
    console.log(`  PASS ${c.name}`);
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
