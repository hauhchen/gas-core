/**
 * @layer base
 * @responsibility GAS 原生密碼學保險箱（Split-Storage + 分域金鑰派生 + HMAC-SHA256 CTR + Encrypt-then-MAC + 金鑰輪換）
 * @sideEffects PropertiesService（讀寫主金鑰）, Utilities（雜湊、HMAC、Base64）
 * @invariants 演算法與信封結構必須 100% 互通 scripts/decrypt-backup.js；驗證 MAC 必須使用常數時間比對
 */

import type { BaseCryptoEnvelope, BaseDerivedDomainKeys, BaseMasterKeyInfo } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_ERRORS, baseGetRootScopedPropKey } from './config';

const BASE_CRYPTO_ALG = 'GAS-HMAC-CTR-SHA256';
const BASE_CRYPTO_ENVELOPE_VERSION = 1;

/** 取得或初始化指定版本的主金鑰 */
export function baseGetMasterKey(kid?: string): BaseMasterKeyInfo {
  const props = PropertiesService.getScriptProperties();
  const activeKidKey = baseGetRootScopedPropKey('ACTIVE_KID');
  const resolvedKid = (kid || props.getProperty(activeKidKey) || 'v1').trim();
  const masterPropKey = baseGetRootScopedPropKey(`MASTER_KEY_${resolvedKid.toUpperCase()}`);

  let b64Key = props.getProperty(masterPropKey);
  if (!b64Key) {
    if (kid && kid !== 'v1') {
      throw new GasAppError(BASE_ERRORS.ERR_BASE_CRYPTO_INTEGRITY, `找不到指定版本的主金鑰: ${resolvedKid}`);
    }
    const seed = `${Utilities.getUuid()}:${Utilities.getUuid()}:${Date.now()}:${Math.random()}`;
    const rawBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    b64Key = Utilities.base64Encode(rawBytes);
    props.setProperty(masterPropKey, b64Key);
    props.setProperty(activeKidKey, resolvedKid);
  }

  return {
    kid: resolvedKid,
    keyBytes: Utilities.base64Decode(b64Key),
  };
}

/** 透過 HMAC 分域派生獨立的加密金鑰與 MAC 金鑰 */
function deriveDomainKeys(masterKeyBytes: number[]): BaseDerivedDomainKeys {
  const encKey = Utilities.computeHmacSha256Signature(
    Utilities.newBlob('GBASE-DOMAIN-ENC-V1').getBytes(),
    masterKeyBytes
  );
  const macKey = Utilities.computeHmacSha256Signature(
    Utilities.newBlob('GBASE-DOMAIN-MAC-V1').getBytes(),
    masterKeyBytes
  );
  return { encKey, macKey };
}

/** 產生 16-byte 隨機初始向量 (IV) */
function generateIvBytes(): number[] {
  const entropy = `${Utilities.getUuid()}|${Date.now()}|${Math.random()}`;
  const fullHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, entropy, Utilities.Charset.UTF_8);
  return fullHash.slice(0, 16);
}

/** 以 HMAC-SHA256 CTR 模式產生金鑰流並執行 XOR 加解密 */
function xorKeystream(dataBytes: number[], encKeyBytes: number[], ivBytes: number[]): number[] {
  const totalLen = dataBytes.length;
  const out = new Array<number>(totalLen);
  const blockSize = 32;
  const blockCount = Math.ceil(totalLen / blockSize);

  for (let counter = 0; counter < blockCount; counter++) {
    const counterBlock = ivBytes.concat([
      (counter >>> 24) & 0xff,
      (counter >>> 16) & 0xff,
      (counter >>> 8) & 0xff,
      counter & 0xff,
    ]);
    const keystreamBlock = Utilities.computeHmacSha256Signature(counterBlock, encKeyBytes);
    const offset = counter * blockSize;
    const limit = Math.min(blockSize, totalLen - offset);

    for (let i = 0; i < limit; i++) {
      const b1 = dataBytes[offset + i] & 0xff;
      const b2 = keystreamBlock[i] & 0xff;
      const xored = b1 ^ b2;
      out[offset + i] = xored > 127 ? xored - 256 : xored;
    }
  }
  return out;
}

/** 計算 Encrypt-then-MAC 完整性簽章 */
function computeEnvelopeMac(
  macKeyBytes: number[],
  headerStr: string,
  ivBytes: number[],
  cipherBytes: number[]
): number[] {
  const headerBytes = Utilities.newBlob(headerStr, 'text/plain').getBytes();
  const payload = headerBytes.concat(ivBytes).concat(cipherBytes);
  return Utilities.computeHmacSha256Signature(payload, macKeyBytes);
}

/** 常數時間位元組陣列比對（防時序攻擊） */
export function baseIsConstantTimeEqualBytes(a: number[], b: number[]): boolean {
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] & 0xff) ^ (b[i] & 0xff);
  }
  return diff === 0;
}

/** 常數時間字串比對（供雜湊與憑證比對使用） */
export function baseIsConstantTimeEqualStr(a: string, b: string): boolean {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

/** 加密 JSON 物件並封裝為自我描述加密信封 */
export function baseEncryptJson(plainObj: unknown): BaseCryptoEnvelope {
  const master = baseGetMasterKey();
  const keys = deriveDomainKeys(master.keyBytes);
  const ivBytes = generateIvBytes();

  const plainJson = JSON.stringify(plainObj);
  const plainBytes = Utilities.newBlob(plainJson, 'application/json').getBytes();
  const cipherBytes = xorKeystream(plainBytes, keys.encKey, ivBytes);

  const headerStr = `${BASE_CRYPTO_ENVELOPE_VERSION}|${master.kid}|${BASE_CRYPTO_ALG}`;
  const macBytes = computeEnvelopeMac(keys.macKey, headerStr, ivBytes, cipherBytes);

  return {
    v: BASE_CRYPTO_ENVELOPE_VERSION,
    kid: master.kid,
    alg: BASE_CRYPTO_ALG,
    iv: Utilities.base64Encode(ivBytes),
    mac: Utilities.base64Encode(macBytes),
    ciphertext: Utilities.base64Encode(cipherBytes),
    encryptedAt: new Date().toISOString(),
  };
}

/** 驗證 MAC 與版本演算法後解密信封回傳原物件 */
export function baseDecryptJson<T = unknown>(envelope: BaseCryptoEnvelope): T {
  if (!envelope || typeof envelope !== 'object' || !envelope.ciphertext || !envelope.iv || !envelope.mac) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, '無效的加密信封格式');
  }

  const kid = envelope.kid || 'v1';
  const version = envelope.v || 1;
  const alg = envelope.alg || BASE_CRYPTO_ALG;

  if (version !== BASE_CRYPTO_ENVELOPE_VERSION || alg !== BASE_CRYPTO_ALG) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, '不支援的加密信封版本或演算法');
  }

  const master = baseGetMasterKey(kid);
  const keys = deriveDomainKeys(master.keyBytes);

  const ivBytes = Utilities.base64Decode(envelope.iv);
  const macBytes = Utilities.base64Decode(envelope.mac);
  const cipherBytes = Utilities.base64Decode(envelope.ciphertext);

  const headerStr = `${version}|${kid}|${alg}`;
  const expectedMac = computeEnvelopeMac(keys.macKey, headerStr, ivBytes, cipherBytes);

  if (!baseIsConstantTimeEqualBytes(macBytes, expectedMac)) {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_CRYPTO_INTEGRITY,
      '密文完整性驗證失敗，資料可能遭竄改或金鑰不符'
    );
  }

  const plainBytes = xorKeystream(cipherBytes, keys.encKey, ivBytes);
  const plainJson = Utilities.newBlob(plainBytes).getDataAsString('UTF-8');
  return JSON.parse(plainJson) as T;
}

/** 輪換實例作用中主金鑰版本（保留舊金鑰解密歷史資料） */
export function baseRotateMasterKey(newKid: string): string {
  const cleanKid = (newKid || '').trim();
  if (!cleanKid) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, '必須指定新的金鑰版本代號（例如 v2）');
  }
  const props = PropertiesService.getScriptProperties();
  const activeKidKey = baseGetRootScopedPropKey('ACTIVE_KID');
  const newPropKey = baseGetRootScopedPropKey(`MASTER_KEY_${cleanKid.toUpperCase()}`);

  if (!props.getProperty(newPropKey)) {
    const seed = `${Utilities.getUuid()}:${Utilities.getUuid()}:${Date.now()}:${Math.random()}`;
    const rawBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    props.setProperty(newPropKey, Utilities.base64Encode(rawBytes));
  }
  props.setProperty(activeKidKey, cleanKid);
  return cleanKid;
}

/** 產生標準 UUID 字串（封裝 Utilities.getUuid 供上層免直接呼叫 Utilities） */
export function baseGenerateUuid(): string {
  return Utilities.getUuid();
}

/** 計算標準 SHA-256 Hex 摘要字串 */
export function baseHashSha256Hex(text: string): string {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return digest
    .map((b) => {
      const unsigned = b < 0 ? b + 256 : b;
      return `0${unsigned.toString(16)}`.slice(-2);
    })
    .join('');
}
