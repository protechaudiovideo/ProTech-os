import { z } from 'zod';

// Customer documents never accept instructions, HTML, internal notes or an arbitrary URL.
// A label may originate in a catalog import. Discard the whole label on ambiguity.
const restricted =
  /(?:\b(?:private|internal|staff|wholesale|buy|dealer|pricing|paid|payment|billing|profit|costs?|markup|margins?|prices?|discount|vendor|password|passphrase|passcode|passwd|pwd|secret|credential|username|token|api.?key|pin|ssid|login|ovrc|rma|notes?|usd|mac|ip)\b|[\p{Sc}<>=@\r\n:]|(?:\d{1,3}\.){3}\d{1,3}|https?|[a-f\d]{2}(?:-[a-f\d]{2}){5})/iu;
export function guideLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const label = raw.normalize('NFKC').trim();
  return label && label.length <= 150 && !restricted.test(label) && /^[\p{L}\p{N}\p{M} .°#'+()&/×"_-]+$/u.test(label)
    ? label
    : null;
}

export function publicGuideLink(raw: unknown) {
  if (
    typeof raw !== 'string' ||
    raw.length > 350 ||
    !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[a-z0-9._~/-]*)?$/i.test(raw)
  )
    return null;
  try {
    const url = new URL(raw);
    if (
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(url.hostname) ||
      /(?:^|\.)(?:os\.protechaudiovideo\.com|protech-os-demo\.vercel\.app|drive\.google\.com|dropbox\.com|notion\.so)$/.test(
        url.hostname,
      ) ||
      /(?:\/(?:api|admin|private|portal|sign|pay|login|oauth|auth)(?:\/|$)|token|password|secret|[a-z0-9_-]{48,})/i.test(
        url.pathname,
      )
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

export const guideUrl = z
  .string()
  .trim()
  .refine((v) => !!publicGuideLink(v), 'Use a public HTTPS link without a login, private token, query or fragment.');
export const reference = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(/^[\p{L}\p{N} .#_/-]+$/u, 'Enter a document reference, without a link or credentials.')
  .refine((v) => !restricted.test(v) && !v.includes('//'), 'Use a reference only. Leave private information out.');
