import { describe, expect, it } from 'vitest';
import { canSignIn, canUseLink } from '../../server/auth/invite-acceptance';

describe('sign-in policy for admin invitations', () => {
  const legacy = { isActive: true, authMethod: null, inviteAcceptedAt: null };
  const accepted = new Date('2026-01-01');

  it('keeps both existing sign-in methods on legacy accounts', () => {
    expect(canSignIn(legacy, 'google')).toBe(true);
    expect(canSignIn(legacy, 'password')).toBe(true);
    expect(canUseLink(legacy, 'reset', 'password')).toBe(true);
    expect(canUseLink(legacy, 'reset', 'google')).toBe(false);
  });

  for (const method of ['google', 'password'] as const) {
    const other = method === 'google' ? 'password' : 'google';
    const pending = { ...legacy, authMethod: method };
    const active = { ...pending, inviteAcceptedAt: accepted };

    it(`requires a valid ${method} invitation before login or session access`, () => {
      expect(canSignIn(pending)).toBe(false);
      expect(canSignIn(pending, method)).toBe(false);
      expect(canSignIn(pending, other)).toBe(false);
      expect(canUseLink(pending, 'invite', method)).toBe(true);
      expect(canUseLink(pending, 'invite', other)).toBe(false);
      expect(canUseLink(pending, 'reset', 'password')).toBe(false);
      expect(canUseLink(pending, 'unknown')).toBe(false);
    });

    it(`enforces ${method} only after acceptance and prevents repeat invitations`, () => {
      expect(canSignIn(active)).toBe(true);
      expect(canSignIn(active, method)).toBe(true);
      expect(canSignIn(active, other)).toBe(false);
      expect(canUseLink(active, 'invite', method)).toBe(false);
      expect(canUseLink(active, 'reset', 'password')).toBe(method === 'password');
    });

    it(`refuses inactive ${method} accounts even with an outstanding link`, () => {
      for (const account of [legacy, pending, active]) {
        const disabled = { ...account, isActive: false };
        expect(canSignIn(disabled)).toBe(false);
        expect(canUseLink(disabled, 'invite', method)).toBe(false);
        expect(canUseLink(disabled, 'reset', 'password')).toBe(false);
      }
    });
  }
});
