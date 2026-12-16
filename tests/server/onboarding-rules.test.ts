// Onboarding (docs/features/onboarding.md): the pure rules ported from Launchpad's unit tests (tests/unit.test.ts @ 49edc44):
// grading, path dependency validation, the curriculum's own consistency check, safe links, secrets and financial terms.
import { describe, expect, it } from 'vitest';
import { grade } from '../../server/onboarding/quiz';
import { validateDependencies } from '../../server/onboarding/enrollment';
import { APPS, CONTENT, MODULE_APPS, onboardingWebUrl, TEMPLATES, validateCurriculum } from '../../server/onboarding/curriculum';
import { looksSecret, safeHttpUrl } from '../../server/onboarding/common';
import { sensitiveHits } from '../../server/onboarding/content';

describe('onboarding rules', () => {
  it('grading: exact match per question, pass mark, and a missed critical question fails', () => {
    const qs = [
      { id: 'q1', correctOptionIds: ['a'], explanation: '', critical: false },
      { id: 'q2', correctOptionIds: ['b', 'c'], explanation: '', critical: true },
    ];
    expect(grade(qs, { q1: ['a'], q2: ['c', 'b'] }, 80)).toMatchObject({ scorePercent: 100, passed: true });
    expect(grade(qs, { q1: ['a'], q2: ['b'] }, 50)).toMatchObject({ scorePercent: 50, passed: false, criticalMissed: true });
    expect(grade(qs, { q1: ['a', 'b'], q2: ['b', 'c'] }, 50)).toMatchObject({ scorePercent: 50, passed: true });
    expect(grade([], {}, 0).passed).toBe(false);
  });

  it('path dependencies: unknown keys, self-references and cycles are refused', () => {
    expect(validateDependencies([{ key: 'a', prerequisiteKeys: [] }, { key: 'b', prerequisiteKeys: ['a'] }])).toBeNull();
    expect(validateDependencies([{ key: 'a', prerequisiteKeys: ['zz'] }])).toMatch(/unknown/);
    expect(validateDependencies([{ key: 'a', prerequisiteKeys: ['a'] }])).toMatch(/itself/);
    expect(validateDependencies([{ key: 'a', prerequisiteKeys: ['b'] }, { key: 'b', prerequisiteKeys: ['a'] }])).toMatch(/cycle/);
  });

  it('the seeded curriculum is consistent: 43 items, no module apps, no financial terms in titles', () => {
    expect(validateCurriculum()).toEqual([]);
    expect(CONTENT).toHaveLength(43);
    for (const a of APPS) expect(MODULE_APPS.has(a.key)).toBe(false);
    for (const t of TEMPLATES) for (const i of t.items) expect(i.appKey && MODULE_APPS.has(i.appKey)).toBeFalsy();
    for (const c of CONTENT) expect(sensitiveHits(c.title)).toEqual([]);
    expect(JSON.stringify(CONTENT)).not.toMatch(/replit\.app|Launchpad badge/);
  });

  it.each([
    ['protech-projects', 'protechprojects', '/jobs'],
    ['protech-time-track', 'protechtimetrack', '/timeclock'],
    ['protech-inventory', 'protechinventory', '/inventory'],
    ['protrack', 'protechtracker', '/protrack'],
  ])('opens old %s assignments in the current OS while preserving custom links', (key, host, path) => {
    const root = `https://${host}.replit.app`;
    expect(onboardingWebUrl(key, root)).toBe(path);
    expect(onboardingWebUrl(key, root + '/')).toBe(path);
    expect(onboardingWebUrl('external', root)).toBe(root);
    for (const custom of [null, path, root + '/training', root + '/?custom', 'https://example.org/']) {
      expect(onboardingWebUrl(key, custom)).toBe(custom);
    }
  });

  it('links: http(s) only, never credentials in the URL', () => {
    expect(safeHttpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('https://user:pw@example.com/')).toBeNull();
    expect(safeHttpUrl('  ')).toBeNull();
  });

  it('secrets and financial terms are recognised', () => {
    expect(looksSecret('the gate code is 1234')).toBe(true);
    expect(looksSecret('password: hunter22')).toBe(true);
    expect(looksSecret('my CompanyCam invite expired')).toBe(false);
    expect(sensitiveHits('Dealer cost and margin')).toHaveLength(2);
    expect(sensitiveHits('Mount the TV level')).toEqual([]);
  });
});
