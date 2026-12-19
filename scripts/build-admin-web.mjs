#!/usr/bin/env node
/**
 * admin-web/ 靜態建置腳本（預設不啟用 PWA；加 --pwa 時於建置期自動注入 manifest.webmanifest 與只快取 GET 靜態檔之 sw.js）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';

const args = new Set(process.argv.slice(2));
const enablePwa = args.has('--pwa');
const rootDir = process.cwd();
const outDir = path.resolve(rootDir, 'dist/admin-web');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild({
  entryPoints: [path.resolve(rootDir, 'examples/admin-web-demo/main.ts')],
  outfile: path.resolve(outDir, 'bundle.js'),
  bundle: true,
  format: 'esm',
  target: 'es2020',
  charset: 'utf8',
  minify: false,
});

for (const cssFile of ['base.css', 'theme-light.css', 'theme-dark.css']) {
  fs.copyFileSync(path.resolve(rootDir, 'admin-web/themes', cssFile), path.resolve(outDir, cssFile));
}

let html = fs.readFileSync(path.resolve(rootDir, 'examples/admin-web-demo/index.html'), 'utf8');

if (enablePwa) {
  const hash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.resolve(outDir, 'bundle.js')))
    .digest('hex')
    .slice(0, 10);

  const manifest = {
    name: 'gas-core Admin Web',
    short_name: 'AdminWeb',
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
