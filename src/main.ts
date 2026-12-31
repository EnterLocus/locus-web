import './styles.css';
import './ui/places.css';
import { arrivalState } from './core/scenes';
import { t } from './i18n';
import { loadAttributions, loadCatalog } from './core/assets';
import { LocusEngine } from './engine/LocusEngine';
import { ViewerUI } from './ui/ViewerUI';

declare global {
  interface Window {
    __LOCUS_WEB__?: {
      engine: LocusEngine;
      ui: ViewerUI;
    };
  }
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) return;

  try {
    const catalog = await loadCatalog();
    if (!catalog.rooms.length || !catalog.views.length) {
      throw new Error('Static CDN catalog is empty. Run `pnpm run assets:sync` first.');
    }

    const initialState = arrivalState(catalog, window.location.search);

    let ui: ViewerUI | null = null;
    const engine = new LocusEngine(app, catalog, initialState, {
      onTimeChange: (state) => ui?.syncTime(state),
      onStateChange: (state) => ui?.syncState(state),
      onLoadingChange: (loading, label, preview) => ui?.setLoading(loading, label, preview),
      onTransfer: status => ui?.setTransfer(status),
      onXRSupportChange: (supported, active) => ui?.syncXRSupport(supported, active),
      onError: (msg) => ui?.showToast(msg),
      onInitialLoadError: (msg) => ui?.setInitialLoadError(msg),
    });

    ui = new ViewerUI(app, catalog, engine);
    window.__LOCUS_WEB__ = { engine, ui };

    void loadAttributions().then((attrs) => ui?.setAttributions(attrs));
    await engine.start();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    app.innerHTML = `
      <div class="locus-fatal">
        <img class="locus-fatal-icon" src="/app-icon.png" alt="" width="48" height="48" />
        <h1>${t('Unable to open Locus Web')}</h1>
        <p>${msg.replace(/</g, '&lt;')}</p>
      </div>
    `;
  }
}

void bootstrap();
