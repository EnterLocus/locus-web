import type { LocusEngine } from '../engine/LocusEngine';
import { translateUI } from '../i18n';
import { stick } from '../core/navigation';

const shortcuts = {
  Keyboard: [
    ['Move', 'W A S D'], ['Look in steps', '← ↑ ↓ →'], ['Hold for fast speed', 'Shift'],
    ['Rise / descend', 'E Q'], ['Return to seat', 'R'],
    ['Select a seat', '1–9'], ['Previous / next seat', ', .'], ['Previous / next view', '[ ]'],
    ['Train ride', 'J'], ['Sky & weather', 'K'], ['Hide / show room', 'O'], ['Pause motion', 'P'],
    ['Lights / sound', 'L M'], ['Fullscreen', 'F'], ['Hide controls', 'H'], ['Controls / close', '? Esc'],
  ],
  Touch: [
    ['Move', 'Left thumb pad'], ['Look', 'Drag the view'], ['Zoom', 'Pinch'],
    ['Rise / descend', 'Tap or hold ↑ / ↓'], ['Return to seat', 'Tap the seat again'],
  ],
  Gamepad: [
    ['Move / turn in steps', 'Left / right stick'], ['Hold for fast speed', 'Press left stick'],
    ['Rise / descend', 'RT / LT'], ['Return to seat', 'B'],
    ['Next seat', 'A'], ['Room lights', 'X'],
  ],
  VR: [
    ['Open menu', 'Pinch, trigger or A / X'], ['Choose an item', 'Trigger or pinch'],
    ['Headset guide', 'Toolbar → ?'], ['Change places', 'Toolbar → Places'],
    ['Travel in steps', 'Seat → Move'], ['Move', 'Left stick or pinch-push'], ['Turn 22.5°', 'Right stick or pinch-slide'],
    ['Fly up / down', 'B / A · Right stick ↑ / ↓'],
    ['Move to a spot', 'Seat → Teleport'], ['Return to seat', 'Seat → Back to seat'],
  ],
};

export function controlsPanel(panel: HTMLElement, engine: LocusEngine, closeIcon: string, glide: () => void): void {
  panel.innerHTML = `
    <div class="locus-panel-head">
      <h2 id="locus-panel-title">Controls</h2>
      <button data-glide-settings>Glide<span aria-hidden="true">›</span></button>
      <button class="locus-close-btn" aria-label="Close">${closeIcon}</button>
    </div>
    <div class="locus-panel-body">
      <div class="control-tabs" role="group" aria-label="Input device">
        ${Object.keys(shortcuts).map(key => `<button data-guide="${key}">${key}</button>`).join('')}
      </div>
        ${engine.desktopXR && 'xr' in navigator ? '<div class="pc-vr-note" hidden>Connect your headset in SteamVR or your OpenXR runtime. Choose VR on the toolbar to enter.</div>' : ''}
      <div class="control-rows"></div>
    </div>`;
  const render = (tab: keyof typeof shortcuts) => {
    panel.querySelectorAll<HTMLButtonElement>('[data-guide]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.guide === tab)));
    const note=panel.querySelector<HTMLElement>('.pc-vr-note');
    if (note) note.hidden=tab!=='VR';
    const keyboard = tab === 'Keyboard';
    const rows=panel.querySelector('.control-rows')!;
    rows.classList.toggle('keyboard-guide',keyboard);
    rows.innerHTML = shortcuts[tab].map(([label, keys]) =>
      `<div><span>${label}</span><span>${keyboard ? keys.split(' ').map(k => `<kbd>${k}</kbd>`).join('') : keys}</span></div>`
    ).join('') + (keyboard ? '<div><span>Look / zoom</span><span>Drag / scroll</span></div>' : '');
    translateUI(rows);
  };
  panel.querySelectorAll<HTMLButtonElement>('[data-guide]').forEach(btn => {
    btn.onclick = () => render(btn.dataset.guide as keyof typeof shortcuts);
  });
  panel.querySelector('[data-glide-settings]')!.addEventListener('click',glide);
  render(engine.getTelemetry().xrSupported ? 'VR' : navigator.maxTouchPoints ? 'Touch' : 'Keyboard');
}

export function attachTouchPad(hud: HTMLElement, engine: LocusEngine): void {
  const pad = document.createElement('div');
  pad.className = 'walk-pad';
  const arrow = (label:string, path:string) => `<button aria-label="${label}" type="button">
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">
      <path d="${path}"/>
    </svg></button>`;
  pad.innerHTML = `<div class="stick-base" aria-label="Move" role="group"><i></i></div>
    <div class="altitude">${arrow('Rise','M12 20V4m-6 6 6-6 6 6')}${arrow('Descend','M12 4v16m-6-6 6 6 6-6')}</div>`;
  hud.appendChild(pad);
  const base = pad.querySelector<HTMLElement>('.stick-base')!;
  const thumb = base.querySelector('i')!;
  let active = -1;
  let cx = 0, cy = 0, radius = 0, travel = 0;
  const update = (e: PointerEvent) => {
    if (active !== e.pointerId) return;
    const dir = stick(engine.navigation.touch, (e.clientX - cx) / radius, (cy - e.clientY) / radius, .08);
    thumb.style.transform = `translate(${dir.x * travel}px,${dir.y * -travel}px)`;
  };
  base.onpointerdown = e => {
    if (active !== -1) return;
    const box = base.getBoundingClientRect();
    cx = box.left + box.width / 2; cy = box.top + box.height / 2;
    radius = box.width * .375;
    travel = box.width * .30;
    active = e.pointerId;
    base.setPointerCapture(active);
    update(e);
  };
  base.onpointermove = update;
  const release = (e: PointerEvent) => {
    if (e.pointerId !== active) return;
    active = -1;
    engine.navigation.touch.set(0, 0);
    thumb.style.transform = '';
  };
  base.onlostpointercapture = base.onpointercancel = base.onpointerup = release;
  let lifting = -1;
  pad.querySelectorAll('button').forEach((btn, i) => {
    const sign=i ? -1 : 1;
    btn.onpointerdown = e => {
      if (lifting!==-1 || e.button!==0) return;
      lifting=e.pointerId;
      btn.setPointerCapture(e.pointerId);
      btn.classList.add('held');
      engine.beginTouchLift(sign);
    };
    btn.onlostpointercapture = btn.onpointerup = btn.onpointercancel = e => {
      if (lifting!==e.pointerId) return;
      lifting=-1;
      btn.classList.remove('held');
      engine.endTouchLift(e.type!=='pointerup');
    };
    btn.onclick = e => {
      if (e.detail!==0 || lifting!==-1) return;
      engine.beginTouchLift(sign);
      engine.endTouchLift(false);
    };
  });
}
