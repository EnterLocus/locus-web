#!/usr/bin/env node
/**
 * End-to-end browser verification & screenshot capture for Locus Web.
 * Exercises real DOM user interactions (clicks, typing, slider drags, keyboard shortcuts,
 * pointer drag-to-look, Share URL reproduction, localStorage persistence, Credits & Licenses,
 * Desktop 1440x900, Mobile Portrait 390x844, and Mobile Landscape 844x390) in hardware-accelerated Chrome.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || '/tmp/locus-web-shots/latest';
const port = Number(process.argv[3] || 4175);
const previewOutDir = process.env.LOCUS_PREVIEW_OUT_DIR || process.argv[4] || '';
fs.mkdirSync(outDir, { recursive: true });

const previewArgs = ['exec', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
if (previewOutDir) {
  previewArgs.push('--outDir', previewOutDir);
}

const server = spawn('pnpm', previewArgs, {
  stdio: ['ignore', 'pipe', 'pipe'],
});

await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('vite preview startup timeout')), 15000);
  server.stdout.on('data', (d) => {
    if (d.toString().includes(String(port))) {
      clearTimeout(timer);
      resolve();
    }
  });
  server.stderr.on('data', (d) => process.stderr.write(d));
});

const baseUrl = `http://127.0.0.1:${port}/`;
const consoleErrors = [];
const httpErrors = [];
const checks = [];

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
});

function assertCheck(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) {
    throw new Error(`CHECK FAILED: ${name} (${detail})`);
  }
}

async function dragSlider(page, selector, fromFrac, toFrac) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`Slider not visible: ${selector}`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * fromFrac, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * toFrac, y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
}

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('response', (resp) => {
    if (resp.status() >= 400) httpErrors.push(`${resp.status()} ${resp.url()}`);
  });

  const waitReady = async () => {
    await page.waitForFunction(
      () => {
        const api = window.__LOCUS_WEB__;
        return api && !api.engine.getTelemetry().loading && api.engine.getTelemetry().drawCalls > 0;
      },
      { timeout: 35000 },
    );
    await page.waitForTimeout(650);
  };

  // 1. A direct visit boards Ocean Line.
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitReady();
  const t1 = await page.evaluate(() => window.__LOCUS_WEB__.engine.getTelemetry());
  assertCheck('desktop-default-launch-renders', t1.drawCalls > 15 && t1.triangles > 5000, JSON.stringify(t1));

  const defaultMeta = await page.evaluate(() => {
    const r = window.__LOCUS_WEB__.engine.getCurrentRoom();
    const v = window.__LOCUS_WEB__.engine.getCurrentView();
    return { roomTitle: r?.title ?? '', viewTitle: v?.title ?? '', fireCtrlId: r?.interactiveStates?.[0]?.id ?? null };
  });
  const titleText = await page.locator('.locus-title-pill').innerText();
  assertCheck(
    'desktop-topbar-shows-pair',
    titleText.includes(defaultMeta.roomTitle) && titleText.includes(defaultMeta.viewTitle),
    titleText,
  );
  await page.screenshot({ path: path.join(outDir, '01-desktop-hero-day.png') });

  // Hero frame pacing
  const perfHero = await page.evaluate(async () => {
    const samples = [];
    let last = performance.now();
    await new Promise((res) => {
      const step = (now) => {
        samples.push(now - last);
        last = now;
        if (samples.length >= 60) res();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const sorted = [...samples].sort((a, b) => a - b);
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    return { avgMs: +avg.toFixed(2), p95Ms: +p95.toFixed(2), estFps: +(1000 / avg).toFixed(1) };
  });
  console.log(`PERF Hero (${defaultMeta.roomTitle} x ${defaultMeta.viewTitle}):`, JSON.stringify({ ...perfHero, ...t1 }));

  const train = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('launch-on-moving-train', train.seatId==='cab' && train.journey?.time>25 && !train.journey.paused &&
    train.roomId==='space.ocean-line-car' && train.viewId==='destination.ocean-line');
  await page.goto(baseUrl+'?room=space.horizon-atelier&view=destination.tropical-shallow-bay&hour=12', { waitUntil:'domcontentloaded' });
  await waitReady();
  // 2. Desktop real click flow: Light drawer (Lights toggle, EV slider drag, Luminaires, Sun slider drag, Presets, Hearth Fire)
  await page.click('[data-panel="atmosphere"]');
  await page.waitForTimeout(250);
  const lightExpanded = await page.getAttribute('[data-panel="atmosphere"]', 'aria-expanded');
  assertCheck('dock-light-aria-expanded', lightExpanded === 'true', String(lightExpanded));

  const panelClearsCenter = await page.locator('.locus-panel[data-kind="atmosphere"]').evaluate(
    (panel) => panel.getBoundingClientRect().left > window.innerWidth * 0.6,
  );
  assertCheck('desktop-light-panel-keeps-scene-center-visible', panelClearsCenter, 'lighting panel obscures the focal point');

  // Toggle Room Lights ON via real click
  await page.click('[data-light-mode=on]');
  await page.waitForTimeout(150);
  const lightsChecked = await page.getAttribute('[data-light-mode=on]', 'aria-pressed');
  assertCheck('light-switch-toggles-on', lightsChecked === 'true', String(lightsChecked));

  // Continuous drag on Room EV slider
  await dragSlider(page, '[data-ev-slider]', 0.55, 0.78);
  const afterEvDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().roomEV);
  assertCheck('ev-slider-continuous-drag', afterEvDrag > 0.4, `roomEV=${afterEvDrag}`);

  // Toggle first luminaire pill off then back on
  const firstLum = page.locator('[data-lum-id]').first();
  await firstLum.click();
  await page.waitForTimeout(100);
  assertCheck('luminaire-toggle-off', (await firstLum.getAttribute('aria-pressed')) === 'false');
  await firstLum.click();
  await page.waitForTimeout(100);
  assertCheck('luminaire-toggle-on', (await firstLum.getAttribute('aria-pressed')) === 'true');

  // Continuous drag on Time of Day slider (verifies DOM node is NOT torn down mid-drag)
  await page.click('[data-light-mode=auto]');
  assertCheck('single-time-control', await page.locator('[data-range=hour], [data-sun-slider]').count()===0);
  await page.click('[data-panel=sky]');
  await page.waitForTimeout(240);
  await dragSlider(page, '[data-range=hour]', 0.35, 0.75);
  const afterSunDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().sunHour);
  assertCheck('sun-slider-continuous-drag', afterSunDrag > 15 && afterSunDrag < 20, `sunHour=${afterSunDrag}`);

  // Click Dawn -> Night -> Sunset presets
  await page.click('[data-hour-preset=dawn]');
  await page.waitForTimeout(120);
  const dawnHour = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().sunHour);
  assertCheck('preset-dawn-works', dawnHour>4 && dawnHour<9, `hour=${dawnHour}`);

  await page.click('[data-hour-preset=night]');
  await page.waitForTimeout(120);
  const nightState = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck(
    'preset-night-works',
    nightState.sunHour===0 && nightState.lightMode==="auto" && nightState.lightsOn === true,
    JSON.stringify(nightState),
  );

  await page.click('[data-hour-preset=dusk]');
  await page.waitForTimeout(120);
  const sunsetPressed = await page.getAttribute('[data-hour-preset=dusk]', 'aria-pressed');
  assertCheck('preset-sunset-works', sunsetPressed === 'true', String(sunsetPressed));

  // Toggle Hearth Fire interactive state (Off -> Full Fire)
  await page.click('[data-panel=atmosphere]');
  const fireCtrlId = await page.locator('[data-ctrl-id]').first().getAttribute('data-ctrl-id');
  await page.click(`[data-ctrl-id="${fireCtrlId}"][data-state-id="off"]`);
  await page.waitForTimeout(120);
  const hearthOff = await page.evaluate((id) => window.__LOCUS_WEB__.engine.getState().interactiveStates[id], fireCtrlId);
  assertCheck('hearth-fire-off', hearthOff === 'off', String(hearthOff));

  await page.click(`[data-ctrl-id="${fireCtrlId}"][data-state-id="full"]`);
  await page.waitForTimeout(200);
  const hearthFull = await page.evaluate((id) => window.__LOCUS_WEB__.engine.getState().interactiveStates[id], fireCtrlId);
  assertCheck('hearth-fire-full', hearthFull === 'full', String(hearthFull));
  await page.screenshot({ path: path.join(outDir, '02-desktop-light-drawer-dusk.png') });

  // 3. Direct dock switch while Light drawer is open -> Seat drawer (with grouped seats!)
  await page.click('[data-panel="seats"]');
  await page.waitForTimeout(250);
  assertCheck(
    'direct-dock-switch-to-seats',
    (await page.getAttribute('[data-panel="seats"]', 'aria-expanded')) === 'true' &&
      (await page.getAttribute('[data-panel="atmosphere"]', 'aria-expanded')) === 'false',
  );
  const seatGroupCount = await page.locator('.locus-seat-group .locus-section-label').count();
  assertCheck('grouped-seats-rendered', seatGroupCount >= 2, `groups=${seatGroupCount}`);

  // Switch seat via real click
  const sofaSeatBtn = page.locator('[data-seat-id="sofa-center"]');
  const targetSeatBtn = (await sofaSeatBtn.count()) > 0 ? sofaSeatBtn : page.locator('[data-seat-id]').nth(1);
  const targetSeatId = await targetSeatBtn.getAttribute('data-seat-id');
  await targetSeatBtn.click();
  await page.waitForTimeout(300);
  const seatAfterClick = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().seatId);
  assertCheck(
    'seat-switch-real-click',
    seatAfterClick === targetSeatId && (await targetSeatBtn.getAttribute('aria-pressed')) === 'true',
    `expected=${targetSeatId}, got=${seatAfterClick}`,
  );
  await page.screenshot({ path: path.join(outDir, '03-desktop-seats-grouped.png') });

  // 4. Direct dock switch -> Room picker + live search filter + empty state + switch room
  await page.click('[data-panel=places]');
  await page.click('[data-places-tab=rooms]');
  await page.waitForTimeout(250);
  const roomSearch = page.locator('[data-panel-search]');
  await roomSearch.click();
  await roomSearch.fill('no-such-room-xyz');
  await page.waitForTimeout(100);
  assertCheck(
    'room-search-empty-state',
    (await page.locator('.locus-empty-state').innerText()).includes('No matches'),
  );

  // Type character-by-character to verify focus never drops while filtering
  await roomSearch.fill('');
  await roomSearch.pressSequentially('Atrium', { delay: 25 });
  await page.waitForTimeout(150);
  const filteredRoomCount = await page.locator('[data-room-id]').count();
  const searchStillFocused = await page.evaluate(
    () => document.activeElement?.hasAttribute('data-panel-search') === true,
  );
  assertCheck(
    'room-search-filters-preserving-focus',
    filteredRoomCount === 1 && searchStillFocused,
    `count=${filteredRoomCount}, focused=${searchStillFocused}`,
  );
  await page.screenshot({ path: path.join(outDir, '04-desktop-room-search-filter.png') });

  // Click Atrium Loft card
  await page.click('[data-room-id="space.atrium-loft"]');
  await waitReady();
  const afterRoomSwitch = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('room-switch-real-click', afterRoomSwitch.roomId === 'space.atrium-loft', JSON.stringify(afterRoomSwitch));

  // 5. View picker + search filter + switch to Sunlit Cloud Walkway (with ambient wind/birds sound)
  await page.click('[data-panel=places]');
  await page.click('[data-places-tab=views]');
  await page.waitForTimeout(250);
  await page.locator('[data-panel-search]').pressSequentially('Walkway', { delay: 20 });
  await page.waitForTimeout(150);
  await page.click('[data-view-id="destination.sunlit-cloud-walkway"]');
  await waitReady();
  const afterViewSwitch = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck(
    'view-switch-real-click',
    afterViewSwitch.viewId === 'destination.sunlit-cloud-walkway',
    JSON.stringify(afterViewSwitch),
  );
  await page.screenshot({ path: path.join(outDir, '05-desktop-atrium-walkway.png') });

  // Sound mute / unmute button click
  const soundVisible = await page.locator('[data-action="sound"]').isVisible();
  assertCheck('sound-button-visible-on-audio-view', soundVisible);
  await page.click('[data-action="sound"]');
  await page.waitForTimeout(150);
  const soundAfterMute = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().soundEnabled);
  assertCheck(
    'sound-mute-click',
    soundAfterMute === false && (await page.getAttribute('[data-action="sound"]', 'aria-pressed')) === 'false',
    `soundEnabled=${soundAfterMute}`,
  );
  await page.click('[data-action="sound"]');
  await page.waitForTimeout(150);
  const soundAfterUnmute = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().soundEnabled);
  assertCheck('sound-unmute-click', soundAfterUnmute === true, `soundEnabled=${soundAfterUnmute}`);

  // Switch to Earth from Space to test rich external attribution/source links in Info modal
  await page.click('[data-panel=places]');
  await page.click('[data-places-tab=views]');
  await page.waitForTimeout(200);
  await page.locator('[data-panel-search]').fill('Earth from Space');
  await page.waitForTimeout(120);
  await page.click('[data-view-id="destination.earth-from-space"]');
  await waitReady();

  // 6. Info / Credits & Licenses modal verification
  await page.click('[data-action="info"]');
  await page.waitForTimeout(300);
  const creditsCheck = await page.evaluate(() => {
    const panel = document.querySelector('.locus-panel');
    const text = panel.innerText;
    const links = [...panel.querySelectorAll('a')].map((a) => ({
      text: a.innerText.trim(),
      href: a.getAttribute('href'),
      target: a.getAttribute('target'),
      rel: a.getAttribute('rel'),
    }));
    return { text, links };
  });
  assertCheck(
    'credits-modal-versions-and-licenses',
    creditsCheck.text.includes('v1.2.3') &&
      creditsCheck.text.includes('v1.1.7') &&
      creditsCheck.text.includes('CC BY 4.0') &&
      creditsCheck.text.includes('Locus Example License v1.1') &&
      creditsCheck.text.includes('Apache-2.0'),
    creditsCheck.text.slice(0, 260),
  );
  const notices = creditsCheck.links.find(l => l.text === 'Software notices');
  const external = creditsCheck.links.filter(l => l !== notices);
  const allLinksSafe =
    external.length >= 5 &&
    creditsCheck.links.every(l => l.target === '_blank' && l.rel === 'noopener noreferrer') &&
    external.every(l => l.href?.startsWith('https://'));
  assertCheck('credits-modal-clickable-external-links', allLinksSafe, JSON.stringify(creditsCheck.links));
  assertCheck('software-notices-url', notices && new URL(notices.href).origin === new URL(baseUrl).origin);
  const licenses = await (await page.request.get(notices.href)).text();
  assertCheck('software-notices-shipped', licenses.includes('three.js authors') &&
    licenses.includes('Arseny Kapoulkine') && licenses.includes('Permission is hereby granted'));
  await page.screenshot({ path: path.join(outDir, '06-desktop-credits-licenses.png') });

  // Press Escape to close Info modal
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assertCheck(
    'escape-closes-modal',
    (await page.getAttribute('[data-action="info"]', 'aria-expanded')) === 'false',
  );

  // 7. Desktop Keyboard shortcuts (L, M, H, 1, 2, Escape) & drag-to-look
  const beforeShortcuts = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  await page.keyboard.press('l');
  await page.waitForTimeout(120);
  const afterL = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('shortcut-L-toggles-lights', afterL.lightsOn === !beforeShortcuts.lightsOn);

  await page.keyboard.press('m');
  await page.waitForTimeout(120);
  const afterM = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('shortcut-M-toggles-sound', afterM.soundEnabled === !beforeShortcuts.soundEnabled);
  await page.keyboard.press('m');
  await page.waitForTimeout(100);

  await page.keyboard.press('h');
  await page.waitForTimeout(100);
  const idle1 = await page.evaluate(() => document.querySelector('.locus-hud').classList.contains('is-idle'));
  await page.keyboard.press('h');
  await page.waitForTimeout(100);
  const idle2 = await page.evaluate(() => document.querySelector('.locus-hud').classList.contains('is-idle'));
  assertCheck('shortcut-H-toggles-hud-idle', idle1 === true && idle2 === false, `idle1=${idle1}, idle2=${idle2}`);

  await page.keyboard.press('2');
  await page.waitForTimeout(150);
  const seat2 = await page.evaluate(() => ({
    seatId: window.__LOCUS_WEB__.engine.getState().seatId,
    expected: window.__LOCUS_WEB__.engine.getCurrentRoom().seats[1]?.id,
  }));
  assertCheck('shortcut-2-selects-seat-2', seat2.seatId === seat2.expected, JSON.stringify(seat2));

  await page.keyboard.press('1');
  await page.waitForTimeout(150);
  const seat1 = await page.evaluate(() => ({
    seatId: window.__LOCUS_WEB__.engine.getState().seatId,
    expected: window.__LOCUS_WEB__.engine.getCurrentRoom().seats[0]?.id,
  }));
  assertCheck('shortcut-1-selects-seat-1', seat1.seatId === seat1.expected, JSON.stringify(seat1));

  // Desktop drag-to-look on canvas
  await page.mouse.move(720, 450);
  await page.mouse.down();
  await page.mouse.move(580, 410, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const desktopDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('desktop-drag-rotates-camera', Math.abs(desktopDrag.yawDeg) > 4, JSON.stringify(desktopDrag));

  // 8. Share button click -> URL updates cleanly even when clipboard rejects -> reload reproduces exact state
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
      },
    });
  });
  await page.click('[data-action="share"]');
  await page.waitForTimeout(200);
  const sharedUrl = page.url();
  const shareToast = await page.locator('.locus-toast').innerText();
  assertCheck(
    'share-button-updates-url-and-shows-fallback-toast',
    sharedUrl.includes('room=space.atrium-loft') &&
      sharedUrl.includes('view=destination.earth-from-space') &&
      sharedUrl.includes('yaw=') &&
      shareToast.toLowerCase().includes('url updated'),
    `url=${sharedUrl}, toast=${shareToast}`,
  );

  // Navigate to captured Share URL in clean reload and verify exact reproduction
  const beforeReload = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  await page.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
  await waitReady();
  const afterShareReload = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck(
    'share-url-reproduces-state-on-reload',
    afterShareReload.roomId === beforeReload.roomId &&
      afterShareReload.viewId === beforeReload.viewId &&
      afterShareReload.seatId === beforeReload.seatId &&
      afterShareReload.lightsOn === beforeReload.lightsOn &&
      Math.abs(afterShareReload.yawDeg - beforeReload.yawDeg) < 0.6,
    JSON.stringify({ beforeReload, afterShareReload }),
  );

  // Personal preferences persist, but visiting home boards the train.
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitReady();
  const persisted = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck(
    'local-sound-preference-persists-on-fresh-ride',
    persisted.roomId === 'space.ocean-line-car' &&
      persisted.viewId === 'destination.ocean-line' && persisted.soundEnabled === beforeReload.soundEnabled,
    JSON.stringify(persisted),
  );

  // 9. Mobile Portrait (390x844) real touch/click checks on sound-enabled View (worst-case dock width)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${baseUrl}?room=space.horizon-atelier&view=destination.tropical-shallow-bay&lights=0&hour=10.5`,
    { waitUntil: 'domcontentloaded' },
  );
  await waitReady();

  const portraitHudMetrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const title = document.querySelector('.locus-title-pill').getBoundingClientRect();
    const info = document.querySelector('[data-action="info"]').getBoundingClientRect();
    const dock = document.querySelector('.locus-dock');
    const dockR = dock.getBoundingClientRect();
    return {
      vw,
      vh,
      titleRight: title.right,
      infoLeft: info.left,
      infoRight: info.right,
      dockLeft: dockR.left,
      dockRight: dockR.right,
      dockBottom: dockR.bottom,
      dockOverflowX: dock.scrollWidth - dock.clientWidth,
    };
  });
  assertCheck(
    'mobile-portrait-hud-and-dock-fit-390px',
    portraitHudMetrics.titleRight <= portraitHudMetrics.infoLeft - 4 &&
      portraitHudMetrics.infoRight <= 390 &&
      portraitHudMetrics.dockLeft >= 0 &&
      portraitHudMetrics.dockRight <= 390 &&
      portraitHudMetrics.dockOverflowX <= 1,
    JSON.stringify(portraitHudMetrics),
  );
  await page.screenshot({ path: path.join(outDir, '07-mobile-portrait-hud.png') });

  // Mobile portrait drag-to-look
  await page.mouse.move(195, 420);
  await page.mouse.down();
  await page.mouse.move(105, 395, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const portraitDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState());
  assertCheck('mobile-portrait-drag-rotates-view', Math.abs(portraitDrag.yawDeg) > 4, `yaw=${portraitDrag.yawDeg}`);

  // Mobile portrait Light bottom sheet
  await page.click('[data-panel="atmosphere"]');
  await page.waitForTimeout(250);
  const portraitSheetMetrics = await page.evaluate(() => {
    const top = document.querySelector('.locus-topbar').getBoundingClientRect();
    const panel = document.querySelector('.locus-panel').getBoundingClientRect();
    return { topBottom: top.bottom, panelTop: panel.top, panelBottom: panel.bottom, vh: window.innerHeight };
  });
  assertCheck(
    'mobile-portrait-sheet-clears-topbar',
    portraitSheetMetrics.panelTop >= portraitSheetMetrics.topBottom + 4 && portraitSheetMetrics.panelBottom <= 845,
    JSON.stringify(portraitSheetMetrics),
  );
  await page.screenshot({ path: path.join(outDir, '08-mobile-portrait-light-sheet.png') });

  // Dismiss sheet via Close button, then open Rooms sheet
  await page.click('.locus-close-btn');
  await page.waitForTimeout(200);
  await page.click('[data-panel=places]');
  await page.click('[data-places-tab=rooms]');
  await page.waitForTimeout(250);
  const portraitRoomsMetrics = await page.evaluate(() => {
    const head = document.querySelector('.locus-panel-head').getBoundingClientRect();
    const search = document.querySelector('.locus-search').getBoundingClientRect();
    const close = document.querySelector('.locus-close-btn').getBoundingClientRect();
    return { headRight: head.right, searchRight: search.right, closeLeft: close.left, closeRight: close.right };
  });
  assertCheck(
    'mobile-portrait-rooms-header-no-overlap',
    portraitRoomsMetrics.searchRight < portraitRoomsMetrics.closeLeft && portraitRoomsMetrics.closeRight <= 390,
    JSON.stringify(portraitRoomsMetrics),
  );
  await page.screenshot({ path: path.join(outDir, '09-mobile-portrait-rooms-sheet.png') });
  await page.click('.locus-close-btn');
  await page.waitForTimeout(200);

  // 10. Mobile Landscape (844x390) real click, direct dock switch, drag-to-look, & non-overlap verification
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, '10-mobile-landscape-hud.png') });

  // Landscape drag-to-look
  const beforeLandDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().yawDeg);
  await page.mouse.move(422, 195);
  await page.mouse.down();
  await page.mouse.move(540, 185, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const afterLandDrag = await page.evaluate(() => window.__LOCUS_WEB__.engine.getState().yawDeg);
  assertCheck(
    'mobile-landscape-drag-rotates-view',
    Math.abs(afterLandDrag - beforeLandDrag) > 4,
    `before=${beforeLandDrag}, after=${afterLandDrag}`,
  );

  // Open Light drawer in landscape: must NOT overlap topbar OR dock, and body must scroll
  await page.click('[data-panel="atmosphere"]');
  await page.waitForTimeout(250);
  const landAtmo = await page.evaluate(() => {
    const top = document.querySelector('.locus-topbar').getBoundingClientRect();
    const dock = document.querySelector('.locus-dock').getBoundingClientRect();
    const panel = document.querySelector('.locus-panel').getBoundingClientRect();
    const body = document.querySelector('.locus-panel-body');
    const maxScroll = body.scrollHeight - body.clientHeight;
    body.scrollTop = maxScroll;
    return {
      topBottom: top.bottom,
      panelTop: panel.top,
      panelBottom: panel.bottom,
      dockTop: dock.top,
      maxScroll,
      scrolledTo: body.scrollTop,
    };
  });
  assertCheck(
    'mobile-landscape-light-drawer-no-overlap-and-scrollable',
    landAtmo.panelTop >= landAtmo.topBottom + 2 &&
      landAtmo.panelBottom <= landAtmo.dockTop - 2 &&
      (landAtmo.maxScroll <= 0 || landAtmo.scrolledTo > 0),
    JSON.stringify(landAtmo),
  );
  // Scroll back to top for crisp screenshot
  await page.evaluate(() => {
    document.querySelector('.locus-panel-body').scrollTop = 0;
  });
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(outDir, '11-mobile-landscape-light-drawer.png') });

  // Direct dock switch in landscape from Light -> Rooms
  await page.click('[data-panel=places]');
  await page.click('[data-places-tab=rooms]');
  await page.waitForTimeout(250);
  const landRooms = await page.evaluate(() => {
    const top = document.querySelector('.locus-topbar').getBoundingClientRect();
    const dock = document.querySelector('.locus-dock').getBoundingClientRect();
    const panel = document.querySelector('.locus-panel').getBoundingClientRect();
    const grid = document.querySelector('.locus-card-grid');
    return {
      topBottom: top.bottom,
      panelTop: panel.top,
      panelBottom: panel.bottom,
      dockTop: dock.top,
      gridScrollable: grid.scrollHeight > grid.clientHeight,
    };
  });
  assertCheck(
    'mobile-landscape-direct-switch-rooms-fits',
    landRooms.panelTop >= landRooms.topBottom + 2 &&
      landRooms.panelBottom <= landRooms.dockTop - 2 &&
      landRooms.gridScrollable,
    JSON.stringify(landRooms),
  );
  await page.screenshot({ path: path.join(outDir, '12-mobile-landscape-rooms-drawer.png') });

  // Direct topbar switch in landscape -> Info modal
  await page.click('[data-action="info"]');
  await page.waitForTimeout(250);
  const landInfo = await page.evaluate(() => {
    const top = document.querySelector('.locus-topbar').getBoundingClientRect();
    const dock = document.querySelector('.locus-dock').getBoundingClientRect();
    const panel = document.querySelector('.locus-panel').getBoundingClientRect();
    return { topBottom: top.bottom, panelTop: panel.top, panelBottom: panel.bottom, dockTop: dock.top };
  });
  assertCheck(
    'mobile-landscape-info-fits',
    landInfo.panelTop >= landInfo.topBottom + 2 && landInfo.panelBottom <= landInfo.dockTop - 2,
    JSON.stringify(landInfo),
  );
  await page.screenshot({ path: path.join(outDir, '13-mobile-landscape-info.png') });

  assertCheck('zero-console-errors', consoleErrors.length === 0, consoleErrors.join(' | '));
  assertCheck('zero-http-errors', httpErrors.length === 0, httpErrors.join(' | '));

  console.log(`\nALL BROWSER E2E CHECKS PASSED: ${checks.length}`);
  for (const c of checks) {
    console.log(`  PASS ${c.name}`);
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
