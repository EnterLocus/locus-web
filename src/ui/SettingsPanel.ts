import { type Choice, languages, languageChoice, t, html } from '../i18n';
import type { LocusEngine } from '../engine/LocusEngine';
import type { ViewerSessionState } from '../core/state';
import { glideGroups, glideSwitches, paceTitle, paceValue, steeringHint } from './GlideOptions';
import { roomTracks } from '../audio/RoomMusic';

export function settingsPanel(panel: HTMLElement, engine: LocusEngine, close:string, change:(choice:Choice)=>void) {
  const track = roomTracks.find(t=>t.room===engine.getState().roomId);
  const quality = engine.getTelemetry().xrSupported || (engine.desktopXR && 'xr' in navigator);
  const slider=(key:string,label:string)=>`<label class="audio-row"><span>${html(label)}</span>
    <input class="locus-slider" type="range" min="0" max="1" step="0.01" data-${key}-slider aria-label="${html(label)}">
    <output data-${key}-readout></output></label>`;
  panel.innerHTML=`
    <div class="locus-panel-head">
      <h2 id="locus-panel-title">${html('Settings')}</h2>
      <button class="locus-close-btn" aria-label="${html('Close')}">${close}</button>
    </div>
    <div class="locus-panel-body settings-body">
      <label class="settings-row">${html('Language')}
        <select data-language aria-label="${html('Language')}">
          <option value="system">${html('System')}</option>
          ${Object.entries(languages).map(([id,name])=>`<option value="${id}" lang="${id}">${name}</option>`).join('')}
        </select>
      </label>
      <section class="glide-options" aria-label="Glide">
        <h3>Glide</h3>
        ${glideGroups.map(({key,title,options})=>`
          <div class="glide-row">
            <span id="glide-${key}">${html(title)}</span>
            <div class="sky-switch" role="group" aria-labelledby="glide-${key}">
              ${options.map(([v,label])=>`<button data-glide="${key}" value="${v}">${html(label)}</button>`).join('')}
            </div>
          </div>`).join('')}
        ${glideSwitches.map(({title,attribute})=>`
          <div class="settings-row">${html(title)}
            <button class="locus-switch" role="switch" data-${attribute} aria-label="${html(title)}">
              <span class="locus-switch-thumb"></span>
            </button>
          </div>`).join('')}
        <p data-steering-hint></p>
      </section>
      ${quality ? `<section data-quality-picker class="glide-row">
        <span id="quality-title">${html('VR quality')}</span>
        <div class="sky-switch" role="group" aria-labelledby="quality-title">
          <button data-quality="smooth">${html('Smooth')}</button>
          <button data-quality="balanced">${html('Balanced')}</button>
          <button data-quality="detail">${html('Detail')}</button>
        </div>
      </section>` : ''}
      <section>
        <div class="settings-row">${html('Sound')}
          <button class="locus-switch" role="switch" data-sound-toggle aria-label="${html('Sound')}">
            <span class="locus-switch-thumb"></span>
          </button>
        </div>
        ${slider('vol','Ambient sound')}
        ${slider('music','Room music')}
        <span data-track-title></span>
      </section>
      <section class="music-manager" hidden>
        <div class="settings-row">
          <button class="soft-action" data-import>${html('Import music')}</button>
          <input type="file" multiple hidden accept=".locusplace,.zip,application/zip" data-audio-files>
          <button class="text-action" data-clear hidden>${html('Remove')}</button>
        </div>
        <p data-music-note>${html('Choose a Room file or a music ZIP. Audio stays on this device.')}</p>
        <p data-music-status role="status" hidden></p>
      </section>
    </div>`;
  const get=<T extends HTMLElement>(q:string)=>panel.querySelector<T>(q)!;
  const select=get<HTMLSelectElement>('[data-language]');
  select.value=languageChoice;
  select.onchange=()=>change(select.value as Choice);
  const choices=panel.querySelectorAll<HTMLButtonElement>('[data-quality]');
  const showQuality=()=>choices.forEach(b=>b.setAttribute('aria-pressed',String(engine.getVrPreset()===b.dataset.quality)));
  for (const button of choices) {
    button.onclick=()=>{
      engine.setVrPreset(button.dataset.quality as ReturnType<LocusEngine['getVrPreset']>);
      showQuality();
    };
  }
  showQuality();
  const updateGlide=()=>{
    const s=engine.glide.settings;
    get('#glide-speed').textContent=t(paceTitle(s));
    for (const {key,options} of glideGroups) {
      for (const [value,label] of options) {
        const b=get<HTMLButtonElement>(`[data-glide="${key}"][value="${value}"]`);
        b.textContent=t(key==='speed'?paceValue(s,value,label):label);
        b.setAttribute('aria-pressed',String(s[key]===value));
        b.onclick=()=>{
          engine.glide.configure({[key]:value});
          updateGlide();
        };
      }
    }
    get('[data-steering-hint]').textContent=t(steeringHint(s));
    for (const {key,attribute} of glideSwitches) {
      const toggle=get(`[data-${attribute}]`);
      toggle.classList.toggle('is-on',s[key]);
      toggle.setAttribute('aria-checked',String(s[key]));
      toggle.onclick=()=>{
        engine.glide.configure({[key]:!s[key]});
        updateGlide();
      };
    }
  };
  updateGlide();
  const sound=get('[data-sound-toggle]');
  sound.onclick=()=>engine.setSoundEnabled(!engine.getState().soundEnabled);
  const bind=(input:HTMLInputElement, set:(n:number)=>void)=>{
    input.oninput=()=>{
      const v=input.valueAsNumber;
      if (v>0 && !engine.getState().soundEnabled) engine.setSoundEnabled(true);
      set(v);
    };
  };
  bind(get<HTMLInputElement>('[data-vol-slider]'),v=>engine.setSoundVolume(v));
  bind(get<HTMLInputElement>('[data-music-slider]'),v=>engine.setMusicVolume(v));
  const add=get<HTMLButtonElement>('[data-import]');
  const clear=get<HTMLButtonElement>('[data-clear]');
  const input=get<HTMLInputElement>('[data-audio-files]');
  const status=get('[data-music-status]');
  const report=(text:string)=>{
    status.hidden=!text;status.textContent=text;
  };
  add.onclick=()=>input.click();
  input.onchange=async()=>{
    const files=Array.from(input.files??[]);
    if(!files.length) return;
    input.value='';
    engine.unlockAudio();
    add.disabled=clear.disabled=true;
    report(t('Loading…'));
    try {
      const result=await engine.music.add(files);
      report([result.added?t('Imported')+' · '+result.added:'',result.rejected?t('No matching music in this file.'):''].filter(Boolean).join('  '));
      if(result.added && track && engine.music.stored.has(track.room) && engine.getState().musicVolume===0)
        engine.setMusicVolume(.55);
    } catch { report(t('Could not save on this device.')); }
    finally { add.disabled=clear.disabled=false; }
  };
  let confirming=false;
  clear.onblur=()=>{confirming=false;clear.textContent=t('Remove');};
  clear.onclick=async()=>{
    if(!confirming){confirming=true;clear.textContent=t('Remove all?');return;}
    try {await engine.music.clear(); report('');}
    catch {report(t('Could not save on this device.'));}
    confirming=false;clear.textContent=t('Remove');
  };
  updateSettings(panel,engine,engine.getState());
}

export function updateSettings(panel:HTMLElement,engine:LocusEngine,s:ViewerSessionState){
  const sound=panel.querySelector('[data-sound-toggle]')!;
  sound.classList.toggle('is-on',s.soundEnabled);
  sound.setAttribute('aria-checked',String(s.soundEnabled));
  for(const k of ['vol','music']){
    const v=k==='vol'?s.soundVolume:s.musicVolume;
    const range=panel.querySelector<HTMLInputElement>(`[data-${k}-slider]`)!;
    if(Math.abs(range.valueAsNumber-v)>.004)range.value=String(v);
    panel.querySelector(`[data-${k}-readout]`)!.textContent=Math.round(v*100)+'%';
  }
  const local=engine.music.stored;
  const manager=panel.querySelector<HTMLElement>('.music-manager');
  if (manager) manager.hidden = !local.size;
  panel.querySelector<HTMLElement>('[data-clear]')!.hidden=!local.size;
  const active=engine.music.activeTrack;
  const title=panel.querySelector<HTMLElement>('[data-track-title]')!;
  title.textContent=engine.music.error?t('Unable to play this track.') :
    active ? active.title :
    !local.size ? '' : t('On this device')+' · '+local.size+' / '+roomTracks.length;
  title.hidden=!title.textContent;
}
