/**
 * @layer build
 * @responsibility 封裝 esbuild + esbuild-gas-plugin 打包 GAS V8 bundle、複製 appsscript.json/.html 並執行 5 大入口驗證
 * @sideEffects node:fs, node:path, esbuild, esbuild-gas-plugin（僅 Node 建置期執行）
 * @invariants 預設 minify=false 保留 Stackdriver 除錯行號；打包後強制驗證 GAS 頂層入口宣告，缺漏立即拋出錯誤
 */

import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild, type Plugin } from 'esbuild';
import { GasPlugin } from 'esbuild-gas-plugin';
import type { GasBuildOptions, GasBuildResult } from '../types/app';
import { DEFAULT_REQUIRED_GAS_ENTRIES, verifyGasBundle } from './verify-entry';

/** 遞迴複製目錄內所有 .html 靜態檔案至目標 outDir */
function copyHtmlAssets(srcDir: string, outDir: string, copiedFiles: string[]): void {
  if (!fs.existsSync(srcDir)) {
    return;
  }
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      copyHtmlAssets(srcPath, outDir, copiedFiles);
    } else if (entry.name.endsWith('.html')) {
      const dstPath = path.join(outDir, entry.name);
      fs.copyFileSync(srcPath, dstPath);
      copiedFiles.push(dstPath);
    }
  }
}

/** 使用 esbuild + esbuild-gas-plugin 將 TypeScript 入口打包為單一 GAS V8 檔案並驗證頂層入口宣告 */
export async function buildGasBundle(options: GasBuildOptions = {}): Promise<GasBuildResult> {
  const cwd = process.cwd();
  const entry = path.resolve(cwd, options.entry || 'src/index.ts');
  const outDir = path.resolve(cwd, options.outDir || 'dist');
  const outFileName = options.outFileName || 'Code.js';
  const bundlePath = path.join(outDir, outFileName);
  const appsscriptPath = path.resolve(cwd, options.appsscriptPath || 'src/appsscript.json');
  const requiredEntries = options.requiredEntries || [...DEFAULT_REQUIRED_GAS_ENTRIES];

  fs.mkdirSync(outDir, { recursive: true });

  await esbuild({
    entryPoints: [entry],
    bundle: true,
    outfile: bundlePath,
    target: 'es2020',
    charset: 'utf8',
    minify: Boolean(options.minify),
    plugins: [GasPlugin as unknown as Plugin],
  });

  // 若入口掛載被封裝於 exposeGasEntrypoints() 內（bundle 中存在 global.<name> = 但未位於 IIFE 頂層），
  // 補齊與 esbuild-gas-plugin 相同格式的頂層 function stub 供 GAS Web App / Trigger 靜態掃描識別。
  const rawBundle = fs.readFileSync(bundlePath, 'utf8');
  const stubsToInject: string[] = [];
  for (const entryName of requiredEntries) {
    const hasTopLevelDecl = new RegExp(`(^|\\r?\\n)\\s*function\\s+${entryName}\\s*\\(`, 'm').test(rawBundle);
    const hasGlobalAssignment = new RegExp(`\\bglobal\\.${entryName}\\s*=`).test(rawBundle);
    if (!hasTopLevelDecl && hasGlobalAssignment) {
      stubsToInject.push(`function ${entryName}() {}`);
    }
  }
  if (stubsToInject.length > 0) {
    const stubBlock = `${stubsToInject.join('\n')}\n`;
    const updatedBundle = rawBundle.startsWith('var global = this;')
      ? rawBundle.replace('var global = this;', `var global = this;\n${stubBlock}`)
      : `var global = this;\n${stubBlock}${rawBundle}`;
    fs.writeFileSync(bundlePath, updatedBundle, 'utf8');
  }

  const copiedFiles: string[] = [];
  if (fs.existsSync(appsscriptPath)) {
    const dstManifest = path.join(outDir, 'appsscript.json');
    fs.copyFileSync(appsscriptPath, dstManifest);
    copiedFiles.push(dstManifest);
  }

  if (options.htmlGlobDir) {
    copyHtmlAssets(path.resolve(cwd, options.htmlGlobDir), outDir, copiedFiles);
  }

  const verifyResult = verifyGasBundle(bundlePath, requiredEntries);
  if (!verifyResult.ok) {
    throw new Error(
      `GAS bundle 入口驗證失敗 (${bundlePath})：缺少頂層函式宣告 [${verifyResult.missingEntries.join(', ')}]`
    );
  }

  return {
    bundlePath,
    copiedFiles,
    verifyResult,
  };
}
