import { cdnUrl } from '../core/assets';
import { addScene, removeScene, savedScenes, sceneLimit, scenes, type Scene } from '../core/scenes';
import type { CatalogData } from '../types/catalog';
import type { LocusEngine } from '../engine/LocusEngine';
import { escapeHtml as esc, html, shortNames, t } from '../i18n';
import { lastPlaceTab, placeTabs as tabs, rememberPlaceTab, type PlaceTab } from '../core/placeTab';

const label:Record<PlaceTab,string>={scenes:'Scenes',rooms:'Rooms',views:'Views'};
const clean=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase();

interface Card {
  id: string;
  title: string;
  preview: string;
  terms: string[];
  detail?:string;
  scene?: Scene;
}

function entries(catalog:CatalogData, tab:PlaceTab): Card[] {
  if (tab==='scenes') return [...scenes(catalog),...savedScenes(catalog)].map(scene=>{
    const params=new URLSearchParams(scene.search);
    const room=catalog.rooms.find(r=>r.id===params.get('room'))!;
    const view=catalog.views.find(v=>v.id===params.get('view'))!;
    return {id:scene.id,title:scene.saved?scene.title:t(scene.title),preview:scene.cover,
      detail:t(room.title)+' · '+t(view.title),scene,
      terms:[...shortNames(scene.title),...shortNames(room.title),...shortNames(view.title),
        room.id,view.id,params.get('weather')||'',params.get('sky')||'',
        ...(params.has('at')?['train','railway',t('Train ride')]:[])]};
  });
  return (tab==='rooms'?catalog.rooms:catalog.views).map(p=>({
    id:p.id,title:t(p.title),preview:p.thumbnailUrl?cdnUrl(p.thumbnailUrl):'',
    terms:[...shortNames(p.title),p.id,...p.features,...('seats' in p ? p.seats.map(s=>t(s.title)) : [])],
  }));
}

export function placesPanel(panel:HTMLElement,engine:LocusEngine,catalog:CatalogData,
    closeIcon:string,close:()=>void) {
  let tab=lastPlaceTab(), cards: Card[];
  panel.innerHTML=`
    <div class="locus-panel-head places-head">
      <h2 id="locus-panel-title">${html('Places')}</h2>
      <div role="tablist" aria-label="${html('Places')}" class="sky-switch places-tabs">
        ${tabs.map(id=>`<button id="tab-${id}" role="tab" aria-controls="places-grid" data-places-tab="${id}">${html(label[id])}</button>`).join('')}
      </div>
      <label class="place-filter">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.8"/><path d="m15 15 6 6"/></svg>
        <input type="search" class="locus-search" data-panel-search placeholder="${html('Search')}" aria-label="${html('Search')}">
      </label>
      <button data-new-scene class="locus-icon-btn" title="${html('Save scene')}" aria-label="${html('Save scene')}" aria-expanded="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 12h16M12 4v16"/></svg>
      </button>
      <button class="locus-close-btn" aria-label="${html('Close')}">${closeIcon}</button>
    </div>
    <form data-save-scene hidden>
      <input class="locus-search" name="title" aria-label="${html('Scene name')}" maxlength="60" required>
      <button type="button" data-cancel>${html('Cancel')}</button><button>${html('Save')}</button>
    </form>
    <p class="places-notice" role="status" hidden></p>
    <div class="locus-card-grid" id="places-grid" data-card-grid role="tabpanel" tabindex="0"></div>`;
  const find=<T extends HTMLElement>(q:string)=>panel.querySelector<T>(q)!;
  const grid=find('[data-card-grid]'), search=find<HTMLInputElement>('[data-panel-search]');
  const form=find<HTMLFormElement>('form'), add=find('[data-new-scene]'), name=find<HTMLInputElement>('[name=title]');
  const notice=find('.places-notice');
  const show=(message:string)=>{
    notice.hidden=!message;
    notice.textContent=t(message);
  };
  const showForm=(active:boolean)=>{
    form.hidden=!active;add.setAttribute('aria-expanded',String(active));
    if(active){
      const room=engine.getCurrentRoom(),view=engine.getCurrentView();
      name.value=[room?.title,view?.title].map(x=>t(x||'')).join(' · ').slice(0,60);
      name.focus(); name.select();
    }
  };
  function draw() {
    const state=engine.getState();
    const filter=clean(search.value.trim()).split(/\s+/);
    const matches=cards.filter(card=>{
      const key=clean(card.terms.join(' '));
      return filter.every(term=>key.includes(term));
    });
    const kind=tab==='rooms'?'room':tab==='views'?'view':'scene';
    const active=kind==='room' && !state.vista ? state.roomId : kind==='view'?state.viewId:'';
    let saved=false;
    grid.innerHTML=matches.map(card=>{
      const selected=active===card.id;
      const home=!!card.scene?.saved;
      const title=esc(card.title);
      const heading=home!==saved?`<h3>${html(home?'My scenes':'Scenes')}</h3>`:'';
      saved=home;
      return `${heading}<div class="place-tile">
        <button type="button" class="locus-card${selected?' is-selected':''}" data-${kind}-id="${esc(card.id)}"
          ${card.detail?`title="${esc(card.detail)}"`:`aria-pressed="${selected}"`}>
          ${card.preview?`<img src="${esc(card.preview)}" loading="lazy" decoding="async" alt="">`:''}
          <span class="locus-card-title">${title}</span>
          ${selected?'<i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></i>':''}
        </button>
        ${home?`<button data-remove="${esc(card.id)}" aria-label="${html('Remove')} ${title}">${closeIcon}</button>`:''}
      </div>`;
    }).join('') || `<div class="locus-empty-state">${html('No matches')}</div>`;
    grid.scrollTop=0;
  }
  function choose(next:PlaceTab){
    tab=next; rememberPlaceTab(next); show(''); showForm(false); search.value='';
    for(const id of tabs){
      const b=find('#tab-'+id);
      b.tabIndex=id===tab?0:-1;
      b.setAttribute('aria-selected',String(id===tab));
      b.setAttribute('aria-pressed',String(id===tab));
    }
    grid.setAttribute('aria-labelledby','tab-'+tab);
    cards=entries(catalog,tab);
    draw();
  }
  for(const [i,id] of tabs.entries()){
    const b=find('#tab-'+id);
    b.onclick=()=>choose(id);
    b.onkeydown=event=>{
      const next:Record<string,number>={ArrowLeft:(i+2)%3,ArrowRight:(i+1)%3,Home:0,End:2};
      if(!Object.hasOwn(next,event.key))return;
      event.preventDefault();
      const target=tabs[next[event.key]];
      choose(target);find('#tab-'+target).focus();
    };
  }
  search.oninput=draw;
  add.onclick=()=>{
    if(!form.hidden){showForm(false);return;}
    if(tab!=='scenes')choose('scenes');
    if(savedScenes(catalog).length>=sceneLimit){show('Remove a saved scene to make space.');return;}
    show('');showForm(true);
  };
  find('[data-cancel]').onclick=()=>{showForm(false);add.focus();};
  form.onsubmit=e=>{
    e.preventDefault();
    if(!name.value.trim()){name.focus();return;}
    if(addScene(catalog,name.value,engine.getState(),engine.captureCover())) {
      choose('scenes');grid.querySelector<HTMLButtonElement>('[data-scene-id^="saved-"]')?.focus();
    } else show('Could not save on this device.');
  };
  grid.onclick=e=>{
    const btn=(e.target as Element).closest('button');
    if(!btn)return;
    const remove=btn.dataset.remove;
    if(remove){
      if(!btn.classList.contains('confirm')){
        btn.classList.add('confirm');
        btn.textContent=t('Remove');
        btn.onblur=()=>{btn.classList.remove('confirm');btn.innerHTML=closeIcon;};
      }else if(removeScene(catalog,remove))choose('scenes');
      else show('Could not save on this device.');
      return;
    }
    const {roomId,viewId,sceneId}=btn.dataset;
    const item=cards.find(x=>x.id===sceneId)?.scene;
    close();
    if(item)void engine.selectScene(item);
    else if(roomId)void engine.selectRoom(roomId);
    else if(viewId)void engine.selectView(viewId);
  };
  choose(tab);
}
