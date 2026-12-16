import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  baseDecryptJson,
  baseEncryptJson,
  baseGetMasterKey,
  baseGetRootScopedPropKey,
  baseHashSha256Hex,
  baseRotateMasterKey,
} from '../../../src/base';
import { GasAppError } from '../../../src/types/error';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/crypto', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('應能正確加密並還原包含中文與特殊字元的 JSON 物件', () => {
    const sample = { memberId: 'TM-001', name: '王小明', phone: '0912-345-678', notes: '!@#$%^&*()' };
    const envelope = baseEncryptJson(sample);

    expect(envelope.alg).toBe('GAS-HMAC-CTR-SHA256');
    expect(envelope.v).toBe(1);
    expect(envelope.kid).toBe('v1');

    const decrypted = baseDecryptJson<typeof sample>(envelope);
    expect(decrypted).toEqual(sample);
  });

  it('應在密文遭竄改時拋出 ERR_BASE_CRYPTO_INTEGRITY 的 GasAppError', () => {
    const envelope = baseEncryptJson({ secret: 'top-secret' });
    const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -2)}AA` };

    try {
      baseDecryptJson(tampered);
      expect.unreachable('預期應拋出 GasAppError');
    } catch (err) {
      expect(err).toBeInstanceOf(GasAppError);
      expect((err as GasAppError).code).toBe(BASE_ERRORS.ERR_BASE_CRYPTO_INTEGRITY);
    }
  });

  it('輪換主金鑰版本（kid）後，新密文使用新金鑰且舊密文仍可無縫解密', () => {
    const v1Envelope = baseEncryptJson({ stage: 'old-v1' });
    expect(v1Envelope.kid).toBe('v1');

    const rotatedKid = baseRotateMasterKey('v2');
    expect(rotatedKid).toBe('v2');

    const v2Envelope = baseEncryptJson({ stage: 'new-v2' });
    expect(v2Envelope.kid).toBe('v2');

    expect(baseDecryptJson(v1Envelope)).toEqual({ stage: 'old-v1' });
    expect(baseDecryptJson(v2Envelope)).toEqual({ stage: 'new-v2' });
  });

  it('加密信封格式必須與 Node.js 離線解密腳本演算法 100% 互通', () => {
    const sample = { ok: true, title: '跨工具互通測試' };
    const envelope = baseEncryptJson(sample);
    const masterPropKey = baseGetRootScopedPropKey('MASTER_KEY_V1');
    const masterKeyBuf = Buffer.from(env.props[masterPropKey], 'base64');

    const encKey = crypto.createHmac('sha256', masterKeyBuf).update(Buffer.from('GBASE-DOMAIN-ENC-V1', 'utf8')).digest();
    const macKey = crypto.createHmac('sha256', masterKeyBuf).update(Buffer.from('GBASE-DOMAIN-MAC-V1', 'utf8')).digest();
    const ivBuf = Buffer.from(envelope.iv, 'base64');
    const cipherBuf = Buffer.from(envelope.ciphertext, 'base64');
    const headerStr = `${envelope.v}|${envelope.kid}|${envelope.alg}`;
    const expectedMac = crypto
      .createHmac('sha256', macKey)
      .update(Buffer.concat([Buffer.from(headerStr, 'utf8'), ivBuf, cipherBuf]))
      .digest();

    expect(expectedMac.toString('base64')).toBe(envelope.mac);

    const out = Buffer.alloc(cipherBuf.length);
    for (let counter = 0; counter < Math.ceil(cipherBuf.length / 32); counter++) {
      const counterBytes = Buffer.alloc(4);
      counterBytes.writeUInt32BE(counter, 0);
      const ks = crypto.createHmac('sha256', encKey).update(Buffer.concat([ivBuf, counterBytes])).digest();
      for (let i = 0; i < Math.min(32, cipherBuf.length - counter * 32); i++) {
        out[counter * 32 + i] = cipherBuf[counter * 32 + i] ^ ks[i];
      }
    }
    expect(JSON.parse(out.toString('utf8'))).toEqual(sample);
    expect(baseGetMasterKey('v1').kid).toBe('v1');
    expect(baseHashSha256Hex('abc')).toBe(crypto.createHash('sha256').update('abc').digest('hex'));
  });
});
