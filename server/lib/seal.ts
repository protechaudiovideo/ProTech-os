// Encryption at rest for the few answers that are secrets (alarm codes, Wi-Fi and account
// passwords; audit A-INT-01). AES-256-GCM with DATA_ENCRYPTION_KEY (32 bytes, base64).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../env';
import { badRequest } from './http';

function key(mfa?: string): Buffer | null {
  const raw = mfa ? env().MFA_ENCRYPTION_KEY ?? env().DATA_ENCRYPTION_KEY : env().DATA_ENCRYPTION_KEY;
  if (!raw) return null;
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded.');
  return k;
}

export const sealingConfigured = () => Boolean(env().DATA_ENCRYPTION_KEY);

export function seal(value: unknown, mfaUser?: string): string {
  const k = key(mfaUser);
  if (!k) throw badRequest('Saving codes and passwords needs DATA_ENCRYPTION_KEY to be set.', 'not_configured');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  if (mfaUser) c.setAAD(Buffer.from('protech-mfa:' + mfaUser));
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function unseal<T>(sealed: string | null | undefined, fallback: T, mfaUser?: string): T {
  if (!sealed) return fallback;
  const k = key(mfaUser);
  if (!k) return fallback;
  const [iv, tag, data] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', k, iv!);
  if (mfaUser) d.setAAD(Buffer.from('protech-mfa:' + mfaUser));
  d.setAuthTag(tag!);
  return JSON.parse(Buffer.concat([d.update(data!), d.final()]).toString('utf8')) as T;
}
