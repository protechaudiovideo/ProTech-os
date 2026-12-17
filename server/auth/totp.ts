import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual, sha256 } from '../lib/crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

// Each symbol takes five independent bits. Both alphabets have 32 symbols.
function randomSymbols(length: number, alphabet: string): string {
  return Array.from(randomBytes(length), byte => alphabet[byte & 31]).join('');
}

export function newSecret(): string {
  return randomSymbols(32, BASE32);
}

function decodeSecret(secret: string): Buffer {
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error('Invalid TOTP secret');
  const key = Buffer.alloc(20);
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const symbol of secret) {
    value = (value << 5) | BASE32.indexOf(symbol);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[index++] = (value >>> bits) & 0xff;
    }
  }
  return key;
}

// RFC 6238 with the dynamic truncation from RFC 4226 section 5.3.
export function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeSecret(secret)).update(counter).digest();
  const offset = digest[19] & 0x0f;
  const value = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, '0');
}

/** The caller must atomically advance the stored step before granting access. */
export function verifyTotp(
  secret: string,
  code: string,
  lastStep: number | null,
  nowMs = Date.now(),
): number | null {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const current = Math.floor(nowMs / STEP_MS);
  let matched: number | null = null;
  // Compare the full window and keep the latest step if two codes coincide.
  for (const step of [current - 1, current, current + 1]) {
    if (step >= 0 && safeEqual(totp(secret, step), code)) matched = step;
  }
  return matched !== null && (lastStep === null || matched > lastStep) ? matched : null;
}

export function newRecoveryCodes(): string[] {
  // Omit ambiguous I, O, 1 and 0. Each code carries 100 random bits.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 8 }, () => {
    const code = randomSymbols(20, alphabet);
    return code.match(/.{5}/g)!.join('-');
  });
}

/** Store only these hashes and consume the matching hash atomically on use. */
export function recoveryHash(code: string): string {
  return sha256(code.replace(/[\s-]/g, '').toUpperCase());
}
