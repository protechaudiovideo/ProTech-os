import { describe, expect, it } from 'vitest';
import { newRecoveryCodes, newSecret, recoveryHash, totp, verifyTotp } from '../../server/auth/totp';

// Base32 of the ASCII key "12345678901234567890" in RFC 6238 Appendix B.
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP', () => {
  it('generates fresh 160-bit Base32 secrets', () => {
    const generated = newSecret();
    expect(generated).toMatch(/^[A-Z2-7]{32}$/);
    expect(generated).not.toBe(newSecret());
    expect(totp(generated, 1)).toMatch(/^\d{6}$/);
  });

  it.each([
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ] as const)('matches the six low digits of the RFC 6238 SHA-1 vector at %i seconds', (seconds, code) => {
    const step = Math.floor(seconds / 30);
    expect(totp(secret, step)).toBe(code);
    expect(verifyTotp(secret, code, null, seconds * 1000)).toBe(step);
  });

  it('accepts exactly one neighboring step in each direction', () => {
    const code = totp(secret, 3);
    expect(verifyTotp(secret, code, null, 59_999)).toBeNull();
    expect(verifyTotp(secret, code, null, 60_000)).toBe(3);
    expect(verifyTotp(secret, code, null, 90_000)).toBe(3);
    expect(verifyTotp(secret, code, null, 149_999)).toBe(3);
    expect(verifyTotp(secret, code, null, 150_000)).toBeNull();
    expect(verifyTotp(secret, '755224', null, 0)).toBe(0);
  });

  it('rejects replay and older steps, including after accepting a fast clock', () => {
    const accepted = verifyTotp(secret, totp(secret, 4), null, 90_000);
    expect(accepted).toBe(4);
    expect(verifyTotp(secret, totp(secret, 4), accepted, 90_000)).toBeNull();
    expect(verifyTotp(secret, totp(secret, 4), accepted, 120_000)).toBeNull();
    expect(verifyTotp(secret, totp(secret, 3), accepted, 120_000)).toBeNull();
    expect(verifyTotp(secret, totp(secret, 5), accepted, 150_000)).toBe(5);
  });

  it('rejects invalid and malformed codes without coercion', () => {
    for (const code of ['', '28708', '28708x', '2870820', '287 082', '２８７０８２', '287083']) {
      expect(verifyTotp(secret, code, null, 59_000)).toBeNull();
    }
  });
});

describe('recovery codes', () => {
  it('issues eight distinct grouped codes per set, with a different hash for each', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(8);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/);
      expect(recoveryHash(code)).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(new Set([...codes, ...newRecoveryCodes()].map(recoveryHash)).size).toBe(16);
  });

  it('allows case, spacing and hyphen variations without ignoring other changes', () => {
    const hash = recoveryHash('AB23C-DEF45-GH67J-KLM89');
    expect(recoveryHash(' ab23c def45 gh67j klm89\n')).toBe(hash);
    expect(recoveryHash('AB23CDEF45GH67JKLM89')).toBe(hash);
    expect(recoveryHash('AB23C-DEF45-GH67J-KLM88')).not.toBe(hash);
    expect(recoveryHash('AB23C.DEF45.GH67J.KLM89')).not.toBe(hash);
  });
});
