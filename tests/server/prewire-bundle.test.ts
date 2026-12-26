import { describe, expect, it } from 'vitest';
import type { PrewireRoute } from '@shared/schema/consultations';
import { verifiedFinish } from '../../server/proposals/consultations/prewire-bundle';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';

const count = 'Five Cat6 cables to the reception desk.';
const shared = 'One pull along the same route.';
const pull = 'Our crew will pull them, finish both ends, label and test.';
const trade = 'The electrician will pull them.';
const finish = 'ProTech will terminate both ends, label and test.';
const reply = 'Correct.';
const base: PrewireRoute = {
  room: 'Reception desk',
  endpoint: 'data',
  status: 'new',
  locations: 1,
  cablesPerLocation: 5,
  path: 'lobby',
  access: 'unknown',
  transition: false,
  cuts: false,
  evidence: count,
};
const assigned: PrewireRoute = { ...base, status: 'others' };
const full = [count, shared, pull, reply];
const delegated = [count, shared, trade, finish, reply];

function check(lines: string[], changes: Partial<PrewireRoute> = {}, cites = lines.map((_, i) => i + 1), quantity = 5) {
  const row = { ...base, ...changes, cites };
  const requirements = [
    {
      role: 'dataWire',
      room: row.room,
      state: row.status === 'new' ? 'include' : 'others',
      quantity,
      cites,
    },
  ];
  const questions = new Set<string>();
  const verified = verifyPrewire([row], lines, /@|private/i, questions, requirements);
  return completeRoutes(verified, lines, questions);
}

describe('approved bundled data cabling', () => {
  it('uses the final spoken count and a separate confirmation of the installer, never the stock order', () => {
    const text = [
      'I was thinking six network lines.',
      'Open ceiling.',
      'The tray is clear all the way to the wall.',
      'Reduce to five.',
      'Installer: ' + count,
      shared,
      'Perfect.',
      'The electrician is only doing power.',
      'Installer: ' + pull,
      'Is that right?',
      'Owner: Correct.',
      'Also ship eight boxes of cable.',
    ];
    expect(check(text, { access: 'open', evidence: count + ' ' + shared })).toMatchObject([
      { status: 'new', locations: 1, cablesPerLocation: 5, access: 'open', path: 'lobby', cuts: false },
    ]);
  });

  it('supports digit counts and a qualified destination with an approved access opening', () => {
    const evidence = '3 Ethernet runs in total into the ticket counter.';
    const text = [
      'That is finished plaster.',
      'We need an access opening.',
      'You are clear to make that opening.',
      evidence,
      shared,
      'ProTech will pull the bundle.',
      'Agreed.',
    ];
    expect(
      check(
        text,
        { evidence, room: 'Ticket counter', cablesPerLocation: 3, access: 'finished', cuts: true },
        undefined,
        3,
      ),
    ).toMatchObject([{ status: 'new', locations: 1, cablesPerLocation: 3, access: 'finished', cuts: true }]);
  });

  it('does not turn an open area into continuous access or a proposed cut into permission', () => {
    expect(check(['Open ceiling.', ...full], { access: 'open' })[0].access).toBe('unknown');
    expect(
      check(['Open ceiling.', 'The full run is visible.', 'The far side is blocked.', ...full], { access: 'open' })[0]
        .access,
    ).not.toBe('open');
    expect(check(['We need two access holes.', ...full], { cuts: true })[0].cuts).toBe(false);
    expect(
      check(['Open ceiling.', 'Private: The whole route is visible.', ...full], { access: 'open' }, [1, 3, 4, 5, 6])[0]
        .access,
    ).toBe('unknown');
    expect(
      check(['We need an access hole.', 'You are clear to make that hole.', 'Actually no holes.', ...full], {
        cuts: true,
      })[0].cuts,
    ).toBe(false);
  });

  it('keeps a direct installation command on its existing verification path', () => {
    const evidence = 'Pull five Cat6 cables to the desk.';
    expect(check([evidence], { evidence, room: 'Desk', path: '' })).toMatchObject([
      { status: 'new', locations: 1, cablesPerLocation: 5 },
    ]);
  });

  it('accepts a single approved line without a shared-pull claim', () => {
    const evidence = 'One network cable to the print station.';
    const text = [evidence, 'ProTech will pull it.', 'Yes.', 'We only need one box.'];
    expect(
      check(text, { evidence, room: 'Print station', path: '', cablesPerLocation: 1 }, undefined, 1),
    ).toMatchObject([{ status: 'new', locations: 1, cablesPerLocation: 1 }]);
  });

  it('does not transfer the next room’s quantity or owner to a confirmed route', () => {
    const text = [...full, 'Two Ethernet runs to the lab counter.', trade, finish, reply];
    expect(check(text, {}, [1, 2, 3, 4])).toMatchObject([{ status: 'new', cablesPerLocation: 5 }]);
    expect(
      check([...text, 'Cancel those cables to the reception desk.'], {}, [1, 2, 3, 4]).some((r) => r.status === 'new'),
    ).toBe(false);
  });

  it.each([
    ['missing assignment', [count, shared, reply]],
    ['no consent', [count, shared, pull]],
    ['unrelated consent', [count, shared, pull, 'Should we include paint on our estimate?', reply]],
    ['no shared route', [count, pull, reply]],
    ['next room’s shared path', [count, pull, reply, 'Three network cables to the break room desk.', shared]],
    ['same speaker answers', [count, shared, 'Installer: ' + pull, 'Installer: Correct.']],
    ['client owns work', [count, shared, 'Client: ' + pull, reply]],
    ['intervening cable type', [count, shared, 'The other question is the coax feed.', pull, reply]],
    ['pull only', [count, shared, 'ProTech will only pull the bundle.', reply]],
    ['uncertain installer', [count, shared, 'Maybe our crew will pull them.', reply]],
    ['electrician takes over', [...full, 'The builder will run those lines.']],
    ['withdrawn pull', [...full, 'Take the pull off our estimate.']],
    ['electrician owns the finish', [...full, 'The electrician will terminate both ends instead.']],
    ['wrong bundle', [count, shared, 'Five Cat6 cables to the sales counter.', pull, reply]],
    ['uncited withdrawal', [...full, 'Private: Skip the data drops.']],
    ['corrected count', [...full, 'Make that two.']],
    ['typed corrected count', [...full, 'Three network lines to the reception desk instead.']],
    ['branching routes', [...full, 'Actually separate pulls.']],
    ['late refusal', [...full, 'Cancel those cables.']],
  ] as const)('holds a possible charge with %s', (_, lines) => {
    const text: string[] = [...lines];
    const cites = text.map((_, i) => i + 1).filter((n) => !text[n - 1].includes('Private'));
    expect(check(text, {}, cites).some((r) => r.status === 'new')).toBe(false);
  });

  it('holds a wrong reader quantity, unsupported address, mismatched requirement or invalid citation', () => {
    for (const result of [
      check(full, { cablesPerLocation: 6 }),
      check(full, { room: 'Help desk' }),
      check(full, {}, undefined, 2),
      check(full, {}, [1, 2, 4]),
      check(full, {}, [1, 2, 3]),
    ])
      expect(result.some((r) => r.status === 'new')).toBe(false);
  });
});

describe('handoff from another trade', () => {
  it('preserves the delegated pull and verifies who finishes, labels and tests it from the raw call', () => {
    expect(check(delegated, assigned)).toEqual([assigned]);
    const text = ['[0:00:01] Installer: ' + count, shared, trade, finish, 'Is that right?', 'Owner: Correct.'];
    expect(verifiedFinish({ ...assigned, evidence: count + ' ' + shared }, text.join('\n'))).toBe(true);
  });

  it('does not require the electrician’s route geometry to complete a documented handoff', () => {
    const evidence = 'The builder will pull five network lines to the reception desk.';
    const text = [evidence, finish, 'Approved.'];
    const [route] = check(text, { ...assigned, path: '', evidence });
    expect(route).toMatchObject({ status: 'others', locations: 1, cablesPerLocation: 5 });
    expect(verifiedFinish(route, text.join(' '))).toBe(true);
  });

  it.each([
    ['delegated only', [count, shared, trade, reply]],
    ['single end', [count, shared, trade, 'ProTech will finish one end, label and test.', reply]],
    ['wrong scope', [count, shared, 'The electrician will pull the power feed.', finish, reply]],
    ['already finished', [...delegated, 'The electrician already terminated all those cables.']],
    ['other crew finishes', [...delegated, 'The electrician will finish both ends instead.']],
    ['client crew finishes', [count, shared, trade, 'Client: Our team will finish both ends, label and test.', reply]],
    ['uncertain finish', [count, shared, trade, 'ProTech might finish both ends, label and test.', reply]],
    ['no authorization', delegated.slice(0, -1)],
    ['restricted confirmation', [count, shared, trade, finish, 'Private: Correct.']],
    ['scope withdrawn', [...delegated, 'No terminations please.']],
    ['scope deferred', [...delegated, 'Wait until next year for the terminations.']],
    ['wrong quantity', [...delegated, 'Actually do three instead.']],
    ['repeated evidence', [...delegated, ...delegated]],
  ] as const)('does not bill a finish with %s', (_, lines) => {
    expect(verifiedFinish(assigned, lines.join(' '))).toBe(false);
  });
});
