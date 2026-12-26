import { describe, expect, it } from 'vitest';
import { pairedHours } from '../../server/proposals/consultations/crew-visits';
import { oneDuration } from '../../server/proposals/consultations/crew-duration';

const seller = (text: string) => ({ seller: true, text });
const buyer = (text: string) => ({ seller: false, text: 'owner: ' + text });
const pair = 'we are planning 90 minutes in the studio with the crew and an hour and a quarter in the spare room.';
const bench = 'i will put a half hour on the bench then two hours on site.';
const calibration =
  'budget two and three quarters hours with the team on calibration, then another forty-five minutes solo to train the operators.';
const rooms =
  'i have one hour by myself for the layout. then the crew on finish. three hours together connecting speaker wires.';
describe('separate elapsed tasks on independently confirmed installations', () => {
  it.each([
    ['displayPair', pair, 275, 'Second display'],
    ['displayPair', pair.replace('90 minutes', 'two and a half hours'), 375, 'First display'],
    ['showroom', bench, 250, 'Bench preparation'],
    ['showroom', bench + ' the swap will take ten minutes of those two hours.', 250, 'On-site'],
    ['showroom', bench.replace('a half hour', 'twenty-one minutes'), 235, 'Bench'],
    ['surround', calibration, 350, 'Installation and calibration'],
    ['surround', 'it is five point one. use the 3/4 inch conduit. ' + calibration, 350, 'Installation and calibration'],
    ['surround', calibration.replace('forty-five', 'thirty'), 325, 'staff training'],
    ['zones', rooms, 400, 'Layout'],
    ['zones', rooms.replace('one hour', 'an hour and a half'), 450, 'Finish'],
  ] as const)('prices distinct elapsed effort once, %s %s', (work, text, total, basis) => {
    expect(pairedHours(work, [buyer('yes'), seller(text)])).toEqual({ total, basis: expect.stringContaining(basis) });
  });
  it.each([
    bench.replace('then', 'while'),
    bench.replace('then', 'in parallel with'),
    bench.replace('then', 'included in'),
    bench.replace('two', 'two to three'),
    bench.replace('two', '2-3'),
    bench.replace('two', 'sixteen'),
    bench.replace('two', 'roughly two'),
    bench.replace('two', 'up to two'),
    bench.replace('two hours', 'two hours per installer'),
    bench.replace('bench', 'invoice'),
    bench.replace('site', 'vacation'),
    bench.replace('site', 'site at no charge'),
    bench.replace('two hours', 'two hours of payroll'),
    bench.replace('two hours', 'two hours for project management'),
    bench.replace('two hours', 'two hours for load out'),
    bench.replace('two hours', 'two hours for travel'),
    bench.replace('two hours', 'two hours, including an outage'),
    bench.replace('two hours', 'two hours plus 30 minutes'),
    'if you want, ' + bench,
    'maybe ' + bench,
    bench + ' skip that visit.',
    bench + ' the swap takes an additional ten minutes of those two hours.',
    bench.replace('hour', 'hour of waiting'),
    bench.replace('hour', 'hour for clean up'),
    bench.replace('hour', 'hour per room'),
    bench.replace('hour', 'hour for the buffer'),
    bench.replace('two', '-2'),
    bench.replace('two', 'two point five'),
    bench.replace('two', 'yesterday for two'),
    bench.replace('.', '?'),
    bench.replace('then two', 'then another two additional'),
  ])('declines incomplete, overlapping or unapproved time, %s', (t) =>
    expect(pairedHours('showroom', [seller(t)])).toBeUndefined(),
  );
  it.each([
    'no.',
    'skip the return visit.',
    'cancel.',
    'i changed my mind.',
    'make that ninety minutes.',
    'the setup is free.',
    'at our expense.',
    'we will do that in an hour.',
  ])('rejects a later change, %s', (change) => {
    expect(pairedHours('showroom', [seller(bench), buyer(change)])).toBeUndefined();
    expect(pairedHours('showroom', [seller(bench), seller(change)])).toBeUndefined();
  });
  it('requires a seller commitment', () => expect(pairedHours('displayPair', [buyer(pair)])).toBeUndefined());
  it('refuses to turn hands-on time into elapsed work if the follow-on is unstated', () => {
    expect(pairedHours('surround', [seller(calibration.replace('solo', ''))])).toBeUndefined();
    expect(pairedHours('zones', [seller(rooms.replace('finish', 'coffee'))])).toBeUndefined();
  });
});
describe('consistent rounding across visit, calendar and installation budgets', () => {
  it.each([
    ['a quarter of an hour', 25],
    ['three quarters of an hour', 75],
    ['one hour and a quarter', 125],
    ['one hour and forty five minutes', 175],
    ['two and a quarter crew hours', 225],
    ['twenty-five minutes', 42],
    ['half an hour', 50],
    ['1.5 hours', 150],
    ['5 crew hrs', 500],
  ])('understands %s', (s, n) => expect(oneDuration(s)?.units).toBe(n));
  it.each([
    'one hundred twenty minutes',
    'four hours plus a half hour',
    'one hour and sixty-five minutes',
    '2.25 hours and 15 minutes',
    'one hour or two',
    'one point five hours',
    '3/4 hours',
    '-2 hours',
    '2 hours and an hour',
    'zero hours',
  ])('does not split a malformed or ambiguous number, %s', (s) => expect(oneDuration(s)?.units || 0).toBe(0));
});
