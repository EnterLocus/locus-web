import { arrivalCover } from '../core/scenes';
import { placesPanel } from './PlacesPanel';
import { settingsPanel, updateSettings } from './SettingsPanel';
import { languageChoice, setLanguage, t, translateUI, escapeHtml, type Choice } from '../i18n';
export {escapeHtml} from '../i18n';
import type { TransferStatus } from '../core/ModelTransfers';
import { availableJourney } from '../core/journey';
import { skyPanel, updateSky } from './SkyPanel';
import type { AttributionItem, AttributionsData, CatalogData, RoomManifest, ViewManifest } from '../types/catalog';
import { cdnUrl } from '../core/assets';
import { serializeShareUrl, type ViewerSessionState } from '../core/state';
import { attachTouchPad, controlsPanel } from './Controls';
import type { LocusEngine } from '../engine/LocusEngine';

const noticesUrl = new URL('../../THIRD_PARTY_NOTICES.txt?no-inline',import.meta.url).href;

type ActivePanel = null | 'places' | 'settings' | 'seats' | 'atmosphere' | 'sky' | 'controls' | 'info';

const LICENSE_URLS: Record<string, { label: string; url: string }> = {
  'CC-BY-4.0': {
    label: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  'LicenseRef-EnterLocus-Example': {
    label: 'Locus Example License v1.1',
    url: 'https://enterlocus.com/asset-rights/#example-license',
  },
  'LicenseRef-EnterLocus-Web': {
    label: 'Locus Web edition',
    url: 'https://enterlocus.com/asset-rights/',
  },
  'Apache-2.0': {
    label: 'Apache-2.0',
    url: 'https://www.apache.org/licenses/LICENSE-2.0',
  },
};

const RIDE_ICON = `<svg class="ride-symbol" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.65" stroke-linecap="round">
        <rect x="5" y="2.5" width="14" height="16" rx="4"/><path d="m8 18-3 4m11-4 3 4m-14-11h14M12 3v8m-3 4h.1m5.9 0h.1M7 21h10"/>
      </svg>`;

const ICONS = {
  places: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
    <path d="M2.5 5.8 9 3l6 2.8L21.5 3v15.2L15 21l-6-2.8L2.5 21zM9 3v15.2M15 5.8V21"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round">
    <path d="m10 2-.6 2.2-2.2 1.2L5 5l-2.3 3.7 1.7 1.8v3l-1.7 1.8L5 19l2.2-.4 2.2 1.2L10 22h4l.6-2.2 2.2-1.2 2.2.4 2.3-3.7-1.7-1.8v-3l1.7-1.8L19 5l-2.2.4-2.2-1.2L14 2z"/><circle cx="12" cy="12" r="3.3"/></svg>`,
  seat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 13V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v7"/><path d="M5 13h14v4a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-4Z"/><path d="M7 19v2m10-2v2"/></svg>`,
  light: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>`,
  soundOn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>`,
  soundOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m22 9-6 6m0-6 6 6"/></svg>`,
  share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg>`,
  fullscreen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`,
  vr: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="10" rx="3"/><path d="M9.5 17 11 14h2l1.5 3"/><circle cx="8" cy="12" r="1.5"/><circle cx="16" cy="12" r="1.5"/></svg>`,
  info: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4m0-4h.01"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  external: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5V12A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M9.5 2.5h4v4"/><path d="M7.5 8.5 13.5 2.5"/></svg>`,
};

export function formatHour(hour: number): string {
  const totalMinutes = Math.round((((hour % 24) + 24) % 24) * 60) % (24 * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function safeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeUrlForCompare(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}${u.hash}`;
  } catch {
    return url.replace(/\/+$/, '');
  }
}

export function resolveLicenseInfo(
  licenseId: string,
  provenanceLicense?: AttributionItem['provenanceLicense'],
): { label: string; url: string | null } {
  const known = LICENSE_URLS[licenseId];
  if (known) {
    return {
      label: known.label,
      url:
        licenseId === 'CC-BY-4.0'
          ? safeExternalUrl(provenanceLicense?.url) ?? known.url
          : known.url,
    };
  }
  return {
    label: provenanceLicense?.name || licenseId,
    url: safeExternalUrl(provenanceLicense?.url),
  };
}

export function collectCreditLinks(
  attr: AttributionItem | undefined,
  primaryLicenseUrl: string | null,
): Array<{ label: string; url: string }> {
  if (!attr) return [];
  const links: Array<{ label: string; url: string }> = [];
  const seen = new Set<string>();
  if (primaryLicenseUrl) seen.add(normalizeUrlForCompare(primaryLicenseUrl));

  const add = (label: string, rawUrl?: string | null) => {
    const url = safeExternalUrl(rawUrl);
    if (!url) return;
    const key = normalizeUrlForCompare(url);
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ label, url });
  };

  if (attr.galleryPageURL) {
    add('Locus Gallery', attr.galleryPageURL);
  }
  if (attr.sourcePageURL) {
    add('Source', attr.sourcePageURL);
  }
  if (attr.thirdPartyNotices?.length) {
    for (const notice of attr.thirdPartyNotices) {
      add(notice.label || 'Third-Party Notice', notice.noticeURL || notice.url);
      add(notice.license || 'License', notice.licenseURL);
    }
  }
  if (attr.provenanceLicense?.url) {
    add(attr.provenanceLicense.identifier || attr.provenanceLicense.name || 'License', attr.provenanceLicense.url);
  }
  if (attr.provenanceRights?.url) {
    let label = 'Rights';
    try {
      const host = new URL(attr.provenanceRights.url).hostname.replace(/^www\./, '');
      if (host.includes('nasa.gov')) label = 'NASA Media Guidelines';
      else if (host.includes('esawebb.org')) label = 'ESA/Webb Copyright';
      else if (host.includes('polyhaven.com')) label = 'Poly Haven License';
      else if (host.includes('enterlocus.com')) label = 'Asset Rights';
    } catch {
      label = 'Rights';
    }
    // The general rights landing page is redundant with a specific license on it.
    const rights = safeExternalUrl(attr.provenanceRights.url);
    if (rights && !primaryLicenseUrl?.startsWith(rights + '#')) add(label, rights);
  }

  return links;
}

export function linkifyText(raw: string): string {
  const escaped = escapeHtml(raw);
  return escaped.replace(/https?:\/\/[^\s<>"']+/g, (match) => {
    let url = match;
    let suffix = '';
    while (/[.,;:)!?]$/.test(url)) {
      suffix = url.slice(-1) + suffix;
      url = url.slice(0, -1);
    }
    const safe = safeExternalUrl(url);
    if (!safe) return match;
    return `<a class="locus-inline-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>${suffix}`;
  });
}

function surveyCredits(sky: AttributionsData['sharedSky']): string {
  if (!sky) return '';
  const link = (title: string, url: string) => {
    const safe = safeExternalUrl(url);
    return safe ? `<a class="locus-inline-link" href="${escapeHtml(safe)}" target="_blank"
      rel="noopener noreferrer">${escapeHtml(title)}</a>` : escapeHtml(title);
  };
  return `<div class="locus-credit-card" data-sky-credits>
    <div class="locus-credit-head">
      <span class="locus-section-label">Sky maps</span>
      ${link('NASA media guidelines',sky.rightsURL)}
    </div>
    <div class="locus-credit-line">${escapeHtml(sky.credit)}</div>
    ${sky.sources.map(s=>`<div class="locus-credit-line">${link(s.label,s.url)} · ${escapeHtml(s.data)}</div>`).join('')}
    <details class="locus-credit-notes"><summary>Changes</summary>${escapeHtml(sky.changes)}</details>
  </div>`;
}

export class ViewerUI {
  private root: HTMLElement;
  private catalog: CatalogData;
  private attributions: AttributionsData | null = null;
  private engine: LocusEngine;

  private activePanel: ActivePanel = null;
  private renderedPanelKey: string | null = null;
  private xrSupported = false;
  private xrActive = false;
  private hudIdleTimer: number | null = null;
  private toastTimer: number | null = null;
  private sharePulseTimer: number | null = null;
  private placesHintTimer: number | null = null;
  private placesHintHideTimer: number | null = null;
  private placesHintScheduled = false;
  private soundPillDismissed = false;
  private hudPinned = false;
  private lastTriggerBtn: HTMLButtonElement | null = null;

  private hudEl: HTMLElement;
  private titleRoomEl: HTMLElement;
  private titleViewEl: HTMLElement;
  private soundPillBtn: HTMLButtonElement;
  private placesHintBtn: HTMLButtonElement;
  private panelBackdropEl: HTMLElement;
  private panelEl: HTMLElement;
  private loadingEl: HTMLElement;
  private loadingTextEl: HTMLElement;
  private loadingDetailEl: HTMLElement;
  private loadingPairEl: HTMLElement;
  private loadingBar: HTMLProgressElement;
  private retryOverlayEl: HTMLElement;
  private retryMsgEl: HTMLElement;
  private toastEl: HTMLElement;
  private soundBtn: HTMLButtonElement;
  private shareBtn: HTMLButtonElement;
  private fullscreenBtn: HTMLButtonElement;
  private vrBtn: HTMLButtonElement;
  private infoBtn: HTMLButtonElement;
  private panelTriggers = new Map<string, HTMLButtonElement>();

  constructor(container: HTMLElement, catalog: CatalogData, engine: LocusEngine) {
    this.root = container;
    this.catalog = catalog;
    this.engine = engine;

    this.hudEl = document.createElement('div');
    this.hudEl.className = 'locus-hud';
    this.hudEl.innerHTML = `
      <header class="locus-topbar">
        <button class="locus-brand-btn" data-action="brand" title="About Locus" aria-label="About Locus" aria-expanded="false" aria-controls="locus-drawer-panel">
          <img class="locus-brand-icon" src="/app-icon.png" alt="" width="24" height="24" decoding="async" />
          <span class="locus-brand-name">Locus</span>
        </button>
        <div class="locus-title-pill" role="status" aria-live="polite">
          <span class="locus-title-room"></span>
          <span class="locus-title-dot" aria-hidden="true">·</span>
          <span class="locus-title-view"></span>
        </div>
        <button class="locus-icon-btn help-btn" data-panel="controls" title="Controls" aria-label="Controls" aria-expanded="false" aria-controls="locus-drawer-panel">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 8a4 4 0 1 1 6 3.47c-1.7.95-2 1.5-2 3.03M12 19h.01"/></svg>
        </button>
        <button class="locus-icon-btn" data-panel="settings" title="Settings" aria-label="Settings" aria-expanded="false" aria-controls="locus-drawer-panel">${ICONS.gear}</button>
        <button class="locus-icon-btn locus-info-btn" data-action="info" title="About Locus" aria-label="About Locus"  aria-expanded="false" aria-controls="locus-drawer-panel">
          ${ICONS.info}
        </button>
      </header>

      <button class="room-return" data-room-return hidden>Show room</button>
      <button class="sound-pill" type="button" data-action="sound-pill" hidden>${ICONS.soundOn}<span>Sound on</span></button>
      <button class="move-hint" type="button" data-hint><kbd>WASD</kbd> Move <i></i> Drag to look <i></i> <kbd>?</kbd> Controls</button>
      <button class="places-hint" type="button" data-action="places-hint" hidden>Explore 17 scenes</button>
      <nav class="locus-dock" aria-label="Space controls">
        <button class="locus-dock-btn" data-panel="places" aria-label="Places" aria-expanded="false" aria-controls="locus-drawer-panel">
          ${ICONS.places}<span>Places</span>
        </button>
        <button class="locus-dock-btn" data-panel="seats" aria-label="Switch Seat" aria-expanded="false" aria-controls="locus-drawer-panel">
          ${ICONS.seat}<span class="locus-seat-label">Seat</span>
        </button>
        <button class="locus-dock-btn" data-panel="atmosphere" aria-label="Room lights" aria-expanded="false" aria-controls="locus-drawer-panel">
          ${ICONS.light}<span>Light</span>
        </button>
        <button class="locus-dock-btn" data-panel="sky" title="Sky &amp; weather (K)" aria-label="Sky &amp; weather" aria-expanded="false" aria-controls="locus-drawer-panel">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 19.5a4 4 0 0 1-.2-8 5.4 5.4 0 0 1 10.55.88 3.61 3.61 0 1 1 .25 7.12zM4.5 10A4.6 4.6 0 0 1 12 6M8 2v1M3 4l.9 1M1 9h1"/></svg>${RIDE_ICON}<span>Sky</span>
        </button>
        <div class="locus-dock-divider" aria-hidden="true"></div>
        <button class="locus-dock-btn locus-dock-compact is-muted" data-action="sound" title="Sound on" aria-label="Sound" aria-pressed="false">
          ${ICONS.soundOff}
        </button>
        <button class="locus-dock-btn locus-dock-compact" data-action="share" title="Copy Share Link" aria-label="Copy Share Link">
          ${ICONS.share}
        </button>
        <button class="locus-dock-btn locus-dock-compact" data-action="fullscreen" title="Fullscreen" aria-label="Toggle Fullscreen" aria-pressed="false">
          ${ICONS.fullscreen}
        </button>
        <button class="locus-dock-btn locus-vr-btn" data-action="vr" title="Enter VR (WebXR)" aria-label="Enter VR" aria-pressed="false">
          ${ICONS.vr}<span>VR</span>
        </button>
      </nav>
    `;

    this.panelBackdropEl = document.createElement('div');
    this.panelBackdropEl.className = 'locus-panel-backdrop';
    this.panelBackdropEl.setAttribute('aria-hidden', 'true');
    this.panelEl = document.createElement('section');
    this.panelEl.id = 'locus-drawer-panel';
    this.panelEl.className = 'locus-panel';
    this.panelEl.setAttribute('role', 'dialog');
    this.panelEl.setAttribute('aria-modal', 'false');
    this.panelEl.setAttribute('aria-labelledby', 'locus-panel-title');
    this.panelBackdropEl.appendChild(this.panelEl);

    this.loadingEl = document.createElement('div');
    this.loadingEl.className = 'locus-loading';
    this.loadingEl.setAttribute('role', 'status');
    this.loadingEl.setAttribute('aria-live', 'polite');
    this.loadingEl.innerHTML = `
      <div class="locus-loading-brand" aria-hidden="true">
        <img src="/app-icon.png" alt="" width="34" height="34" decoding="async" />
        <span>Locus</span>
      </div>
      <div class="locus-loading-pair"></div>
      <div class="locus-loading-meta">
        <span class="locus-loading-text">Loading space…</span>
        <span class="locus-loading-detail" aria-live="off"></span>
      </div>
      <progress aria-label="Model download" max="100"></progress>`;
    this.loadingDetailEl = this.loadingEl.querySelector('.locus-loading-detail')!;
    this.loadingBar = this.loadingEl.querySelector('progress')!;
    this.loadingPairEl = this.loadingEl.querySelector('.locus-loading-pair')!;

    this.retryOverlayEl = document.createElement('div');
    this.retryOverlayEl.className = 'locus-retry-overlay';
    this.retryOverlayEl.setAttribute('role', 'alert');
    this.retryOverlayEl.innerHTML = `
      <div class="locus-retry-card">
        <p class="locus-retry-msg"></p>
        <button class="locus-retry-btn" data-action="retry-load">Retry</button>
      </div>
    `;

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'locus-toast';
    this.toastEl.setAttribute('role', 'status');
    this.toastEl.setAttribute('aria-live', 'polite');

    this.root.appendChild(this.hudEl);
    this.root.appendChild(this.panelBackdropEl);
    this.root.appendChild(this.loadingEl);
    this.root.appendChild(this.retryOverlayEl);
    this.root.appendChild(this.toastEl);
    // Place confirmations below the actual localized title. On narrow
    // phones, two names can occupy four lines and change on rotation.
    const header = this.hudEl.querySelector<HTMLElement>('.locus-topbar')!;
    const fitHeader = () => {
      this.root.style.setProperty('--title-bottom', Math.ceil(header.offsetTop + header.offsetHeight) + 'px');
    };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitHeader).observe(header);
    fitHeader();

    this.hudEl.querySelector('[data-room-return]')?.addEventListener('click', () => this.engine.setVista(false));
    this.titleRoomEl = this.hudEl.querySelector('.locus-title-room')!;
    this.titleViewEl = this.hudEl.querySelector('.locus-title-view')!;
    this.soundPillBtn = this.hudEl.querySelector('[data-action="sound-pill"]')!;
    this.placesHintBtn = this.hudEl.querySelector('[data-action="places-hint"]')!;
    this.soundPillBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.soundPillDismissed = true;
      this.soundPillBtn.hidden = true;
      if (!this.engine.soundRunning) this.toggleSound();
    });
    this.placesHintBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dismissPlacesHint();
      this.panelTriggers.get('places')?.click();
    });
    this.loadingTextEl = this.loadingEl.querySelector('.locus-loading-text')!;
    this.retryMsgEl = this.retryOverlayEl.querySelector('.locus-retry-msg')!;
    this.retryOverlayEl.querySelector('[data-action="retry-load"]')?.addEventListener('click', () => {
      void this.engine.retryInitialLoad();
    });
    this.soundBtn = this.hudEl.querySelector('[data-action="sound"]')!;
    this.shareBtn = this.hudEl.querySelector('[data-action="share"]')!;
    this.fullscreenBtn = this.hudEl.querySelector('[data-action="fullscreen"]')!;
    this.vrBtn = this.hudEl.querySelector('[data-action="vr"]')!;
    this.infoBtn = this.hudEl.querySelector('[data-action="info"]')!;

    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-panel]').forEach((btn) => {
      const key = btn.dataset.panel!;
      this.panelTriggers.set(key, btn);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.lastTriggerBtn = btn;
        this.togglePanel(key as ActivePanel);
      });
    });

    attachTouchPad(this.hudEl, this.engine);
    this.hudEl.querySelector('[data-hint]')!.addEventListener('click', () => this.panelTriggers.get('controls')?.click());
    this.panelTriggers.set('info', this.infoBtn);
    this.infoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.lastTriggerBtn = this.infoBtn;
      this.togglePanel('info');
    });
    const brandBtn = this.hudEl.querySelector<HTMLButtonElement>('[data-action="brand"]');
    brandBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.lastTriggerBtn = brandBtn;
      this.togglePanel('info');
    });

    this.soundBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSound();
    });

    this.shareBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await this.handleShare();
    });

    this.fullscreenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    document.addEventListener('fullscreenchange', () => {
      const isFs = Boolean(document.fullscreenElement);
      this.fullscreenBtn.setAttribute('aria-pressed', String(isFs));
      this.fullscreenBtn.classList.toggle('is-active', isFs);
    });

    this.vrBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (this.xrActive) {
        void this.engine.exitVR();
      } else if (typeof navigator.xr?.requestSession === 'function') {
        if (this.vrBtn.hasAttribute('aria-busy')) return;
        this.vrBtn.setAttribute('aria-busy','true');
        // Cold OpenXR startup can take several seconds. Let immediate
        // entries complete without flashing an extra message.
        const connecting = t('Connecting to VR…');
        const timer = window.setTimeout(() => this.showToast(connecting, 0), 650);
        try { await this.engine.enterVR(); }
        finally {
          this.vrBtn.removeAttribute('aria-busy');
          window.clearTimeout(timer);
          if (this.toastEl.textContent === connecting) this.toastEl.classList.remove('is-visible');
        }
      } else {
        this.showToast('Open this page in a browser with WebXR support.');
      }
    });

    this.panelBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.panelBackdropEl) {
        this.closePanel();
      }
    });

    this.panelBackdropEl.inert=true;
    translateUI(this.hudEl);
    translateUI(this.retryOverlayEl);
    translateUI(this.loadingEl);
    window.addEventListener('languagechange',()=>{
      if(languageChoice==='system')this.chooseLanguage('system');
    });
    this.engine.music.addEventListener('change',()=>this.syncState(this.engine.getState()));
    this.engine.onPlaybackChange(()=>this.syncSpeaker());
    this.bindAutoFadeAndShortcuts();
    this.syncXRSupport(false, false);
  }

  private chooseLanguage(choice:Choice) {
    setLanguage(choice);
    translateUI(this.hudEl);
    translateUI(this.retryOverlayEl);
    this.renderedPanelKey=null;
    this.engine.notifyLanguageChange();
    this.syncState(this.engine.getState());
    this.syncXRSupport(this.xrSupported,this.xrActive);
    if(this.activePanel==='settings')this.panelEl.querySelector<HTMLElement>('[data-language]')?.focus();
  }

  private async handleShare(): Promise<void> {
    const url = serializeShareUrl(this.engine.getState(), window.location.href);
    try {
      window.history.replaceState(null, '', url);
    } catch {
      // Ignore history restrictions in sandboxed iframes
    }

    this.shareBtn.classList.add('is-active');
    if (this.sharePulseTimer !== null) window.clearTimeout(this.sharePulseTimer);
    this.sharePulseTimer = window.setTimeout(() => {
      this.shareBtn.classList.remove('is-active');
    }, 1200);

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(url);
        this.showToast('Share link copied');
        return;
      }
    } catch {
      // Clipboard blocked or insecure origin; URL was already updated above
    }
    this.showToast('URL updated for sharing');
  }

  public setAttributions(data: AttributionsData | null): void {
    this.attributions = data;
    if (this.activePanel === 'info') {
      this.renderedPanelKey = null;
      this.renderPanel();
    }
  }

  public syncTime(state: ViewerSessionState): void {
    if (this.activePanel === 'sky') updateSky(this.panelEl, this.engine, state, formatHour(state.sunHour ?? 0), true);
    if (this.activePanel === 'atmosphere') this.updateActivePanelInPlace(state);
  }

  private toggleSound(): void {
    this.soundPillDismissed = true;
    this.soundPillBtn.hidden = true;
    const next = !this.engine.soundRunning;
    this.engine.setSoundEnabled(next);
    if (!next) return this.showToast('Sound muted');
    const {vista} = this.engine.getState();
    const music = !vista && this.engine.music.hasTrack;
    this.showToast(music || this.engine.hasAmbientSound() ? 'Sound enabled' : 'Sound on · No ambient track here');
  }

  private syncSpeaker(): void {
    const on = this.engine.soundRunning;
    this.soundBtn.classList.toggle('is-muted', !on);
    this.soundBtn.setAttribute('aria-pressed',String(on));
    this.soundBtn.title = t(on ? 'Mute' : 'Sound on');
    this.soundBtn.innerHTML = on ? ICONS.soundOn : ICONS.soundOff;
    if (on) this.soundPillDismissed = true;
    const showPill =
      !on &&
      !this.soundPillDismissed &&
      this.engine.soundNeedsExplicitUnlock &&
      !this.xrActive &&
      !this.hudEl.classList.contains('is-arriving');
    this.soundPillBtn.hidden = !showPill;
  }

  private dismissPlacesHint(): void {
    if (this.placesHintTimer !== null) { window.clearTimeout(this.placesHintTimer); this.placesHintTimer = null; }
    if (this.placesHintHideTimer !== null) { window.clearTimeout(this.placesHintHideTimer); this.placesHintHideTimer = null; }
    this.placesHintBtn.hidden = true;
    try { sessionStorage.setItem('locus-web.places-hint.v1', '1'); } catch { /* ignore */ }
  }

  private schedulePlacesHint(): void {
    if (this.placesHintScheduled) return;
    this.placesHintScheduled = true;
    try {
      if (sessionStorage.getItem('locus-web.places-hint.v1')) return;
    } catch { /* ignore */ }
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(any-pointer: coarse)').matches;
    const delayMs = coarse ? 4500 : 8500;
    this.placesHintTimer = window.setTimeout(() => {
      this.placesHintTimer = null;
      if (this.activePanel || this.xrActive || this.hudEl.classList.contains('is-arriving')) return;
      this.placesHintBtn.hidden = false;
      this.placesHintHideTimer = window.setTimeout(() => this.dismissPlacesHint(), 6500);
    }, delayMs);
  }

  public syncState(state: ViewerSessionState): void {
    this.wakeHud();
    const room = this.catalog.rooms.find((r) => r.id === state.roomId);
    const view = this.catalog.views.find((v) => v.id === state.viewId);

    this.hudEl.querySelector<HTMLElement>('[data-room-return]')!.hidden = !state.vista;
    this.hudEl.classList.toggle('view-only',state.vista);
    const trip = !!state.journey;
    const controls = this.panelTriggers.get('sky')!;
    {
      controls.classList.toggle('is-trip',trip);
      const label = t(state.disc ? 'Accretion disc' : trip ? 'Journey & weather' : 'Sky & weather');
      controls.title = label+' (K)';
      controls.setAttribute('aria-label',label);
      controls.querySelector('span')!.textContent = t(trip ? 'Ride' : 'Sky');
    }
    this.titleRoomEl.textContent = t(room?.title ?? '');
    this.titleViewEl.textContent = t(view?.title ?? '');
    this.hudEl.classList.toggle('is-flying', state.flying);
    if (state.position) this.hudEl.classList.add('has-moved');

    this.syncSpeaker();

    if (this.activePanel) {
      const expectedKey = this.computePanelKey(this.activePanel, state);
      if (this.renderedPanelKey === expectedKey) {
        this.updateActivePanelInPlace(state);
      } else {
        this.renderPanel();
      }
    }
  }

  public setLoading(loading: boolean, label?: string, preview?: [RoomManifest, ViewManifest]): void {
    this.loadingEl.classList.toggle('is-visible', loading);
    this.loadingEl.setAttribute('aria-hidden', String(!loading));
    if (loading) {
      this.toastEl.classList.remove('is-visible');
      this.loadingEl.classList.toggle('is-arrival', !!preview);
      this.loadingPairEl.replaceChildren();
      if (preview) {
        const [room,view]=preview;
        const hero=arrivalCover(room.id,view.id,location.search) ??
          (view.thumbnailUrl ? cdnUrl(view.thumbnailUrl) : '');
        if (hero) {
          const photo=new Image();
          photo.alt='';photo.fetchPriority='high';photo.src=hero;
          photo.onerror=()=>photo.remove();
          this.loadingPairEl.append(photo);
        }
        this.loadingPairEl.insertAdjacentHTML('beforeend', `
          <div class="arrival-copy">
            <h1>Locus</h1>
            <p>${escapeHtml(t('Pick a room. Pick what’s outside.'))}</p>
          </div>`);
      }
      this.loadingTextEl.textContent = label ? label.split(' · ').map(t).join(' · ') : t('Loading space…');
      this.loadingDetailEl.textContent=t('Loading…');
      this.loadingBar.removeAttribute('value');
    }
    this.loadingEl.inert=!loading;
    const waiting = (loading && !!preview) || this.retryOverlayEl.classList.contains('is-visible');
    this.hudEl.classList.toggle('is-arriving', waiting);
    if (!waiting) {
      this.wakeHud();
      this.syncSpeaker();
      this.schedulePlacesHint();
    } else {
      this.soundPillBtn.hidden = true;
    }
  }

  public setTransfer({ loaded, total, assembling }: TransferStatus): void {
    this.loadingDetailEl.textContent = assembling ? t('Preparing…')
      : total ? `${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB` : t('Loading…');
    if (assembling || !total) this.loadingBar.removeAttribute('value');
    else this.loadingBar.value = Math.floor(100 * loaded / total);
  }

  public setInitialLoadError(message: string | null): void {
    this.retryOverlayEl.classList.toggle('is-visible', Boolean(message));
    this.retryOverlayEl.inert = !message;
    if (message) {
      this.retryMsgEl.textContent = message;
      this.retryOverlayEl.querySelector<HTMLButtonElement>('[data-action="retry-load"]')!.focus({preventScroll:true});
    }
  }

  public syncXRSupport(supported: boolean, active: boolean): void {
    this.xrSupported = supported;
    this.xrActive = active;
    const available = supported || (this.engine.desktopXR && 'xr' in navigator);
    this.vrBtn.classList.toggle('is-available', available);
    this.vrBtn.classList.toggle('is-active', active);
    this.vrBtn.setAttribute('aria-pressed', String(active));
    this.vrBtn.title = active
      ? 'Exit VR'
      : available
        ? 'Enter VR (WebXR)'
        : 'WebXR headset not detected';
    const label = this.vrBtn.querySelector('span');
    this.vrBtn.title=t(this.vrBtn.title);
    this.vrBtn.setAttribute('aria-label', t(active ? 'Exit VR' : 'Enter VR'));
    if (label) label.textContent = active ? t('Exit VR') : 'VR';
    if (active && this.activePanel) this.closePanel();
    this.hudEl.classList.toggle('is-xr-hidden', active);
  }

  public showToast(message: string, duration = message.length > 44 ? 4400 : 2200): void {
    this.toastEl.textContent = t(message);
    this.toastEl.classList.add('is-visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = duration ? window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, duration) : null;
  }

  public togglePanel(panel: ActivePanel): void {
    if (panel === 'places') this.dismissPlacesHint();
    if (this.activePanel === panel) {
      this.closePanel();
      return;
    }
    // Pinned drawers carry their own title. Retire any hint for the
    // previous surface before it can cover a short landscape drawer.
    this.toastEl.classList.remove('is-visible');
    this.engine.navigation.block(true);
    this.hudEl.classList.add('panel-open');
    this.activePanel = panel;
    this.renderedPanelKey = null;
    this.hudPinned = true;
    this.wakeHud();
    this.panelTriggers.forEach((btn, key) => {
      const open = key === panel;
      btn.classList.toggle('is-active', open);
      btn.setAttribute('aria-expanded', String(open));
    });
    this.renderPanel();
    this.panelBackdropEl.inert=false;
    this.panelBackdropEl.classList.add('is-open');
    this.panelBackdropEl.setAttribute('aria-hidden', 'false');
  }

  public closePanel(restoreFocus = false): void {
    const focusInside = this.panelEl.contains(document.activeElement);
    this.engine.navigation.block(false);
    this.hudEl.classList.remove('panel-open');
    this.activePanel = null;
    this.renderedPanelKey = null;
    this.hudPinned = false;
    this.panelTriggers.forEach((btn) => {
      btn.classList.remove('is-active');
      btn.setAttribute('aria-expanded', 'false');
    });
    this.panelBackdropEl.inert=true;
    this.panelBackdropEl.classList.remove('is-open');
    this.panelBackdropEl.setAttribute('aria-hidden', 'true');
    if (restoreFocus && focusInside) {
      this.lastTriggerBtn?.focus();
    }
    this.scheduleHudFade();
  }

  private computePanelKey(panel: ActivePanel, state: ViewerSessionState): string {
    return `${panel}:${state.roomId}:${state.viewId}`;
  }

  private updateActivePanelInPlace(state: ViewerSessionState): void {
    if (this.activePanel === 'sky') {
      updateSky(this.panelEl, this.engine, state, formatHour(state.sunHour ?? 0));
    } else if (this.activePanel === 'settings') {
      updateSettings(this.panelEl,this.engine,state);
    } else if (this.activePanel === 'seats') {
      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-seat-id]').forEach((btn) => {
        const selected = btn.dataset.seatId === state.seatId;
        btn.classList.toggle('is-selected', selected);
        btn.setAttribute('aria-pressed', String(selected));
      });
    } else if (this.activePanel === 'atmosphere') {
      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-light-mode]').forEach(b=>{
        b.setAttribute('aria-pressed',String(b.dataset.lightMode===state.lightMode));
      });
      const phase=this.panelEl.querySelector<HTMLElement>('[data-light-phase]');
      if(phase){
        phase.textContent=t(state.lightsOn?'On':'Off');
        phase.classList.toggle('lit',state.lightsOn);
        phase.hidden=state.lightMode!=='auto';
      }
      const lightsDetail = this.panelEl.querySelector<HTMLElement>('[data-lights-detail]');
      if (lightsDetail) {
        lightsDetail.hidden = !state.lightsOn;
      }

      const evSlider = this.panelEl.querySelector<HTMLInputElement>('[data-ev-slider]');
      const evReadout = this.panelEl.querySelector<HTMLElement>('[data-ev-readout]');
      if (evSlider && Math.abs(Number(evSlider.value) - state.roomEV) > 0.01) {
        evSlider.value = state.roomEV.toFixed(1);
      }
      if (evReadout) {
        evReadout.textContent = `${state.roomEV >= 0 ? '+' : ''}${state.roomEV.toFixed(1)} EV`;
      }

      const disabledSet = new Set(state.disabledLuminaires);
      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-lum-id]').forEach((btn) => {
        const on = !disabledSet.has(btn.dataset.lumId!);
        btn.classList.toggle('is-selected', on);
        btn.setAttribute('aria-pressed', String(on));
      });

      const room = this.catalog.rooms.find((r) => r.id === state.roomId);
      if (room) {
        this.panelEl.querySelectorAll<HTMLElement>('[data-clearance]').forEach(el => {
          el.hidden = this.engine.blockedOpening !== el.dataset.clearance;
        });
        this.panelEl.querySelectorAll<HTMLButtonElement>('[data-ctrl-id]').forEach((btn) => {
          const ctrlId = btn.dataset.ctrlId!;
          const ctrl = room.interactiveStates.find((c) => c.id === ctrlId);
          const cur = state.interactiveStates[ctrlId] ?? ctrl?.defaultStateID;
          const selected = btn.dataset.stateId === cur;
          btn.classList.toggle('is-selected', selected);
          btn.setAttribute('aria-pressed', String(selected));
        });
      }

    }
  }

  private startRide(): void {
    const pair = availableJourney(this.catalog);
    if (!pair) return;
    const s = this.engine.getState();
    if (this.activePanel) this.closePanel();
    if (s.journey && s.roomId === pair.room.id) {
      this.panelTriggers.get('sky')?.click();
      return;
    }
    this.engine.unlockAudio();
    void this.engine.boardJourney().then(() => {
      if (!this.activePanel && this.engine.getState().journey) this.showToast('Open Ride to adjust speed');
    });
  }

  private renderPanel(): void {
    const state = this.engine.getState();
    const room = this.catalog.rooms.find((r) => r.id === state.roomId) ?? this.catalog.rooms[0];
    const view = this.catalog.views.find((v) => v.id === state.viewId) ?? this.catalog.views[0];

    this.panelEl.dataset.kind = this.activePanel ?? '';
    this.renderedPanelKey = this.computePanelKey(this.activePanel, state);

    if (this.activePanel === 'sky') {
      skyPanel(this.panelEl, this.engine, this.catalog, view, ICONS.close, () => this.closePanel());
      updateSky(this.panelEl, this.engine, state, formatHour(state.sunHour ?? 0));
    } else if (this.activePanel === 'controls') {
      controlsPanel(this.panelEl, this.engine, ICONS.close, () => {
        this.togglePanel('settings');
        const selected=this.panelEl.querySelector<HTMLButtonElement>('[data-glide=motion][aria-pressed=true]');
        selected?.focus({preventScroll:true});
        selected?.closest('section')?.scrollIntoView({block:'nearest'});
      });
    } else if (this.activePanel==='places') {
      placesPanel(this.panelEl,this.engine,this.catalog,ICONS.close,()=>this.closePanel());
    } else if (this.activePanel==='settings') {
      settingsPanel(this.panelEl,this.engine,ICONS.close,choice=>this.chooseLanguage(choice));
    } else if (this.activePanel === 'seats' && room) {
      const groupedIds = new Set<string>();
      const sections: string[] = [];

      for (const grp of room.seatGroups) {
        const items = grp.seatIDs
          .map((sid) => room.seats.find((s) => s.id === sid))
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
        if (!items.length) continue;
        items.forEach((s) => groupedIds.add(s.id));
        sections.push(`
          <div class="locus-seat-group">
            <div class="locus-section-label">${escapeHtml(grp.title)}</div>
            <div class="locus-pill-list">
              ${items
                .map((s) => {
                  const selected = s.id === state.seatId;
                  return `<button class="locus-choice-pill${selected ? ' is-selected' : ''}" data-seat-id="${escapeHtml(s.id)}" aria-pressed="${selected}">${escapeHtml(s.title)}</button>`;
                })
                .join('')}
            </div>
          </div>
        `);
      }

      const ungrouped = room.seats.filter((s) => !groupedIds.has(s.id));
      if (ungrouped.length) {
        sections.push(`
          <div class="locus-seat-group">
            ${sections.length ? `<div class="locus-section-label">Seats</div>` : ''}
            <div class="locus-pill-list">
              ${ungrouped
                .map((s) => {
                  const selected = s.id === state.seatId;
                  return `<button class="locus-choice-pill${selected ? ' is-selected' : ''}" data-seat-id="${escapeHtml(s.id)}" aria-pressed="${selected}">${escapeHtml(s.title)}</button>`;
                })
                .join('')}
            </div>
          </div>
        `);
      }

      this.panelEl.innerHTML = `
        <div class="locus-panel-head">
          <h2 id="locus-panel-title">Seat</h2>
          <button class="locus-close-btn" aria-label="Close">${ICONS.close}</button>
        </div>
        <div class="locus-panel-body">${sections.join('')}</div>
      `;
      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-seat-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.engine.selectSeat(btn.dataset.seatId!);
        });
      });
    } else if (this.activePanel === 'atmosphere' && room && view) {
      const hasLuminaires = room.lighting.luminaireGroups.length > 0;
      const disabledSet = new Set(state.disabledLuminaires);
      // The lamp circuit can be separate from a flame with the very
      // same title. Its button must only promise control of the light.
      const fireLabels = new Set(room.interactiveStates
        .filter(control => control.kind === 'fire')
        .map(control => control.displayName));
      const lightsBlock = hasLuminaires
        ? `
          <div class="locus-control-block">
            <div class="locus-control-row">
              <span class="locus-control-label">Room lights</span>
              <span data-light-phase></span>
            </div>
            <div class="sky-switch" role="group" aria-label="Room lights">
              <button data-light-mode="auto">Auto</button>
              <button data-light-mode="on">On</button><button data-light-mode="off">Off</button>
            </div>
            <div class="locus-lights-detail" data-lights-detail${state.lightsOn ? '' : ' hidden'}>
              <div class="locus-control-row locus-sub-row">
                <span class="locus-control-label">Brightness</span>
                <span class="locus-control-value" data-ev-readout>${state.roomEV >= 0 ? '+' : ''}${state.roomEV.toFixed(1)} EV</span>
              </div>
              <input class="locus-slider" type="range" min="-3" max="2.5" step="0.1" value="${state.roomEV.toFixed(1)}" aria-label="Room Lights Brightness" data-ev-slider />
              <div class="locus-pill-list locus-lum-list">
                ${room.lighting.luminaireGroups
                  .map((g) => {
                    const on = !disabledSet.has(g.id);
                    const title = fireLabels.has(g.displayName)
                      ? fireLabels.size === 1 ? 'Hearth light' : g.displayName + ' lighting'
                      : g.displayName;
                    return `<button class="locus-choice-pill${on ? ' is-selected' : ''}" data-lum-id="${escapeHtml(g.id)}" aria-pressed="${on}">${escapeHtml(title)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        `
        : '';

      const interactiveBlocks = room.interactiveStates
        .map((ctrl) => {
          const cur = state.interactiveStates[ctrl.id] ?? ctrl.defaultStateID;
          return `
            <div class="locus-control-block">
              <div class="locus-section-label">${escapeHtml(ctrl.displayName)}</div>
              <div role="status" data-clearance="${escapeHtml(ctrl.id)}" ${this.engine.blockedOpening === ctrl.id ? '' : 'hidden'}>${escapeHtml(t('Move clear to continue'))}</div>
              <div class="locus-pill-list">
                ${ctrl.states
                  .map((st) => {
                    const selected = st.id === cur;
                    return `<button class="locus-choice-pill${selected ? ' is-selected' : ''}" data-ctrl-id="${escapeHtml(ctrl.id)}" data-state-id="${escapeHtml(st.id)}" aria-pressed="${selected}">${escapeHtml(st.displayName)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          `;
        })
        .join('');

      this.panelEl.innerHTML = `
        <div class="locus-panel-head">
          <h2 id="locus-panel-title">${escapeHtml(t(room.title))}</h2>
          <button class="locus-close-btn" aria-label="Close">${ICONS.close}</button>
        </div>
        <div class="locus-panel-body">
          ${lightsBlock}
          ${interactiveBlocks}
        </div>
      `;
      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-light-mode]').forEach(b=>{
        b.onclick=()=>this.engine.setLightMode(b.dataset.lightMode as ViewerSessionState['lightMode']);
      });
      this.updateActivePanelInPlace(state);
      const evSlider = this.panelEl.querySelector<HTMLInputElement>('[data-ev-slider]');
      const evReadout = this.panelEl.querySelector<HTMLElement>('[data-ev-readout]');
      evSlider?.addEventListener('input', () => {
        const v = Number(evSlider.value);
        if (evReadout) evReadout.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(1)} EV`;
        this.engine.setRoomEV(v);
      });

      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-lum-id]').forEach((btn) => {
        btn.addEventListener('click', () => this.engine.toggleLuminaire(btn.dataset.lumId!));
      });

      this.panelEl.querySelectorAll<HTMLButtonElement>('[data-ctrl-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.engine.setInteractiveState(btn.dataset.ctrlId!, btn.dataset.stateId!);
        });
      });

    } else if (this.activePanel === 'info' && room && view) {
      const roomAttr = this.attributions?.items.find((i) => i.packageID === room.id);
      const viewAttr = this.attributions?.items.find((i) => i.packageID === view.id);

      const renderCredit = (
        label: string,
        title: string,
        licenseId: string,
        credit: string,
        ver: string,
        degraded: string[],
        attr?: AttributionItem,
      ) => {
        const lic = resolveLicenseInfo(attr?.distributionLicense || licenseId, attr?.provenanceLicense);
        const licenseBadge = lic.url
          ? `<a class="locus-license-tag" href="${escapeHtml(lic.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(lic.label)}${ICONS.external}</a>`
          : `<span class="locus-license-tag">${escapeHtml(lic.label)}</span>`;
        const links = collectCreditLinks(attr, lic.url);
        const linksRow = links.length
          ? `<div class="locus-credit-links">${links
              .map(
                (l) =>
                  `<a class="locus-credit-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}${ICONS.external}</a>`,
              )
              .join('')}</div>`
          : '';
        // Keep implementation details with the source notices. The public
        // soundtrack is distinct from the owner's optional local import.
        const localMusic = degraded.some(item => item.startsWith('music:'));
        const webMods = attr?.webModifications?.replace(/\s*Room music is excluded\./g, '');
        const notes = [webMods, attr?.modificationNotes,
          ...degraded.filter(item => !item.startsWith('music:'))]
          .filter(Boolean)
          .join('\n\n')
          .replace(/\s+(MIT NOTICE:)/g, '\n\n$1');
        const exactVer = attr?.downloadVersion || ver;

        return `
          <div class="locus-credit-card">
            <div class="locus-credit-head">
              <span class="locus-section-label">${escapeHtml(label)}</span>
              ${licenseBadge}
            </div>
            <div class="locus-credit-title">${escapeHtml(title)} <small>v${escapeHtml(exactVer)}</small></div>
            <div class="locus-credit-line">${linkifyText(credit)}</div>
            ${linksRow}
            ${notes ? `<details class="locus-credit-notes"><summary>Changes &amp; notices</summary>${linkifyText(notes)}</details>` : ''}
            ${
              localMusic
                ? `<div class="locus-credit-notes">Room music plays from files imported in Settings.</div>`
                : ''
            }
          </div>
        `;
      };

      const apache = LICENSE_URLS['Apache-2.0'];
      this.panelEl.innerHTML = `
        <div class="locus-panel-head">
          <h2 id="locus-panel-title">About Locus</h2>
          <button class="locus-close-btn" aria-label="Close">${ICONS.close}</button>
        </div>
        <div class="locus-panel-body">
          <div class="locus-about">
            <div class="locus-about-head">
              <img class="locus-about-icon" src="/app-icon.png" alt="" width="48" height="48" decoding="async" />
              <div class="locus-about-titles">
                <div class="locus-about-name">Locus Web</div>
                <div class="locus-about-sub">3D Rooms &amp; 360° Views</div>
              </div>
            </div>
            <p>Pick a room. Pick what’s outside.</p>
            <p>On Apple Vision Pro, bring your own windows into the room, add objects and explore more places.</p>
            <a class="locus-inline-link" href="https://enterlocus.com/" target="_blank" rel="noopener noreferrer">Locus for Apple Vision Pro ${ICONS.external}</a>
          </div>
          <h3 class="locus-section-label">Credits &amp; Licenses</h3>
          ${renderCredit(
            'Room',
            room.title,
            room.license,
            roomAttr?.requestedCredit || room.credit,
            room.downloadVersion,
            room.support.degraded,
            roomAttr,
          )}
          ${renderCredit(
            'View',
            view.title,
            view.license,
            viewAttr?.requestedCredit || view.credit,
            view.downloadVersion,
            view.support.degraded,
            viewAttr,
          )}
          ${surveyCredits(this.attributions?.sharedSky)}
          <div class="locus-credit-card">
            <div class="locus-credit-head">
              <span class="locus-section-label">Special Thanks</span>
            </div>
            <div class="locus-credit-line">Thank you to shuya-tamaru for sharing volmetric_cloud, which inspired the shapes of our cumulus clouds and the way sunlight and moonlight catch their edges.</div>
            <div class="locus-credit-links">
              <a class="locus-credit-link" href="https://github.com/shuya-tamaru/volmetric_cloud" target="_blank" rel="noopener noreferrer">volmetric_cloud${ICONS.external}</a>
            </div>
          </div>
          <div class="locus-credit-footer">
            Code licensed under <a class="locus-inline-link" href="${apache.url}" target="_blank" rel="noopener noreferrer">${apache.label}</a>. Place content retains its separate package &amp; third-party terms. <a class="locus-inline-link" href="${noticesUrl}" target="_blank" rel="noopener noreferrer">Software notices</a> · <a class="locus-inline-link" href="https://github.com/EnterLocus/locus-web" target="_blank" rel="noopener noreferrer">GitHub</a>.
          </div>
        </div>
      `;
    }

    if(this.activePanel!=='places' && this.activePanel!=='settings')translateUI(this.panelEl);
    this.panelEl.querySelector('.locus-close-btn')?.addEventListener('click', () => this.closePanel(true));
  }

  private wakeHud(): void {
    this.hudEl.classList.remove('is-idle', 'is-hidden');
    this.scheduleHudFade();
  }

  private scheduleHudFade(): void {
    if (this.hudIdleTimer !== null) window.clearTimeout(this.hudIdleTimer);
    if (this.hudPinned) return;
    this.hudIdleTimer = window.setTimeout(() => {
      if (!this.hudPinned) {
        this.hudEl.classList.add('is-idle');
      }
    }, 4500);
  }

  private bindAutoFadeAndShortcuts(): void {
    const wake = () => this.wakeHud();
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });

    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || this.hudEl.classList.contains('is-arriving')) return;

      const isTextField =
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLInputElement && e.target.type !== 'range');

      if(e.defaultPrevented || this.xrActive) return;
      if (e.key === 'Escape') {
        if (this.activePanel) {
          this.closePanel(true);
        }
        return;
      }

      if (isTextField || e.repeat || e.target instanceof HTMLSelectElement ||
          (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
      if (e.key === '?') {
        this.panelTriggers.get('controls')?.click();
        return;
      }
      if (e.code === 'KeyJ') {
        this.startRide();
        return;
      }
      if (e.code === 'KeyK') {
        this.panelTriggers.get('sky')?.click();
        return;
      }
      if (e.code === 'KeyO') {
        this.engine.setVista(!this.engine.getState().vista);
        return;
      }
      if (e.code === 'KeyR') {
        if (this.activePanel) this.closePanel();
        this.engine.resetPosition();
        this.showToast('Back at your seat');
        return;
      }
      if (e.code === 'KeyP') {
        this.engine.setMotionEnabled(!this.engine.getState().motionEnabled);
        this.showToast(this.engine.getState().motionEnabled ? 'Motion on' : 'Motion paused');
        return;
      }

      if (e.key === 'h' || e.key === 'H') {
        const isIdle = this.hudEl.classList.contains('is-idle');
        if (isIdle) {
          this.wakeHud();
        } else {
          if (this.activePanel) this.closePanel();
          if (this.hudIdleTimer !== null) window.clearTimeout(this.hudIdleTimer);
          this.hudEl.classList.add('is-idle', 'is-hidden');
        }
        return;
      }

      wake();

      if (e.key === 'l' || e.key === 'L') {
        const next = !this.engine.getState().lightsOn;
        this.engine.setLightsOn(next);
        this.showToast(next ? 'Room lights on' : 'Room lights off');
      } else if (e.key === 'm' || e.key === 'M') {
        this.toggleSound();
      } else if (e.key === 'f' || e.key === 'F') {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
      } else if (e.key === '[') {
        this.engine.cycleView(-1);
      } else if (e.key === ']') {
        this.engine.cycleView(1);
      } else if (e.key === ',') {
        this.engine.cycleSeat(-1);
      } else if (e.key === '.') {
        this.engine.cycleSeat(1);
      } else if (e.key >= '1' && e.key <= '9') {
        const room = this.engine.getCurrentRoom();
        const idx = Number(e.key) - 1;
        if (room && room.seats[idx]) {
          this.engine.selectSeat(room.seats[idx].id);
        }
      }
    });

    this.scheduleHudFade();
  }
}
