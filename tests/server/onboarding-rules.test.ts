// Onboarding (docs/features/onboarding.md): the pure rules ported from Launchpad's unit tests (tests/unit.test.ts @ 49edc44):
// grading, path dependency validation, the curriculum's own consistency check, safe links, secrets and financial terms.
import { describe, expect, it } from 'vitest';
import { grade } from '../../server/onboarding/quiz';
import { validateDependencies } from '../../server/onboarding/enrollment';
import { photoGuidance, photoQuestions } from '../../server/onboarding/photo-guidance';
import { APPS, CONTENT, MODULE_APPS, onboardingWebUrl, photosTool, photoToolGuidance, TEMPLATES, validateCurriculum } from '../../server/onboarding/curriculum';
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

  it('keeps the legacy Photos access key and uses the internal route for new and default assignments only', () => {
    const tool = APPS.find(a => a.key === 'companycam');
    expect(tool).toMatchObject({ name: 'Photos', webUrl: '/photos', setupInstructions: photosTool.setup });
    expect(JSON.stringify(CONTENT)).not.toMatch(/companycam/i);
    const checks = TEMPLATES.flatMap(t => t.items).filter(i => i.appKey === 'companycam');
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every(i => i.key === 'app-companycam' && i.title === 'Check Photos access')).toBe(true);
    const root = 'https://app.companycam.com';
    expect(onboardingWebUrl('companycam', root)).toBe('/photos');
    expect(onboardingWebUrl('companycam', root + '/')).toBe('/photos');
    expect(onboardingWebUrl('other', root)).toBe(root);
    expect(onboardingWebUrl('companycam', root + '/training')).toBe(root + '/training');
    const custom = { key: 'companycam', setupInstructions: 'My instructions', troubleshooting: 'Ask the office' };
    expect(photoToolGuidance(custom)).toEqual(custom);
    const oldSetup = '1. Accept the CompanyCam invitation.\n2. Install the mobile app and sign in.\n3. Find the training project (if shared) and check you can see it.';
    const stored = { ...custom, setupInstructions: oldSetup + '\n\n' + photosTool.setup.split('\n\n')[1] };
    expect(photoToolGuidance(stored)).toEqual({ ...custom, setupInstructions: photosTool.setup });
    expect(stored.setupInstructions).toContain(oldSetup);
  });

  it('updates only exact unreviewed starter guidance, keeping stored content, IDs and custom guidance intact', () => {
    const oldLine = 'I check the CompanyCam project before uploading';
    const custom = 'Keep the original CompanyCam audit records';
    const base: Parameters<typeof photoGuidance>[0] = {
      id: 'starter', contentItemId: 'lesson', title: 'Job photos', estimatedMinutes: 5, passMark: 80, sources: [],
      summary: null, whyItMatters: null, reviewedAt: null, reviewedByName: null, changeNote: null,
      ownerApprovedAt: null, ownerApprovedById: null, ownerApprovedByName: null,
      publishedAt: new Date(), retiredAt: null, createdAt: new Date(), updatedAt: new Date(),
      version: 1, status: 'published', publishedByName: 'Launchpad starter curriculum', ownerApproved: false,
      blocks: [{ type: 'checklist', items: [{ id: 'check', text: oldLine }, { id: 'custom', text: custom }] }],
      steps: [], rubric: [],
    };
    expect(photoGuidance(base).blocks).toEqual([{ type: 'checklist', items: [
      { id: 'check', text: 'I check the project in Photos before uploading' }, { id: 'custom', text: custom },
    ] }]);
    expect(JSON.stringify(base.blocks)).toContain(oldLine);
    for (const change of [{ version: 2 }, { status: 'retired' }, { publishedByName: 'Manager' }, { ownerApproved: true }]) {
      const managed = { ...base, ...change };
      expect(photoGuidance(managed)).toBe(managed);
    }
    const options = [{ id: 'a', text: 'Check the CompanyCam project matches the job' }];
    expect(photoQuestions([{ id: 'q', scenario: null, options }])).toEqual([
      { id: 'q', scenario: null, options: [{ id: 'a', text: 'Check the project in Photos matches the job' }] },
    ]);
    expect(options[0].text).toContain('CompanyCam');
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
