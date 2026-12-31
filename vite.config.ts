import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const externalCatalog = /^(?:https?:)?\/\//i.test(
    loadEnv(mode, '.', 'VITE_').VITE_CDN_BASE_URL?.trim() ?? '',
  );
  return {
    base: './',
    plugins: [{
      name: 'local-scene-covers',
      apply: 'build',
      // Scene covers and site-level static files belong to the UI even in
      // split-origin builds when Vite skips copying public/cdn.
      generateBundle() {
        if (!externalCatalog) return;
        for (const rel of [
          'favicon.png',
          'apple-touch-icon.png',
          'app-icon.png',
          'og.jpg',
          'og-ocean-line.jpg',
          'og-fireworks.jpg',
          'fireworks/index.html',
          'manifest.webmanifest',
        ]) {
          const full = 'public/' + rel;
          if (existsSync(full)) {
            this.emitFile({ type: 'asset', fileName: rel, source: readFileSync(full) });
          }
        }
        if (!existsSync('public/places')) return;
        for (const name of readdirSync('public/places')) {
          if (!/^[a-z0-9-]+\.webp$/.test(name)) continue;
          this.emitFile({ type: 'asset', fileName: 'places/' + name,
            source: readFileSync('public/places/' + name) });
        }
      },
    }],
    build: {
      copyPublicDir: !externalCatalog,
      target: 'es2022',
      outDir: 'dist',
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks: {
            three: ['three'],
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      },
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
    },
  };
});
