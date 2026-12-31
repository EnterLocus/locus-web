import { t } from '../i18n';
import { showSeconds } from '../core/fireworks';
import { type SunArc, sunArcs } from '../core/coordinates';
import { journeyTime } from '../core/journey';
import { canShow, hasNightSky, hasWeather, hasSurf, isTimedSky, skies, type Cycle, type SkyMode, type Weather } from '../core/atmosphere';
import type { ViewerSessionState } from '../core/state';
import type { LocusEngine } from '../engine/LocusEngine';
import type { CatalogData, ViewManifest } from '../types/catalog';

export const skyLabels: Record<SkyMode, string> = {
  original: 'Original', moon: 'Moon', galaxy: 'Milky Way', aurora: 'Aurora',
  solar: 'Solar eclipse', lunar: 'Lunar eclipse', fireworks: 'Fireworks',
};
const arcLabels:Record<SunArc,string>={summer:'Summer', equinox:'Equinox', winter:'Winter', authored:'Original'};
const cycles = [['0', 'Still'], ['120', '2 min'], ['600', '10 min'], ['86400', 'Real time']];
const weather = [['clear', 'Clear'], ['rain', 'Rain'], ['snow', 'Snow']];
const icons: Record<string, string> = {
  clear: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/>',
  rain: '<path d="M5 14a4.2 4.2 0 0 1 .8-8 6.3 6.3 0 0 1 12.1 1 3.8 3.8 0 0 1 1 7M9 13l-2 5m6-4-3 7m7-8-2 5"/>',
  snow: '<path d="M12 1v22M3 6.5l18 11M3 17.5l18-11M9 3l3 3 3-3M9 21l3-3 3 3M3 10l4-1-1-4m15 9-4 1 1 4M6 19l1-4-4-1M18 5l-1 4 4 1"/>',
};
function segmented(field: string, entries: string[][]): string {
  return `<div class="sky-switch" role="group" aria-label="${field}">${entries.map(([k,label]) =>
    `<button data-${field}="${k}">${icons[k] ? `<svg aria-hidden="true" viewBox="0 0 24 24">${icons[k]}</svg>` : ''}${label}</button>`
  ).join('')}</div>`;
}

function range(key: string, label: string, min: number, max: number, step: number): string {
  return `<label class="sky-range" data-row="${key}">
    <span>${label}</span><input aria-label="${label}" data-range="${key}" type="range" min="${min}" max="${max}" step="${step}">
    <output data-value="${key}"></output></label>`;
}

export function skyPanel(panel: HTMLElement, engine: LocusEngine, catalog: CatalogData, view: ViewManifest,
  closeIcon: string, close: () => void): void {
  const route = engine.getJourneyBounds();
  const path = !!view.environment.sunPath;
  const night = hasNightSky(view);
  const sea = hasSurf(view);
  const example = catalog.views.find(v => hasSurf(v) && canShow(v,'solar')) ?? catalog.views.find(v => canShow(v,'solar'));
  panel.innerHTML = `
    <div class="locus-panel-head">
      <h2 id="locus-panel-title">${view.blackHole ? 'Accretion disc' : route ? 'Journey &amp; weather' : 'Sky &amp; weather'}</h2>
      <button class="locus-close-btn" aria-label="Close">${closeIcon}</button>
    </div>
    <div class="locus-panel-body sky-settings">
      ${view.blackHole ? `<section data-orbit>
        ${range('flow','Flow speed',.25,3,.05)}
        ${range('doppler','Doppler effect',0,1,.01)}
        <button class="show-sky" data-aim>Find in sky</button>
      </section>` : ''}
      ${night ? `
        ${range('illumination','Moon phase',0,1,.01)}
        <div data-transit>
          <button data-play></button>
          ${range('progress','Eclipse',0,1,.001)}
        </div>
      ` : ''}
      ${route ? `<section data-journey>
        <div class="trip-head"><strong>Journey</strong><output data-trip-speed data-kmh="${route.meters*3.6/route.duration}"></output></div>
        ${range('at','Position',0,route.duration,.05)}
        <div class="sky-switch" aria-label="Speed" role="group">
          <button data-ride-play></button>
          ${[route.speedRange[0],1,route.speedRange[1]].map(n=>`<button data-speed="${n}">${n}×</button>`).join('')}
          <button data-restart>Restart</button>
        </div>
      </section>` : ''}
      ${path ? `<section data-day>
        ${range('hour','Time of day',0,23.99,.01)}
        <div data-night-presets>
          <button data-hour-preset="dawn">Dawn</button><button data-hour-preset="day">Day</button>
          <button data-hour-preset="dusk">Sunset</button><button data-hour-preset="night">Night</button>
        </div>
        ${segmented('cycle',cycles)}
        ${view.environment.sunPath?.daySky ? `<details class="sun-path">
          <summary>Sun path <span data-arc-label></span></summary>
          ${segmented('arc',sunArcs.map(arc=>[arc,arcLabels[arc]]))}
          <div class="sky-actions"><button data-dawn>See sunrise</button><button data-dusk>See sunset</button></div>
        </details>` : ''}
      </section>` : ''}
      ${hasWeather(view) ? `<section>
        ${segmented('weather',weather)}
        ${range('amount','Intensity',.1,1,.01)}
      </section>` : ''}
      ${night ? `<section>
        <div class="sky-tiles" role="group" aria-label="Sky">
          ${skies.filter(mode => canShow(view, mode)).map(mode =>
            `<button data-sky="${mode}"><i aria-hidden="true"></i>${skyLabels[mode]}</button>`).join('')}
        </div>
        <button class="show-sky" data-aim>Find in sky</button>
      </section>` : ''}
      ${sea ? `<section>
        ${segmented('surf',[['0','Open water'], ['1','Breaking surf']])}
        ${range('swell','Swell',.25,2,.01)}
      </section>` : ''}
      ${example && !view.blackHole && !canShow(view,'solar') ? `<button class="sky-example" data-example></button>` : ''}
      <div class="sky-actions">
        <button data-vista></button><button data-motion></button>
      </div>
    </div>`;
  const on = (selector: string, cb: () => void) => panel.querySelector(selector)?.addEventListener('click', cb);
  const bind = (name: string, fn: (key: string) => void) => {
    for (const b of panel.querySelectorAll<HTMLButtonElement>(`[data-${name}]`)) b.onclick = () => fn(b.getAttribute(`data-${name}`)!);
  };
  bind('cycle', v => {
    if (Number(v) && !engine.getState().motionEnabled) engine.setMotionEnabled(true);
    engine.setAtmosphere({cycle: Number(v) as Cycle});
  });
  bind('arc',arc=>engine.setAtmosphere({arc:arc as SunArc}));
  const lowSun=(dusk:boolean)=>{
    engine.showLowSun(dusk);
    if(window.innerWidth<780) close();
  };
  bind('hour-preset',key=>{
    if(key==='day'||key==='night')engine.setSunHour(key==='day'?12:0);
    else engine.setSunHour(engine.twilight(key==='dusk'));
  });
  on('[data-dawn]',()=>lowSun(false));
  on('[data-dusk]',()=>lowSun(true));
  bind('speed',v=>engine.setJourney({speed:Number(v)}));
  on('[data-restart]',()=>engine.setJourney({time:0,paused:false}));
  on('[data-ride-play]',()=>{
    const s = engine.getState();
    engine.setJourney({paused:s.motionEnabled && !s.journey?.paused});
  });
  bind('weather', v => engine.setAtmosphere({weather: v as Weather}));
  bind('surf', v => engine.setAtmosphere({surf: v === '1'}));
  const reveal = () => {
    engine.focusSky(engine.getState().air.sky);
    if (window.innerWidth < 780) close();
  };
  bind('sky', key => {
    const sky = key as SkyMode;
    engine.setAtmosphere({sky});
    if (sky !== 'original') reveal();
  });
  on('[data-aim]', reveal);
  on('[data-motion]', () => engine.setMotionEnabled(!engine.getState().motionEnabled));
  on('[data-vista]', () => engine.setVista(!engine.getState().vista));
  on('[data-play]', () => {
    const state = engine.getState();
    const a = state.air;
    if (!state.motionEnabled) engine.setMotionEnabled(true);
    engine.setAtmosphere({playing: !a.playing || !state.motionEnabled || a.progress >= 1,
      progress: a.progress >= 1 ? 0 : a.progress});
  });
  if (example && panel.querySelector('[data-example]')) {
    panel.querySelector('[data-example]')!.textContent = `${t('Daylight & eclipses')} · ${t(example.title)} →`;
    on('[data-example]', () => { void engine.selectView(example.id); });
  }
  for (const input of panel.querySelectorAll<HTMLInputElement>('[data-range]')) {
    input.oninput = () => {
      const value = input.valueAsNumber;
      switch (input.dataset.range) {
        case 'flow': engine.setDisc({flow: value}); break;
        case 'doppler': engine.setDisc({doppler: value}); break;
        case 'at': engine.setJourney({time: value}); break;
        case 'hour': engine.setSunHour(value); break;
        case 'amount': engine.setAtmosphere({amount: value}); break;
        case 'swell': engine.setAtmosphere({swell: value}); break;
        case 'progress': engine.setAtmosphere({progress: value, playing: false}); break;
        case 'illumination': engine.setAtmosphere({illumination: value}); break;
      }
    };
  }
}

function syncRange(panel: HTMLElement, name: string, value: number, label: string) {
  const el = panel.querySelector<HTMLInputElement>(`[data-range="${name}"]`);
  if (!el) return;
  if (Math.abs(value-el.valueAsNumber) > Number(el.step)/2) el.value = String(value);
  el.setAttribute('aria-valuetext', label);
  panel.querySelector(`[data-value="${name}"]`)!.textContent = label;
}

export function updateSky(panel: HTMLElement, engine: LocusEngine, s: ViewerSessionState, hour: string, clockOnly = false) {
  const a = s.air;
  const timed = isTimedSky(a.sky);
  const percent = (v: number) => Math.round(v*100)+'%';
  if (s.sunHour !== null) syncRange(panel, 'hour', s.sunHour, hour);
  if (timed) {
    syncRange(panel,'progress',a.progress,a.sky==='fireworks'?journeyTime(a.progress*showSeconds):percent(a.progress));
    const play = panel.querySelector('[data-play]');
    if (play) play.textContent = t(a.progress >= 1 ? 'Replay' : a.playing && s.motionEnabled ? 'Pause' : 'Play');
  }
  if (s.journey) {
    const trip = s.journey;
    syncRange(panel, 'at', trip.time, journeyTime(trip.time));
    if (!clockOnly) {
      const paused = !s.motionEnabled || trip.paused;
      const speed = panel.querySelector<HTMLOutputElement>('[data-trip-speed]');
      if (speed) speed.textContent = (paused ? 0 : trip.speed * Number(speed.dataset.kmh)).toFixed(1) + ' km/h';
      const play = panel.querySelector('[data-ride-play]');
      if (play) play.textContent = t(paused ? 'Start' : 'Stop');
      for (const b of panel.querySelectorAll<HTMLElement>('[data-speed]'))
        b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === trip.speed));
    }
  }
  if (clockOnly) return;
  if (s.disc) {
    syncRange(panel,'flow',s.disc.flow,Number(s.disc.flow.toFixed(2))+'×');
    syncRange(panel,'doppler',s.disc.doppler,percent(s.disc.doppler));
  }
  const visible = (selector: string, active: boolean) => {
    const el = panel.querySelector<HTMLElement>(selector);
    if (el) el.hidden = !active;
  };
  const press = (name: string, key: string) => {
    for (const b of panel.querySelectorAll<HTMLElement>(`[data-${name}]`)) b.setAttribute('aria-pressed',String(b.dataset[name] === key));
  };
  const arcLabel=panel.querySelector('[data-arc-label]');
  if(arcLabel)arcLabel.textContent=t(arcLabels[a.arc]);
  // A preset denotes a specific time for the current season and horizon.
  // Don't re-evaluate sunrise or sunset on every tick of a running clock.
  let preset='';
  if (!timed && !a.cycle && s.sunHour!==null) {
    const h=s.sunHour;
    if (Math.abs(h-12)<.01) preset='day';
    else if (h<.01) preset='night';
    else if (Math.abs(h-engine.twilight(h>12))<.01) preset=h>12?'dusk':'dawn';
  }
  for (const b of panel.querySelectorAll<HTMLElement>('[data-hour-preset]'))
    b.setAttribute('aria-pressed', String(b.dataset.hourPreset===preset));
  press('arc',a.arc);
  press('cycle',String(a.cycle));
  press('weather',a.weather);
  press('sky',a.sky);
  press('surf',a.surf ? '1':'0');
  visible('[data-day]',!timed);
  visible('[data-row=amount]',a.weather !== 'clear');
  visible('[data-transit]',timed);
  visible('[data-row=illumination]',a.sky === 'moon');
  visible('[data-aim]',!!s.disc || a.sky !== 'original');
  const body = panel.querySelector<HTMLElement>('.sky-settings')!;
  if (body.dataset.subject !== a.sky) {
    body.dataset.subject = a.sky;
    const label=panel.querySelector('[data-row=progress]');
    if(label){
      const title=t(a.sky==='fireworks'?'Show':'Eclipse');
      label.querySelector('span')!.textContent=title;
      label.querySelector('input')!.setAttribute('aria-label',title);
    }
    panel.querySelector('h2')!.textContent = t(s.disc ? 'Accretion disc' : timed ? skyLabels[a.sky] :
      panel.querySelector('[data-journey]') ? 'Journey & weather' : 'Sky & weather');
    if (timed || a.sky === 'moon') body.scrollTop = 0;
  }
  syncRange(panel,'amount',a.amount,percent(a.amount));
  syncRange(panel,'illumination',a.illumination,percent(a.illumination));
  syncRange(panel,'swell',a.swell,a.swell.toFixed(2)+'×');
  panel.querySelector('[data-vista]')!.textContent = t(s.vista ? 'Show room' : 'Hide room');
  panel.querySelector('[data-motion]')!.textContent = t(s.motionEnabled ? 'Pause motion' : 'Resume motion');
}
