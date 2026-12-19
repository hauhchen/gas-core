#!/usr/bin/env node
/**
 * Antigravity PreToolUse Lifecycle Hook — GAS 部署與破壞性 Git 安全守衛
 * 攔截 npm run push / npm run deploy / clasp push / clasp deploy，
 * 以及 git push --force (-f) / git reset --hard 等高風險指令，
 * 強制要求使用者確認（force_ask），將安全紅線升級為系統級防護。
 */
'use strict';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});

process.stdin.on('end', () => {
  try {
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const args = (payload && payload.toolCall && payload.toolCall.args) || {};
    const cmd = String(args.CommandLine || args.commandLine || args.command || '');

    const isDeployCommand =
      /\b(?:npm|pnpm|yarn)\s+(?:run\s+(?:--\s+)?)?(?:push|deploy)\b/i.test(cmd) ||
      /(?:^|[\s"'/\\])(?:@google\/)?clasp\s+(?:push|deploy)\b/i.test(cmd);

    if (isDeployCommand) {
      process.stdout.write(
        JSON.stringify({
          decision: 'force_ask',
          reason:
            '偵測到 GAS 推送或部署指令（push / deploy）。依 gas-core 部署安全紅線，此操作必須由使用者明確確認後才可執行。',
        })
      );
      return;
    }

    const isDestructiveGit =
      /\bgit\s+push\b[^\r\n;|&]*(?:\s--force(?:-with-lease)?\b|\s-f\b)/i.test(cmd) ||
      /\bgit\s+reset\s+--hard\b/i.test(cmd);

    if (isDestructiveGit) {
      process.stdout.write(
        JSON.stringify({
          decision: 'force_ask',
          reason:
            '偵測到破壞性 Git 指令（git push --force / git reset --hard），可能覆寫歷史或遺失未提交變更，需由使用者明確確認。',
        })
      );
      return;
    }

    process.stdout.write(JSON.stringify({ decision: 'allow' }));
  } catch {
    process.stdout.write('{}');
  }
});
