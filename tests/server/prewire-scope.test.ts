import { describe, expect, it } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import { installationScope } from '../../server/proposals/consultations/installation-scope';
import { applyPrewireScope, reconcileWiringScope } from '../../server/proposals/consultations/prewire-scope';

function draft(): DraftPlan {
  return {
    title: 'Home network',
    summary: 'Extend Wi-Fi coverage.',
    scope: 'Install the access point.',
    assumptions: ['Provide access to the attic.'],
    rooms: ['Hall'],
    lines: [],
    labor: [{ key: 'task-cable', description: 'Pull cable', hours: 1, room: 'Hall', note: '' }],
    openQuestions: [],
    finished: true,
  };
}

const retrofit = { newRuns: true, cutsPossible: true };

it('distinguishes routing an inspected local interconnect from offering a new pull', () => {
  const plan = draft();
  const lead = {
    room: 'Listening area',
    status: 'reuse' as const,
    locations: 1,
    cablesPerLocation: 1,
    endpoint: 'other' as const,
    path: '',
    access: 'finished' as const,
    cuts: false,
    transition: false,
    evidence: 'Reuse the inspected stereo lead.',
  };
  const work = 'Connect the deck with your existing stereo RCA cable. Route the cable behind the console.';
  const check = (text: string, routes: DraftPlan['prewire'] = [lead]) => {
    const messages: string[] = [];
    plan.prewire = routes;
    plan.scope = text;
    reconcileWiringScope(plan, undefined, false, (q) => messages.push(q));
    return messages;
  };
  expect(check(work)).toEqual([]);
  expect(plan.scope).toBe(work);
  expect(check(work, [])).toHaveLength(1);
  expect(check(work, [{ ...lead, status: 'unknown' }])).toHaveLength(1);
  expect(check(work, [{ ...lead, cuts: true }])).toHaveLength(1);
  expect(check(work, [lead, lead])).toHaveLength(1);
  expect(check(work.replace('existing', 'new'))).toHaveLength(1);
  expect(check(work.replace('behind the console', 'through the wall'))).toHaveLength(1);
  expect(check(work + ' Pull a data cable into the closet.')).toHaveLength(1);
  expect(plan.scope).toBe(work);
});

it('preserves the benefit of wireless presentation without overlooking a separate unpriced pull', () => {
  const plan = draft();
  const benefit = 'Present wirelessly without running a laptop cable across the room.';
  plan.summary = benefit;
  plan.scope = 'Show slides without having to pull a long presentation cable.';
  const review = () => reconcileWiringScope(plan, undefined, false, (q) => plan.openQuestions.push(q));
  review();
  expect(plan.summary).toBe(benefit);
  expect(plan.scope).toContain('Show slides');
  expect(plan.openQuestions).toEqual([]);
  plan.scope = 'Show slides without running a laptop cable and pull two new data cables.';
  review();
  expect(plan.summary).toBe(benefit);
  expect(plan.scope).toBe('');
  expect(plan.openQuestions).toEqual([expect.stringContaining('Reconcile unpriced wiring')]);
});

describe('prewire scope and client repairs', () => {
  it('discloses cuts and offers a separate estimate without adding labor or an internal question', () => {
    const plan = draft();
    applyPrewireScope(plan, 'Pull cable to the upstairs room.', retrofit);
    applyPrewireScope(plan, 'Pull cable to the upstairs room.', retrofit);
    expect(plan.assumptions).toEqual([expect.stringContaining('access cuts'), 'Provide access to the attic.']);
    expect(plan.assumptions[0]).toContain('your responsibility');
    expect(plan.assumptions[0]).toContain('excluded from this price');
    expect(plan.assumptions[0]).toContain('separate estimate');
    expect(plan).toMatchObject({ finished: true, openQuestions: [], labor: draft().labor, lines: [] });
  });

  it.each([
    'Please include patching and painting.',
    'Can you quote drywall repair?',
    'Could ProTech patch it and paint?',
    'We want a separate estimate to patch the access holes.',
  ])('flags a repair request once for review without charging for it (%s)', (request) => {
    const plan = draft();
    applyPrewireScope(plan, request, retrofit);
    applyPrewireScope(plan, request, retrofit);
    expect(plan).toMatchObject({ finished: false, labor: draft().labor, lines: [] });
    expect(plan.openQuestions).toEqual([expect.stringContaining('separate estimate')]);
  });

  it.each([
    'Can you recommend a painter for drywall repair?',
    'Please do not include patching and painting.',
    'Can you install the patch panel? We will handle drywall repairs ourselves.',
  ])('keeps client arrangements and referrals out of scope (%s)', (transcript) => {
    const plan = draft();
    applyPrewireScope(plan, transcript, retrofit);
    expect(plan.openQuestions).toEqual([]);
    expect(plan.assumptions[0]).not.toMatch(/subcontract|referral|painter/i);
  });

  it('removes generated promises from the client copy and flags them for review', () => {
    const plan = draft();
    plan.title = 'Drywall repair and Wi-Fi';
    plan.summary += ' We will patch the holes.';
    plan.scope += '\nProTech will patch and paint.\nTest all cables.';
    plan.assumptions.push('Drywall repairs included.');
    applyPrewireScope(plan, '', retrofit);
    expect(plan.title).toBe('Installation estimate');
    expect(plan.summary).toBe(draft().summary);
    expect(plan.scope).toBe('Install the access point.\nTest all cables.');
    expect(plan.assumptions).toHaveLength(2);
    expect(plan.openQuestions).toEqual([expect.stringContaining('outside the wiring allowance')]);
  });

  it('preserves a wiring instruction when removing a repair commitment in the same sentence', () => {
    const plan = draft();
    plan.scope = 'Install the access point and patch the wall.';
    plan.assumptions = ['ProTech will hire a painter.'];
    applyPrewireScope(plan, '', retrofit);
    expect(plan.scope).toBe('Install the access point.');
    expect(plan.assumptions).toEqual([expect.stringContaining('excluded from this price')]);
  });

  it('keeps a single exclusion when repairing generated copy on open framing jobs', () => {
    const plan = draft();
    plan.scope += ' Patching and painting by the client.';
    const framing = { newRuns: true, cutsPossible: false };
    applyPrewireScope(plan, '', framing);
    applyPrewireScope(plan, '', framing);
    expect(plan.scope).toBe(draft().scope);
    expect(plan.assumptions[0]).toContain('your responsibility');
    expect(plan.assumptions[0]).not.toContain('access cuts');
    expect(plan.openQuestions).toHaveLength(0);
  });

  it('leaves reuse, open framing, unrelated painting and patch equipment alone', () => {
    const plan = draft();
    plan.scope = 'Add a patch panel and paintable grilles.';
    const original = structuredClone(plan);
    applyPrewireScope(plan, 'How much for whole house painting?', { newRuns: true, cutsPossible: false });
    applyPrewireScope(plan, 'Use existing cables.', { newRuns: false, cutsPossible: true });
    expect(plan).toEqual(original);
  });
});

it('holds unpriced routing promises even when spare cables serve future equipment', () => {
  const plan = draft();
  plan.labor = [];
  plan.scope = 'Pull new wiring now and protect the future-use cables. Install the network.';
  plan.summary = 'Wire the renovated home.';
  plan.prewire = [{ room: 'Hall', status: 'unknown', endpoint: 'data', path: '', access: 'finished',
    cuts: false, transition: false, evidence: 'Confirm the hall on the floor plan.', locations: 1, cablesPerLocation: 1 }];
  reconcileWiringScope(plan, undefined, false, q => plan.openQuestions.push(q));
  expect(plan.scope).toBe('Install the network.');
  expect(plan.openQuestions).toEqual([expect.stringContaining('Reconcile unpriced wiring')]);
  installationScope(plan, 'Confirm the hall on the floor plan.');
  expect(plan.scope).toContain('unpriced');
  expect(plan.summary).toContain('pending');
  expect(plan.finished).toBe(false);
  expect(plan.prewire).toHaveLength(1);
  expect(plan.labor).toEqual([]);
});

it('keeps the confirmed part of a mixed wiring job and leaves future work deferred', () => {
  const plan = draft();
  plan.scope = 'Pull two data cables now for future use. Future wiring to the shed is deferred.';
  const messages: string[] = [];
  reconcileWiringScope(plan, { newRuns: 2 }, false, q => messages.push(q));
  expect(plan.scope).toContain('Pull two data cables');
  expect(plan.scope).toContain('deferred');
  expect(messages).toEqual([]);
});

it('separates a device position at a tested network drop from a promise to install cable', () => {
  const review = (text: string) => {
    const plan = draft();
    plan.scope = text;
    reconcileWiringScope(plan, undefined, false, q => plan.openQuestions.push(q));
    return plan;
  };
  for (const text of [
    'Install the access point on the tested Ethernet drop.',
    'Install two cameras at the verified network drops.',
    'Provide the intercom using our working data line.',
  ]) {
    expect(review(text)).toMatchObject({ scope:text, openQuestions:[] });
  }
  for (const text of [
    'Install new drops at the working network lines.',
    'Install the access point on the tested Ethernet drop and pull two cables.',
    'Run cable for two cameras at the verified network drops.',
    'Install a tested Ethernet drop.',
  ]) expect(review(text).openQuestions).toContainEqual(expect.stringContaining('unpriced wiring'));
});
