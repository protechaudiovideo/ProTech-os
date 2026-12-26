import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { pairedPanel } from '../../server/proposals/consultations/installation-panel-routing';

const destination = 'two dedicated Cat 6 cables together at a single wall plate';
const words = [
  '[01:34] Technician: We’ll pull ' + destination + '. Where will we land these?',
  '[01:39] Client: I have three spare ports in my existing patch panel.',
  '[01:45] Technician: We’ll use two of them. We can run these through the basement.',
].join('\n');

function draft(change: Partial<PrewireRoute> = {}): DraftPlan {
  const pair: PrewireRoute = {
    room: 'Studio',
    endpoint: 'data',
    status: 'new',
    locations: 1,
    cablesPerLocation: 2,
    path: 'from-cabinet',
    access: 'basement',
    transition: false,
    cuts: false,
    evidence: destination,
    ...change,
  };
  return {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: ['Studio'],
    openQuestions: [],
    lines: [],
    labor: [],
    prewire: [pair],
    finished: true,
  };
}

describe('two runs between a plate and a retained panel', () => {
  it('ties the work to the confirmed route without copying names or changing quantities', () => {
    const plan = draft();
    const prior = structuredClone(plan);
    const copy = pairedPanel(plan, words);
    expect(copy).toContain('two Cat 6 cables through the basement');
    expect(copy).toContain('one two-port wall plate');
    expect(copy).toContain('two available ports');
    expect(copy).not.toMatch(/technician|client|studio|cabinet|three|01:34/i);
    expect(plan).toEqual(prior);
  });

  it('keeps future work by a third party separate from the confirmed runs', () => {
    const plan = draft();
    plan.prewire!.push({
      ...plan.prewire![0],
      status: 'others',
      room: 'Outbuilding',
      locations: null,
      cablesPerLocation: null,
    });
    const text = words + '\nClient: I was thinking of a camera there. Hold off on that.';
    expect(pairedPanel(plan, text)).toContain('two available ports');
  });

  it.each([
    { provisional: true },
    { status: 'unknown' },
    { status: 'others' },
    { endpoint: 'ap' },
    { access: 'open' },
    { locations: 2, cablesPerLocation: 1 },
    { cablesPerLocation: null },
    { cablesPerLocation: 3 },
    { evidence: 'invented consultation text' },
  ] satisfies Partial<PrewireRoute>[])('requires an exact approved route (%#)', (change) => {
    expect(pairedPanel(draft(change), words)).toBeUndefined();
  });

  it.each([
    words + '\nOwner: Use a second plate.',
    'Owner: I already have a wall plate.\n' + words,
    words + '\nOwner: Leave out the plate and the box.',
    words + '\nOwner: Actually the panel is full.',
    words + '\nOwner: I’ll provide the jacks and plate.',
    words + '\nOwner: We’re putting in a new patch panel.',
    words + '\nOwner: Make that three.',
    words + '\nOwner: Only one port is free.',
    words + '\nOwner: Don’t use the basement.',
    words + '\nOwner: Let’s use the attic instead.',
    words + '\nOwner: Hold off on that.',
    words + '\nPrivate: Cancel the second line.',
    words.replace('three spare ports', 'one spare port'),
    words.replace('three spare ports', 'no spare ports'),
    words.replace('I have three spare', 'I might have three spare'),
    words.replace('use two of them', 'use one of them'),
    words.replace('We’ll use', 'We might use'),
    words.replace('through the basement', 'through the attic'),
    words.replace('patch panel', 'network switch'),
    words.replace('Client:', 'Technician:'),
    words.replace('Technician: We’ll use', 'Owner: We’ll use'),
    words + '\n' + words,
  ])('holds conflicting or uncorroborated scope (%#)', (text) => {
    expect(pairedPanel(draft(), text)).toBeUndefined();
  });
});
