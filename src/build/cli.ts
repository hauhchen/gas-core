/**
 * @layer build
 * @responsibility gas-core-build CLI 執行入口（解析命令列參數並呼叫 buildGasBundle）
 * @sideEffects 檔案系統寫入（dist/）與終端機輸出
 * @invariants 任何打包或 GAS 入口驗證失敗必以非零退出碼結束程序
 */

import { buildGasBundle } from './bundle';

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const parsed: Record<string, string | boolean> = {};
  for (const arg of argv) {
    const kv = arg.match(/^--([^=]+)=(.*)$/);
    if (kv) {
      parsed[kv[1]] = kv[2];
    } else if (arg.startsWith('--')) {
      parsed[arg.slice(2)] = true;
    }
  }
  return parsed;
}

async function runBuildCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const result = await buildGasBundle({
    entry: typeof args.entry === 'string' ? args.entry : undefined,
    outDir: typeof args.outDir === 'string' ? args.outDir : undefined,
    outFileName: typeof args.outFile === 'string' ? args.outFile : undefined,
    appsscriptPath: typeof args.appsscript === 'string' ? args.appsscript : undefined,
    htmlGlobDir: typeof args.htmlDir === 'string' ? args.htmlDir : undefined,
    minify: Boolean(args.minify),
  });

  console.log(`✅ [gas-core-build] GAS bundle 打包成功: ${result.bundlePath}`);
  console.log(`   已驗證頂層 GAS 入口 (${result.verifyResult.foundEntries.length}): ${result.verifyResult.foundEntries.join(', ')}`);
  if (result.copiedFiles.length > 0) {
    console.log(`   已複製設定與資源檔: ${result.copiedFiles.join(', ')}`);
  }
}

runBuildCli().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`❌ [gas-core-build] 建置失敗: ${msg}`);
  process.exit(1);
});
