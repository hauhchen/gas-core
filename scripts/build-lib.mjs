#!/usr/bin/env node
/**
 * gas-core ESM 套件建置腳本（npm run build:lib / prepare）
 * 產出 dist/lib/*.mjs 與完整 TypeScript .d.ts 型別宣告
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';

const rootDir = process.cwd();
const outRoot = path.resolve(rootDir, 'dist/lib');

fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });

// 1. 建置純 GAS 執行期 ESM 入口（零外部依賴）
const runtimeEntries = [
  { entry: 'src/index.ts', outfile: 'dist/lib/index.mjs' },
  { entry: 'src/base/index.ts', outfile: 'dist/lib/base/index.mjs' },
  { entry: 'src/core/index.ts', outfile: 'dist/lib/core/index.mjs' },
  { entry: 'src/types/index.ts', outfile: 'dist/lib/types/index.mjs' },
];

for (const item of runtimeEntries) {
  await esbuild({
    entryPoints: [path.resolve(rootDir, item.entry)],
    outfile: path.resolve(rootDir, item.outfile),
    bundle: true,
    format: 'esm',
    target: 'es2020',
    charset: 'utf8',
    minify: false,
  });
}

// 2. 建置 Node 建置期工具（gas-core/build 與 gas-core-build CLI）
await esbuild({
  entryPoints: [path.resolve(rootDir, 'src/build/index.ts')],
  outfile: path.resolve(rootDir, 'dist/lib/build/index.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  external: ['esbuild', 'esbuild-gas-plugin'],
  charset: 'utf8',
  minify: false,
});

await esbuild({
  entryPoints: [path.resolve(rootDir, 'src/build/cli.ts')],
  outfile: path.resolve(rootDir, 'dist/lib/build/cli.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  external: ['esbuild', 'esbuild-gas-plugin'],
  banner: { js: '#!/usr/bin/env node' },
  charset: 'utf8',
  minify: false,
});

// 2.5. 建置 Node 測試期夾具（gas-core/testing，不進入 GAS bundle）
await esbuild({
  entryPoints: [path.resolve(rootDir, 'src/testing/index.ts')],
  outfile: path.resolve(rootDir, 'dist/lib/testing/index.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  charset: 'utf8',
  minify: false,
});

// 2.6. 建置瀏覽器前端薄框架（gas-core/admin-web，不進入 GAS bundle）並複製官方 Theme CSS
await esbuild({
  entryPoints: [path.resolve(rootDir, 'admin-web/index.ts')],
  outfile: path.resolve(rootDir, 'dist/lib/admin-web/index.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  charset: 'utf8',
  minify: false,
});
const outThemesDir = path.resolve(rootDir, 'dist/lib/admin-web/themes');
fs.mkdirSync(outThemesDir, { recursive: true });
for (const cssFile of ['base.css', 'theme-light.css', 'theme-dark.css']) {
  fs.copyFileSync(path.resolve(rootDir, 'admin-web/themes', cssFile), path.resolve(outThemesDir, cssFile));
}

// 3. 呼叫 TypeScript 編譯器輸出完整 .d.ts 型別宣告（核心 + admin-web）
const tscBin = path.resolve(rootDir, 'node_modules/typescript/bin/tsc');
const tscRes = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.build.json'], {
  stdio: 'inherit',
});
if (tscRes.status !== 0) {
  process.exit(tscRes.status || 1);
}
const tscWebRes = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.admin-web.build.json'], {
  stdio: 'inherit',
});
if (tscWebRes.status !== 0) {
  process.exit(tscWebRes.status || 1);
}

console.log('✅ [build:lib] 已成功產出 ESM 套件 (dist/lib/*.mjs + admin-web) 與完整 TypeScript 型別宣告 (.d.ts)！');
