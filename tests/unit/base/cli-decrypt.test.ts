import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { baseEncryptJson, baseEnsureSystemBootstrap, baseRotateMasterKey } from '../../../src/base';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('CLI scripts/decrypt-backup.js end-to-end compatibility', () => {
  it('應支援 --keys 多版本金鑰同時解密 baseEncryptJson 產出的 v1 與 v2 信封', () => {
    const env = installGasMockEnv();
    baseEnsureSystemBootstrap();

    const v1Env = baseEncryptJson({ secret: 'from-v1', note: '舊版密文' });
    baseRotateMasterKey('v2');
    const v2Env = baseEncryptJson({ secret: 'from-v2', note: '新版密文' });

    const v1KeyProp = Object.keys(env.props).find((k) => k.endsWith(':MASTER_KEY_V1'));
    const v2KeyProp = Object.keys(env.props).find((k) => k.endsWith(':MASTER_KEY_V2'));
    expect(v1KeyProp).toBeDefined();
    expect(v2KeyProp).toBeDefined();

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-decrypt-test-'));
    const inDir = path.join(tmpRoot, 'in');
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(inDir, { recursive: true });
    fs.writeFileSync(path.join(inDir, 'legacy.enc.json'), JSON.stringify(v1Env, null, 2), 'utf8');
    fs.writeFileSync(path.join(inDir, 'current.enc.json'), JSON.stringify(v2Env, null, 2), 'utf8');
    fs.writeFileSync(path.join(inDir, 'plain.json'), JSON.stringify({ hello: 'world' }), 'utf8');

    try {
      const cli = spawnSync(
        process.execPath,
        [
          path.resolve(process.cwd(), 'scripts/decrypt-backup.js'),
          `--in=${inDir}`,
          `--out=${outDir}`,
          `--keys=v1:${env.props[v1KeyProp as string]},v2:${env.props[v2KeyProp as string]}`,
        ],
        { encoding: 'utf8' }
      );
      expect(cli.status, cli.stderr || cli.stdout).toBe(0);

      const dec1 = JSON.parse(fs.readFileSync(path.join(outDir, 'legacy.decrypted.json'), 'utf8'));
      const dec2 = JSON.parse(fs.readFileSync(path.join(outDir, 'current.decrypted.json'), 'utf8'));
      const plain = JSON.parse(fs.readFileSync(path.join(outDir, 'plain.json'), 'utf8'));

      expect(dec1).toEqual({ secret: 'from-v1', note: '舊版密文' });
      expect(dec2).toEqual({ secret: 'from-v2', note: '新版密文' });
      expect(plain).toEqual({ hello: 'world' });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
