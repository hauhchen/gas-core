#!/usr/bin/env node
/**
 * admin-web/ 靜態建置腳本（支援自訂 --entry / --outDir / --html；預設不啟用 PWA，加 --pwa 時於建置期注入 manifest 與 GET-only sw.js）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const rawArgs = process.argv.slice(2);
const enablePwa = rawArgs.includes('--pwa');
const optMap = rawArgs.reduce((acc, arg) => {
  const m = arg.match(/^--([^=]+)=(.*)$/);
  if (m) acc[m[1]] = m[2];
  return acc;
}, {});

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(scriptDir, '..');
const rootDir = process.cwd();
const entryPath = path.resolve(rootDir, optMap.entry || 'examples/admin-web-demo/main.ts');
const htmlPath = path.resolve(rootDir, optMap.html || 'examples/admin-web-demo/index.html');
const outDir = path.resolve(rootDir, optMap.outDir || 'dist/admin-web');
const appTitle = optMap.title || 'gas-core Admin Web';

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild({
  entryPoints: [entryPath],
  outfile: path.resolve(outDir, 'bundle.js'),
  bundle: true,
  format: 'esm',
  target: 'es2020',
  charset: 'utf8',
  minify: false,
});

const builtThemesDir = path.resolve(pkgRoot, 'dist/lib/admin-web/themes');
const srcThemesDir = path.resolve(pkgRoot, 'admin-web/themes');
const themesDir = fs.existsSync(builtThemesDir) ? builtThemesDir : srcThemesDir;
for (const cssFile of ['base.css', 'theme-light.css', 'theme-dark.css']) {
  fs.copyFileSync(path.resolve(themesDir, cssFile), path.resolve(outDir, cssFile));
}

let html = fs.readFileSync(htmlPath, 'utf8');

if (enablePwa) {
  const hash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.resolve(outDir, 'bundle.js')))
    .digest('hex')
    .slice(0, 10);

  const manifest = {
    name: appTitle,
    short_name: appTitle.slice(0, 12),
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: '#f3f5f8',
    theme_color: '#0f2b46',
  };
  fs.writeFileSync(path.resolve(outDir, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2), 'utf8');

  const swCode = `const CACHE_NAME = 'aw-shell-${hash}';
const ASSETS = ['./', './index.html', './bundle.js', './base.css', './theme-light.css', './theme-dark.css', './manifest.webmanifest'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
`;
  fs.writeFileSync(path.resolve(outDir, 'sw.js'), swCode, 'utf8');

  html = html
    .replace('</head>', '  <link rel="manifest" href="./manifest.webmanifest" />\n</head>')
    .replace(
      '</body>',
      `  <script>if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js'));}</script>\n</body>`
    );
}

fs.writeFileSync(path.resolve(outDir, 'index.html'), html, 'utf8');
console.log(`✅ [build:admin-web] 建置成功 (${enablePwa ? 'PWA 模式' : '一般靜態模式'}): ${outDir}`);
