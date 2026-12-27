import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pkg from './package.json' with { type: 'json' };
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const OFFLINE_FILE = 'turniermanager-offline.html';

/**
 * vite build --mode offline: packt die ganze App in eine einzige HTML-Datei, die ohne Server
 * per Doppelklick läuft (file://). Ohne Sprachansage und Spotify, siehe __OFFLINE__ im Code.
 */
function singleFile(): Plugin {
  return {
    name: 'turnier-offline-datei',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_opts, bundle) {
        const html = bundle['index.html'];
        if (html?.type !== 'asset') this.error('index.html fehlt im Build');
        const icon = `data:image/svg+xml;base64,${readFileSync('public/icon.svg').toString('base64')}`;
        const file = (path: string) => {
          const f = bundle[path.replace(/^.*?assets\//, 'assets/')];
          if (!f) this.error(`${path} fehlt im Build`);
          return f.type === 'chunk' ? f.code : String(f.source);
        };
        const page = String(html.source)
          .replace(/\s*<link rel="manifest"[^>]*>/, '')
          .replace(/(<link rel="icon" href=")[^"]*/, (_, a: string) => a + icon)
          .replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href: string) => {
            // nur eingebettete Schriften (lateinisch, woff2) behalten
            const css = file(href)
              .replace(/,\s*url\((?!["']?data:)[^)]*\)\s*format\([^)]*\)/g, '')
              .replace(/@font-face\s*\{[^}]*\}/g, f => (f.includes('data:') ? f : ''));
            return `<style>${css}</style>`;
          })
          .replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, src: string) =>
            `<script type="module">${file(src).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '\\x3C!--')}</script>`);
        if (/(?:src|href)="(?!data:)[^"]*assets\//.test(page)) this.error('Die Offline-Datei verweist noch auf andere Dateien');
        for (const name of Object.keys(bundle)) delete bundle[name];
        this.emitFile({ type: 'asset', fileName: OFFLINE_FILE, source: page });
      },
    },
  };
}

/**
 * Erzeugt beim Build dist/sw.js mit der Liste aller Dateien. So ist nach dem ersten Aufruf
 * (mit Internet) alles im Browser und die App läuft in der Halle auch ohne Netz.
 */
function serviceWorker(): Plugin {
  return {
    name: 'turnier-service-worker',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter(f => {
        if (f.endsWith('.map')) return false;
        // Schriften: nur woff2 und nur lateinische Zeichensätze vorhalten
        if (/\.(woff2?|ttf)$/.test(f)) return f.endsWith('.woff2') && /-latin-(ext-)?/.test(f);
        return true;
      });
      const precache = ['./', ...files.filter(f => f !== 'index.html').map(f => `./${f}`), './icon.svg', './manifest.webmanifest'];
      const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);
      const source = `// Automatisch erzeugt (vite.config.ts) – nicht von Hand ändern.
const CACHE = 'turnier-${version}';
const PRECACHE = ${JSON.stringify(precache, null, 2)};

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('turnier-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) return;

  // Offline-Datei zum Herunterladen: immer frisch vom Server, nie als Startseite merken
  if (url.pathname.endsWith('/${OFFLINE_FILE}')) return;

  // Sprachpaket (ca. 93 MB): kommt aus dem eigenen Speicher, den die App beim Laden füllt; nie in den Hauptspeicher des Service Workers
  if (url.pathname.includes('/voices/')) {
    // die Paketbeschreibungen vom Server zeigen, ob es eine neuere Stimme gibt: erst Netz, offline aus dem Speicher
    if (url.pathname.endsWith('/manifest.json')) {
      event.respondWith(Promise.race([fetch(req), timeout(3000)]).catch(() => caches.match(req, { cacheName: 'voice-pack-v1', ignoreSearch: true }).then(r => r || Response.error())));
      return;
    }
    event.respondWith(caches.match(req, { cacheName: 'voice-pack-v1', ignoreSearch: true }).then(hit => hit || fetch(req)));
    return;
  }

  if (req.mode === 'navigate') {
    // Seite: erst Netz (damit Updates ankommen), nach 3 s oder offline aus dem Speicher
    event.respondWith(
      Promise.race([fetch(req), timeout(3000)])
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('./', copy)); }
          return res;
        })
        .catch(() => caches.match('./', { cacheName: CACHE }).then(r => r || Response.error())),
    );
    return;
  }

  // Dateien mit Prüfsumme im Namen ändern sich nie: Speicher zuerst
  event.respondWith(
    caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    })),
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

/** Versionsanzeige: Paketversion, Git-Stand und Build-Zeitpunkt (zeigt, ob ein Update angekommen ist). */
function buildVersion(): string {
  let rev = '';
  try {
    rev = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (execSync('git status --porcelain', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()) rev += '+';
  } catch { /* kein Git: nur Zeitstempel */ }
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const time = `${p(d.getDate())}.${p(d.getMonth() + 1)}. ${p(d.getHours())}:${p(d.getMinutes())}`;
  return [`v${pkg.version}`, rev, time].filter(Boolean).join(' · ');
}

// Die App läuft unter https://buchstabenklau.ddns.net/turnier/
export default defineConfig(({ mode }) => {
  const offline = mode === 'offline';
  return {
  base: '/turnier/',
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion() + (offline ? ' · Offline-Datei' : '')),
    __OFFLINE__: JSON.stringify(offline),
    __OFFLINE_FILE__: JSON.stringify(OFFLINE_FILE),
  },
  plugins: [svelte(), offline ? singleFile() : serviceWorker()],
  build: offline
    // kommt zum normalen Build in dist/ dazu
    ? { target: 'es2022', emptyOutDir: false, copyPublicDir: false, assetsInlineLimit: (f: string) => /\.png$|-latin-(ext-)?[^/]*\.woff2$/.test(f) }
    : { target: 'es2022', assetsInlineLimit: 0 },
  server: { port: 5180, strictPort: true },
  preview: { port: 5181, strictPort: true },
  test: { include: ['tests/**/*.test.ts'] },
  };
});
