import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';

const evidence = 'Two speaker runs share the same path.';
const access = 'We have clear access to the speakers.';
const transcript = [
  'Installer: This is a finished house.',
  access,
  "We'll bury the wires and restore the lawn.",
  evidence,
  'Allow six to eight crew hours for the terrace pull, trench and cleanup.',
].join('\n');
const scope = 'Pull two terrace cables. Follow the fence around the hedge. Bury the lines and restore the lawn.';

function estimate(text = transcript, work = scope, patch: Partial<PrewireRoute> = {}) {
  const terrace: PrewireRoute = {
    room: 'Pool Terrace',
    endpoint: 'speaker',
    status: 'new',
    locations: 2,
    cablesPerLocation: 1,
    path: 'fence',
    access: 'unknown',
    provisional: true,
    cuts: false,
    transition: false,
    evidence,
    ...patch,
  };
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: work,
    assumptions: [],
    rooms: ['Pool Terrace', 'Porch'],
    openQuestions: [],
    finished: true,
    labor: [],
    lines: [
      {
        key: 'wire',
        source: 'catalog',
        productId: 'wire',
        name: 'Direct burial speaker cable',
        quantity: 1,
        room: 'Pool Terrace',
        sku: '',
        manufacturer: '',
        model: '',
        category: '',
        system: '',
        note: '',
        imageUrl: '',
        priceCents: 5000,
        costCents: 2500,
        msrpCents: null,
        laborHoursPerUnit: 0,
        taxable: true,
      },
    ],
    prewire: [terrace, { ...terrace, room: 'Porch', locations: 1, path: '', access: 'open', evidence: 'One cable.' }],
  };
  const history = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
  const tasks = estimateLabor(plan, history, text, work);
  return { plan, cable: tasks[0], field: tasks.find((t) => t.task.includes('surface restoration')) };
}

describe('combined installation scope across route instructions', () => {
  it.each([
    scope,
    'Pull the terrace cables. Bury the two lines. Follow the fence. Photograph the route. Replace the soil.',
    'Bury the terrace cables and restore the lawn.',
  ])('credits only the verified shared pull and keeps site review open for %s', (work) => {
    const { plan, cable, field } = estimate(transcript, work);
    expect(cable).toMatchObject({ hours: 2.15, newRuns: 3 });
    expect(field).toMatchObject({ hours: 4.45, credit: 1.55 });
    expect(plan.prewire?.[0].access).toBe('unknown');
    expect(plan.finished).toBe(false);
    expect(plan.openQuestions.join(' ')).toContain('utility clearance');
  });

  it.each([
    transcript.replace(access, ''),
    transcript.replace(access, 'Do we have access to the speakers?'),
    transcript.replace(access, 'We have access to the speakers on the porch.'),
    transcript.replace(access, 'Homeowner: We have access to the speakers.\nInstaller:'),
    transcript + ' Access is blocked.',
    transcript + ' We cannot bury the cables.',
    transcript + ' The owner will handle the trench.',
    transcript + ' The landscaper will restore the lawn.',
    transcript + " Don't bury those wires.",
  ])('holds an unsupported, denied or reassigned allowance in %s', (text) => {
    expect(estimate(text).field).toBeUndefined();
  });

  it.each([
    scope.replace('terrace', 'porch'),
    scope.replace('two terrace', 'three terrace'),
    scope.replace('the fence', 'the porch'),
    scope.replace('the fence', 'the other cables'),
    scope.replace('the lines', 'the three lines'),
    scope.replace('Pull', 'Do not pull'),
    scope.replace('Bury', 'The contractor will bury'),
    scope.replace(' and restore the lawn', ''),
  ])('does not borrow scope for an unverified bundle in %s', (work) => {
    expect(estimate(transcript, work, { access: 'finished' }).field).toBeUndefined();
  });

  it('recognizes access described while tracing a route, subject to the same explicit holds', () => {
    const spoken = transcript.replace(access, 'Following this path gives us access to both speakers.');
    expect(estimate(spoken).field?.hours).toBe(4.45);
    expect(estimate(spoken, scope + ' Access is unavailable.').field).toBeUndefined();
  });

  it('does not override explicit access or responsibility holds', () => {
    expect(estimate(transcript, scope, { access: 'blocked' }).field).toBeUndefined();
    expect(estimate(transcript, scope, { provisional: false }).field).toBeUndefined();
    expect(estimate(transcript, scope, { status: 'others' }).field).toBeUndefined();
  });
});
