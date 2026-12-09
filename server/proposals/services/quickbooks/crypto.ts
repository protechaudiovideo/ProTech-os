import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Authenticated encryption for the QuickBooks token bundle.
 * AES-256-GCM, random 12-byte IV, versioned ciphertext "v1:<iv>:<ciphertext>:<tag>" (base64url),
 * additional authenticated data bound to the owning tenant. Tampering, a wrong key or a
 * different tenant all fail authentication.
 */
export interface QboTokenBundle {
  accessToken: string;
  refreshToken: string;
  /** ISO instant. */
  accessExpiresAt: string;
  /** ISO instant (rolling refresh-token expiry) or null when Intuit did not report one. */
  refreshExpiresAt: string | null;
  realmId: string;
}

export class QboCryptoError extends Error {}

const VERSION = 'v1';

function aad(tenantId: string): Buffer {
  return Buffer.from(`fieldline.qbo.${VERSION}:${tenantId}`, 'utf8');
}

export function encryptTokenBundle(key: Buffer, tenantId: string, bundle: QboTokenBundle): string {
  if (key.length !== 32) throw new QboCryptoError('Encryption key must be 32 bytes');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(tenantId));
  const ct = Buffer.concat([cipher.update(JSON.stringify(bundle), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), ct.toString('base64url'), tag.toString('base64url')].join(':');
}

export function decryptTokenBundle(key: Buffer, tenantId: string, payload: string): QboTokenBundle {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new QboCryptoError('Unsupported token ciphertext version');
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const ct = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('bad lengths');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad(tenantId));
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(pt) as QboTokenBundle;
    if (typeof parsed.accessToken !== 'string' || typeof parsed.refreshToken !== 'string' || typeof parsed.realmId !== 'string') throw new Error('bad shape');
    return parsed;
  } catch {
    throw new QboCryptoError('Stored QuickBooks credentials could not be decrypted (wrong key, wrong owner or tampered data).');
  }
}
