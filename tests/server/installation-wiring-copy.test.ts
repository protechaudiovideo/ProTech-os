import { expect, it } from 'vitest';
import { wiringDestination, wiringHandover } from '../../server/proposals/consultations/installation-wiring-copy';

it('removes cable legends without changing earlier qualifiers or bypassing destination validation', () => {
  expect(wiringDestination('Library Ceiling – 16/4 speaker wire')).toBe('Library Ceiling');
  expect(wiringDestination('Atrium – East Door — 22/2 contact cables')).toBe('Atrium – East Door');
  expect(wiringDestination('Office - Cat6A data drops')).toBe('Office');
  expect(wiringDestination('Internal price - 14/2 speaker wire')).toBe('Internal price');
  for (const label of [
    '12/2',
    'Hall – 14/2 wall bracket',
    'Den - Speaker Cabinet',
    'Kitchen – Loft',
    'x'.repeat(90) + ' – 22/2 wire',
  ])
    expect(wiringDestination(label)).toBe(label);
});

it('requires a commitment to hand over numbered results and agreed checks before close-in', () => {
  const record = 'We’ll send the cable map with numbered locations and test results.';
  const measure = 'For the speaker and alarm wire we would check continuity before drywall.';
  expect(wiringHandover(record + ' ' + measure + '\nClient: That sounds good.')).toEqual([
    expect.stringContaining('cable number'),
    expect.stringContaining('continuity'),
  ]);
  expect(wiringHandover(record + ' ' + measure + ' Skip the map.')).toEqual([]);
  expect(wiringHandover('No speaker wires in this office. ' + measure + ' Yes.')).toHaveLength(1);
  expect(wiringHandover(measure + ' Yes. No continuity test.')).toEqual([]);
  expect(wiringHandover(record.replace('send', 'send private') + ' No continuity test requested.')).toEqual([]);
  expect(wiringHandover('Could we get a numbered map with the test results?')).toEqual([]);
});

it('requires an actual no-cut decision and keeps the handoff free of recorded details', () => {
  const prep = 'We can hide the wires in the ceiling. The speaker size can wait. No holes yet. Ben: Correct.';
  const doors = 'Do not touch the door or drill the frames.';
  const details = wiringHandover(prep + ' ' + doors + ' The lockbox code is 123456.');
  expect(details).toEqual([expect.stringContaining('no speaker cutouts'), expect.stringContaining('frames')]);
  expect(details.join(' ')).not.toContain('123456');
  expect(wiringHandover(prep.replace('Correct', 'No') + ' ' + doors + ' Actually drill the frames.')).toEqual([]);
});

it('distinguishes callback agreements from unanswered trade and wall plate questions', () => {
  const trade =
    'Can we review this with the electrician? Yes, happy to go over it. Box depth, neutrals and lighting loads.';
  const plate = 'Two working jacks. Both at the same spot. You will bring the white plate? Yes.';
  expect(wiringHandover(trade + ' ' + plate)).toEqual([
    expect.stringContaining('electrician'),
    expect.stringContaining('paired data'),
  ]);
  expect(wiringHandover(trade + ' ' + plate + ' Skip the electrician review. Drop the white plate.')).toEqual([]);
  expect(wiringHandover((trade + ' ' + plate).replaceAll('Yes', 'Maybe'))).toEqual([]);
});

it('distinguishes an agreed covered jack from selling a doorbell or promising other equipment', () => {
  const offer =
    "Yes, add that. I’ll put a jack behind the cover inside the closet. That's for a future video doorbell.";
  expect(wiringHandover(offer)).toEqual(['The covered jack in the closet is for a future video doorbell.']);
  expect(wiringHandover(offer + ' Cancel the closet jack.')).toEqual([]);
  expect(wiringHandover(offer.replace('Yes, add that.', 'Maybe later.'))).toEqual([]);
});
