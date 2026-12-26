import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Work } from '../../server/proposals/consultations/installation-scope';
import { feedHandoff, readyExistingFeed } from '../../server/proposals/consultations/installation-ready-feed';
import { fieldCommitments } from '../../server/proposals/consultations/installation-visit-scope';
import { holdOutletParts } from '../../server/proposals/consultations/installation-outlets';
import { quoteWithdrawalReason } from '../../server/proposals/consultations/quote-withdrawal';

const ap = 'Cat6 is active, a port for each, PoE is working.';
const cam = 'We had the electrician pull cable to these positions.';
const working = ["They're all tested, PoE is available.", 'No new cables.'];
function route(evidence = ap, endpoint: PrewireRoute['endpoint'] = 'ap'): PrewireRoute {
  return {
    room: 'Lounge',
    status: 'unknown',
    endpoint,
    evidence,
    locations: null,
    cablesPerLocation: null,
    access: 'unknown',
    path: '',
    transition: false,
    cuts: false,
  };
}
const existing = (r: PrewireRoute) => ({ ...r, status: 'reuse' as const, locations: 1, cablesPerLocation: 1 });
const plan = () => ({ lines: [], labor: [], openQuestions: [], finished: true }) as unknown as DraftPlan;
const e = (name: string, quantity: number) => ({ name, model: '', quantity }) as DraftPlan['lines'][number];
describe('review of reuse against a second record for the same feed', () => {
  it('requires a matching approved statement', () => {
    expect(readyExistingFeed(route(), ap, [ap])).toBe(true);
    expect(readyExistingFeed(route(), ap, [])).toBe(false);
    expect(readyExistingFeed(route(), cam, [cam])).toBe(false);
    expect(readyExistingFeed(route(cam, 'camera'), cam, [cam, ...working])).toBe(true);
    for (const s of working) expect(readyExistingFeed(route(cam, 'camera'), cam, [cam, s])).toBe(false);
  });
  it.each([
    'A cable failed.',
    'There is a damaged port.',
    'Maybe we need a new line.',
    'Pull two cables there.',
    'Two bad cables here.',
    'Forget that.',
    'An additional line.',
    'Need a new drop.',
    'The feeds are unverified.',
  ])('keeps the engineering hold after %s', (text) => expect(readyExistingFeed(route(), ap, [ap, text])).toBe(false));
  it.each([
    { cuts: true },
    { transition: true },
    { provisional: true },
    { room: '' },
    { path: 'chase' },
    { cablesPerLocation: 3 },
    { locations: 2 },
    { status: 'others' as const },
    { status: 'new' as const },
  ])('does not override %o', (o) => expect(readyExistingFeed({ ...route(), ...o }, ap, [ap])).toBe(false));
  it.each(['If ', 'Maybe ', 'It was an example. ', 'Not true. '])('excludes uncertain statements', (prefix) => {
    const s = prefix + ap;
    expect(readyExistingFeed(route(s), s, [s])).toBe(false);
  });
  const handoff = (role: 'ap' | 'camera', source: string, unconfirmed = false) => {
    const r = route('', role);
    const text: string[] = [];
    feedHandoff([{ role } as Work], [unconfirmed ? r : existing(r)], source, (_, s) => text.push(s));
    return text.join(' ');
  };
  const exchange =
    "Ben: The router and switch can stay. We are leaving the other one. We're taking these down.\nHomeowner: Keep the old units for us.";
  const clip =
    "Manager: We have a recorder and the managers need playback.\nBen: We'll adopt them on your NVR. I'll show you how to find recordings and export a clip.";
  it('requires both the request and agreement, and no contrary instruction', () => {
    expect(handoff('ap', exchange)).toContain('set aside');
    expect(handoff('camera', clip)).toContain('export a clip');
    expect(handoff('ap', exchange, true)).toBe('');
    expect(handoff('camera', clip, true)).toBe('');
    expect(handoff('ap', exchange + '\nOwner: Discard them.')).toBe('');
    expect(handoff('camera', clip + "\nManager: Don't export.")).toBe('');
    expect(handoff('camera', clip.split('\n')[1])).toBe('');
  });
  it('discloses an included session only inside a verified visit', () => {
    const comments = (duration: number, text: string, accepted = true) => {
      const items: string[] = [];
      fieldCommitments(
        [{ role: 'camera' }],
        (k) => accepted && k === 'crew-total',
        (_, s) => items.push(s),
        text,
        duration,
      );
      return items.join(' ');
    };
    const included = 'Installer: This includes 30 minutes for your practice.';
    expect(comments(3, included)).toContain('30 minutes');
    expect(comments(0.25, included)).not.toContain('30 minutes');
    expect(comments(3, included, false)).toBe('');
    expect(comments(3, included + '\nManager: Skip the training.')).toBe('');
  });
});
describe('provision of outlet-side parts never creates a charge', () => {
  const counts = { jacks: 10, plates: 0, boxes: 4 };
  it('records exact counts without a guessed pack size, extra labor or duplicate materials', () => {
    const p = plan();
    holdOutletParts(p, counts);
    holdOutletParts(p, counts);
    expect(p.pendingProducts).toMatchObject([
      { quantity: 10, status: 'needs_match' },
      { quantity: 4, status: 'needs_match' },
    ]);
    expect(p.openQuestions).toHaveLength(1);
    expect(p.finished).toBe(false);
    expect(p.lines).toEqual([]);
    expect(p.labor).toEqual([]);
  });
  it('requires verification of a pack and never inserts a second order for it', () => {
    const p = plan();
    p.lines = [e('Data jack 25-pack', 1), e('Surface outlet box', 4)];
    holdOutletParts(p, counts);
    expect(p.pendingProducts).toEqual([]);
    expect(p.openQuestions[0]).toContain('10 × Individual data jack');
    expect(p.openQuestions[0]).not.toContain('Surface outlet box');
  });
  it('does nothing when exactly priced', () => {
    const p = plan();
    p.lines = [e('CAT6 Keystone jacks', 10), e('Surface outlet box', 4)];
    holdOutletParts(p, counts);
    expect(p.pendingProducts).toBeUndefined();
    expect(p.openQuestions).toHaveLength(0);
  });
  it('limits list growth without losing the hold', () => {
    const p = plan();
    p.pendingProducts = Array.from({ length: 20 }, () => ({ name: 'a', query: 'a', status: 'needs_match' }));
    holdOutletParts(p, counts);
    expect(p.pendingProducts).toHaveLength(20);
    expect(p.openQuestions.join(' ')).toMatch(/jack.*box/);
  });
});
describe('withdrawal and advice are separate facts', () => {
  const request = 'Client: I only wanted advice. Do I owe you for the visit?\nBen: No charge.';
  it('requires a complete withdrawal, advice and declined payment', () => {
    expect(quoteWithdrawalReason(request)).toBeNull();
    const stop = 'Owner: Do not price anything.';
    expect(quoteWithdrawalReason(stop + '\n' + request)).toContain('advice only');
    expect(quoteWithdrawalReason(stop + '\n' + request.split('\n')[0])).not.toContain('advice only');
    expect(quoteWithdrawalReason(stop + '\n' + request + '\nClient: Send a bill.')).not.toContain('advice only');
    expect(quoteWithdrawalReason(stop + '\n' + request + '\nClient: Please resume the quote.')).toBeNull();
  });
});
