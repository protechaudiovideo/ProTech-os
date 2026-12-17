import { hash, verify } from '@node-rs/argon2';

export const MIN_PASSWORD_LENGTH = 12;
export const PASSWORD_LIFETIME = 365 * 864e5;

export function passwordExpiry(changedAt: Date | null) {
  return new Date(changedAt ? changedAt.getTime() + PASSWORD_LIFETIME : 0);
}

export function passwordProblem(pw: string): string | null {
  if ([...pw].length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > 200) return 'That password is too long.';
  if (!/[\p{P}\p{S}]/u.test(pw)) return 'Include a special character, such as ! or #.';
  return null;
}

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });

export async function verifyPassword(stored: string | null, pw: string): Promise<boolean> {
  if (!stored) return false;
  try {
    return await verify(stored, pw);
  } catch {
    return false;
  }
}

/** Hash used to spend the same time when the email is unknown, so timing does not reveal accounts. */
let dummy: string | undefined;
export async function dummyVerify(pw: string) {
  dummy ??= await hashPassword('protech-os-dummy-password');
  await verifyPassword(dummy, pw);
}
