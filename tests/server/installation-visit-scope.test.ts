import { describe, expect, it } from 'vitest';
import type { PrewireRoute } from '@shared/schema/consultations';
import type { Work } from '../../server/proposals/consultations/installation-scope';
import {
  finishingByOthers,
  routeDetails,
  fieldCommitments,
} from '../../server/proposals/consultations/installation-visit-scope';

const route: PrewireRoute = {
  room: 'Library',
  status: 'new',
  endpoint: 'data',
  locations: 1,
  cablesPerLocation: 2,
  access: 'open',
  path: '',
  cuts: false,
  transition: false,
  evidence: 'private',
};
const pair = (transcript: string, override: Partial<PrewireRoute> = {}, permit = false) => {
  const paragraphs: string[] = [];
  routeDetails(
    [{ ...route, ...override }],
    2,
    transcript,
    (_, p) => paragraphs.push(p),
    override.status === 'others',
    permit,
  );
  return paragraphs.join(' ');
};
function field(text: string, roles: Work['role'][], services: string[]) {
  const paragraphs: string[] = [];
  fieldCommitments(
    roles.map((role) => ({ role })),
    (key) => services.includes(key),
    (_, p) => paragraphs.push(p),
    text,
  );
  return paragraphs.join(' ');
}
describe('confirmed wiring and visit details', () => {
  const testSheet =
    'Ben: I measured ninety feet per cable. We can label both ends and give you the test results.\nManager: Please do.';
  const openings =
    'Ben: We need two access openings to reach the far wall.\nClient: Go ahead. My painter will patch the wall and paint.';
  const wiring = 'Installer: You have already got a wall plate and three jacks.\nCustomer: They fit our patch panel.';
  it('respects the number of confirmed runs and filters out conversation details', () => {
    expect(pair(testSheet)).toContain('90 feet per cable');
    expect(pair(testSheet)).toContain('results by cable number');
    expect(pair(testSheet)).not.toMatch(/private|manager|ben:/i);
    expect(pair(wiring)).toContain('your jacks');
    expect(pair(wiring + '\nClient: Order the plate.')).not.toContain('your jacks');
    expect(pair(testSheet + '\nClient: Skip the test results.')).not.toContain('results by');
    expect(pair(testSheet + '\nBen: I measured 150 ft per wire.')).not.toContain('feet');
    expect(pair(testSheet.replace('ninety', '500'))).not.toContain('feet');
    expect(pair(testSheet, { provisional: true })).toBe('');
    expect(pair(testSheet, { cablesPerLocation: 3 })).toBe('');
  });
  it('only states the agreed two openings on a route with verified access', () => {
    expect(pair(openings)).toBe('');
    expect(pair(openings, {}, true)).toContain('two agreed access openings');
    expect(pair(openings, { cuts: true })).toContain('painting');
    expect(pair(openings, { status: 'others', cuts: true })).toBe('');
    expect(pair(openings + '\nClient: No openings.', { cuts: true })).toBe('');
    expect(pair(openings.replace('My painter', 'You'), { cuts: true })).toBe('');
    expect(pair(openings.replace('Go ahead.', 'Maybe.'), { cuts: true })).toBe('');
  });
  it('describes delegated pulls only with an exact unheld termination count', () => {
    const task = { newRuns: 0, task: 'Cable termination, labeling and testing', basis: '2 pulled by others' };
    const others = { ...route, status: 'others' as const };
    expect(finishingByOthers([others], [task])).toBe(2);
    expect(finishingByOthers([others], [{ ...task, basis: '12 pulled by others' }])).toBe(0);
    expect(finishingByOthers([others], [{ ...task, basis: task.basis + ' held for manual confirmation' }])).toBe(0);
    expect(finishingByOthers([others], [{ ...task, newRuns: 2 }])).toBe(0);
    expect(finishingByOthers([others], [])).toBe(0);
    expect(finishingByOthers([route], [task])).toBe(0);
  });
  it('connects specialist handling to an inclusive visit and respects a reversal', () => {
    const agreed = 'ProTech: We will move the stands out, protect your artwork and put everything back.';
    expect(field(agreed, ['ap'], ['crew-total'])).toContain('protect the artwork');
    expect(field(agreed, ['ap'], [])).toBe('');
    expect(field(agreed + '\nOwner: Skip that.', ['ap'], ['crew-total'])).toBe('');
    expect(field(agreed, ['camera'], ['crew-total'])).toBe('');
  });
  it('avoids including a paid lesson based on a free demonstration', () => {
    const text =
      'Ben: We will adopt those into the existing recorder and test playback. We will set up recording and alerts. You can review video, save a clip and change notifications.';
    expect(field(text, ['camera'], [])).toContain('existing recorder');
    expect(field(text, ['camera'], [])).toContain('recording');
    expect(field(text, ['camera'], [])).not.toContain('clip');
    expect(field(text, ['camera'], ['extended-practice'])).toContain('saving a clip');
    expect(field(text + '\nClient: Drop the lesson.', ['camera'], ['extended-practice'])).not.toContain('clip');
    expect(field(text, ['camera', 'recorder'], ['extended-practice'])).not.toContain('existing');
    expect(field(text.replace('Ben:', 'Owner:'), ['camera'], ['extended-practice'])).toBe('');
  });
});
