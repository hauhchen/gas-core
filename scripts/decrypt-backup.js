#!/usr/bin/env node
/**
 * gas-app 離線備份信封解密工具（Zero-Dependency Node.js）
 * 對應 src/10_base/10_BaseCrypto.ts 的 GAS-HMAC-CTR-SHA256 + Encrypt-then-MAC 演算法
 * 支援單一金鑰 (--key) 與多版本輪換金鑰映射 (--keys=v1:<b64>,v2:<b64> 或 --key-file=keys.json)
 *
 * 使用方式：
 *   node scripts/decrypt-backup.js --in=./backup-folder --out=./decrypted-out --key=<BASE64_MASTER_KEY>
 *   node scripts/decrypt-backup.js --in=./backup-folder --out=./decrypted-out --keys=v1:<B64_V1>,v2:<B64_V2>
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const args = process.argv.slice(2).reduce((acc, arg) => {
  const m = arg.match(/^--([^=]+)=(.*)$/);
  if (m) acc[m[1]] = m[2];
  return acc;
}, {});

const INPUT_DIR = args.in ? path.resolve(process.cwd(), args.in) : null;
const OUTPUT_DIR = path.resolve(process.cwd(), args.out || './decrypted-out');

function loadKeyRing() {
  const ring = new Map();
  const singleKey = (args.key || process.env.GAS_APP_MASTER_KEY || '').trim();
  if (singleKey) {
    ring.set('v1', Buffer.from(singleKey, 'base64'));
    ring.set('__default__', Buffer.from(singleKey, 'base64'));
  }

  const keysArg = (args.keys || process.env.GAS_APP_MASTER_KEYS || '').trim();
  if (keysArg) {
    for (const pair of keysArg.split(',')) {
      const idx = pair.indexOf(':');
      if (idx > 0) {
        const kid = pair.slice(0, idx).trim();
        const b64 = pair.slice(idx + 1).trim();
        if (kid && b64) ring.set(kid, Buffer.from(b64, 'base64'));
      }
    }
  }

  if (args['key-file']) {
    const keyFilePath = path.resolve(process.cwd(), args['key-file']);
    const parsed = JSON.parse(fs.readFileSync(keyFilePath, 'utf8'));
    for (const [kid, b64] of Object.entries(parsed)) {
      if (kid && typeof b64 === 'string' && b64.trim()) {
        ring.set(kid.trim(), Buffer.from(b64.trim(), 'base64'));
      }
    }
  }
  return ring;
}

const keyRing = loadKeyRing();

if (!INPUT_DIR || keyRing.size === 0) {
  console.log(
    '用法: node scripts/decrypt-backup.js --in=<備份解壓資料夾> (--key=<Base64主金鑰> | --keys=v1:<B64>,v2:<B64> | --key-file=<keys.json>) [--out=./decrypted-out]'
  );
  process.exit(1);
}

function deriveDomainKeys(masterKeyBuf) {
  const encKey = crypto.createHmac('sha256', masterKeyBuf).update(Buffer.from('GBASE-DOMAIN-ENC-V1', 'utf8')).digest();
  const macKey = crypto.createHmac('sha256', masterKeyBuf).update(Buffer.from('GBASE-DOMAIN-MAC-V1', 'utf8')).digest();
  return { encKey, macKey };
}

function xorKeystream(cipherBuf, encKeyBuf, ivBuf) {
  const totalLen = cipherBuf.length;
  const out = Buffer.alloc(totalLen);
  const blockSize = 32;
  const blockCount = Math.ceil(totalLen / blockSize);

  for (let counter = 0; counter < blockCount; counter++) {
    const counterBytes = Buffer.alloc(4);
    counterBytes.writeUInt32BE(counter, 0);
    const keystreamBlock = crypto.createHmac('sha256', encKeyBuf).update(Buffer.concat([ivBuf, counterBytes])).digest();
    const offset = counter * blockSize;
    const limit = Math.min(blockSize, totalLen - offset);
    for (let i = 0; i < limit; i++) {
      out[offset + i] = cipherBuf[offset + i] ^ keystreamBlock[i];
    }
  }
  return out;
}

function decryptEnvelope(envelope) {
  const kid = envelope.kid || 'v1';
  const version = envelope.v || 1;
  const alg = envelope.alg || 'GAS-HMAC-CTR-SHA256';
  if (version !== 1 || alg !== 'GAS-HMAC-CTR-SHA256') {
    throw new Error(`不支援的加密信封版本或演算法 (v=${version}, alg=${alg})`);
  }

  const masterKeyBuf = keyRing.get(kid) || keyRing.get('__default__');
  if (!masterKeyBuf) {
    throw new Error(`金鑰環中找不到版本 "${kid}" 對應的主金鑰（請透過 --keys=${kid}:<B64> 提供）`);
  }

  const { encKey, macKey } = deriveDomainKeys(masterKeyBuf);
  const ivBuf = Buffer.from(envelope.iv, 'base64');
  const macBuf = Buffer.from(envelope.mac, 'base64');
  const cipherBuf = Buffer.from(envelope.ciphertext, 'base64');
  const headerStr = `${version}|${kid}|${alg}`;

  const expectedMac = crypto
    .createHmac('sha256', macKey)
    .update(Buffer.concat([Buffer.from(headerStr, 'utf8'), ivBuf, cipherBuf]))
    .digest();

  if (macBuf.length !== expectedMac.length || !crypto.timingSafeEqual(macBuf, expectedMac)) {
    throw new Error(`MAC 完整性驗證失敗 (kid=${kid})：主金鑰錯誤或密文已遭竄改`);
  }

  const plainBuf = xorKeystream(cipherBuf, encKey, ivBuf);
  return JSON.parse(plainBuf.toString('utf8'));
}

let decryptedCount = 0;
let copiedCount = 0;
const failures = [];

function processDirectory(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      processDirectory(srcPath, dstPath);
    } else if (entry.name.endsWith('.json')) {
      try {
        const rawText = fs.readFileSync(srcPath, 'utf8');
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object' && parsed.ciphertext && parsed.iv && parsed.mac) {
          const plainObj = decryptEnvelope(parsed);
          const outName = entry.name.endsWith('.enc.json')
            ? entry.name.replace(/\.enc\.json$/, '.decrypted.json')
            : entry.name;
          fs.writeFileSync(path.join(dstDir, outName), JSON.stringify(plainObj, null, 2), 'utf8');
          decryptedCount += 1;
        } else {
          fs.writeFileSync(dstPath, rawText, 'utf8');
          copiedCount += 1;
        }
      } catch (err) {
        failures.push({ file: path.relative(INPUT_DIR, srcPath), reason: err.message });
      }
    } else {
      fs.copyFileSync(srcPath, dstPath);
      copiedCount += 1;
    }
  }
}

processDirectory(INPUT_DIR, OUTPUT_DIR);

if (failures.length > 0) {
  console.error(`⚠️ 部分檔案解密失敗（共 ${failures.length} 筆）：`);
  for (const f of failures) {
    console.error(`   - ${f.file}: ${f.reason}`);
  }
  console.log(`已完成 ${decryptedCount} 個加密檔解密、${copiedCount} 個一般檔複製至: ${OUTPUT_DIR}`);
  process.exit(1);
}

console.log(`✅ 離線備份還原完成！已解密 ${decryptedCount} 個加密檔，複製 ${copiedCount} 個一般檔至: ${OUTPUT_DIR}`);
