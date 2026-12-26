import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
function wire(room: string, locations = 1, cables = 1): PrewireRoute {
  return {
    room, endpoint: 'data', status: 'new', locations, cablesPerLocation: cables,
    path: '', access: 'open', transition: false, cuts: false,
    evidence: 'We will pull ' + cables + ' Cat6 to each of the ' + locations + ' locations in the ' + room + ' before drywall.',
  };
}
function draft(routes: PrewireRoute[]): DraftPlan {
  return {
    title: '', summary: '', scope: '', rooms: routes.map(r => r.room), prewire: routes,
    finished: true, assumptions: [], openQuestions: [], lines: [], labor: [],
  };
}
const office = wire('Office');
const den = wire('Den');
const both = 'We will return after drywall to install the jacks in the Office and the Den.';
const trim = 'We will come back once the walls are painted to fit the Office wall plates.';
const photos = 'We will take measured photos of the Office wiring before the walls close.';
const source = (routes: PrewireRoute[], actions: string) => routes.map(r => r.evidence).join(' ') + ' ' + actions;
function inspect(routes: PrewireRoute[], actions: string) {
  return prewireAllowance(draft(routes), history, source(routes, actions), [], () => {});
}

describe('return work belongs to a specific installed destination', () => {
  it('counts one site-access allowance per location, even with several cables at each', () => {
    const routes = [wire('Office', 2, 3), den];
    const result = inspect(routes, trim);
    expect(result).toMatchObject({ target: 3.1, runs: 7 });
    expect(result.byRoom.get('office')).toBe(2.5);
    expect(result.byRoom.get('den')).toBeCloseTo(0.6);
    expect(result.basis).toContain('0.3 crew h for returning');
    expect(result.basis).not.toContain('measured location records');
    expect(inspect(routes, trim + ' ' + photos).target).toBe(3.3);
  });

  it('returns to both confirmed rooms but records only the promised concealed position', () => {
    const result = inspect([office, den], [both, photos, photos, both].join(' '));
    expect(result.target).toBe(1.6);
    expect(result.staged.records).toEqual(new Map([['office', 0.1]]));
    expect(result.byRoom).toEqual(new Map([['office', 0.85], ['den', 0.75]]));
  });

  it('keeps a common trunk separate from two actual trim destinations', () => {
    const routes = [office, den].map(r => ({ ...r, path: 'west chase' }));
    expect(inspect(routes, 'ProTech will return after paint to install all data jacks.').target).toBe(1.3);
  });

  it('does not widen a commitment to a shorter room name', () => {
    const result = inspect([office, wire('Home Office')], 'We will return after painting to fit the Home Office jacks.');
    expect(result.staged.returns).toEqual(new Map([['home office', 0.15]]));
  });

  it('can remove one room or the photo commitment without dropping the other return', () => {
    const result = inspect([office, den], [both, photos, 'The builder will install the Den jacks.', 'Skip the Office photos.'].join(' '));
    expect(result.target).toBe(1.35);
    expect(result.staged.records.size).toBe(0);
    expect(result.staged.returns).toEqual(new Map([['office', 0.15]]));
  });

  it.each([
    'We will fit the Office jacks today.',
    'Should we come back after drywall for the Office jacks?',
    'We might come back after drywall for the Office jacks.',
    'We will return after paint if you need the Office jacks.',
    'The electrician will return after drywall to fit the Office plates.',
    'We will have the electrician return after painting to fit the Office plates.',
    'We will come back after lunch for the Office plates.',
    photos + ' We will come back after lunch for the Office plates.',
    'We will take a few pictures. We will come back to install the Office jacks.',
    'We will take measured photos of the Office speakers before they close the walls. We will come back for the Office jacks.',
    'We will return after paint to install the jacks.',
    'We will install the Office jacks today and return after paint for the cameras.',
    trim + ' We no longer need that return.',
    trim + ' Cancel that.',
    photos,
  ])('holds speculative, unscoped or unrelated work — %s', text => {
    expect(inspect([office, den], text).target).toBe(1.2);
  });

  it.each([
    'Client: We will come back after drywall for the Office jacks.',
    'Owner: Good. We will come back after drywall for the Office jacks.',
    'We will return after drywall for the Kitchen jacks.',
    'We will return after paint to install the jacks in the Kitchen.',
    'We will install the jacks on the same visit.',
  ])('does not reinterpret an unrelated promise on one route — %s', text => {
    expect(inspect([office], '\n' + text).target).toBe(0.6);
  });

  it('accepts the installer’s own commitment after a client question with timestamps', () => {
    const text = '[00:00:04] Client: Who puts in the Office jacks?\n[00:00:11] Ben: ' + trim;
    expect(inspect([office, den], '\n' + text).target).toBe(1.35);
  });

  it('requires verified work, a firm location count, an open route and ProTech responsibility', () => {
    const uncertain = [
      { ...office, status: 'others' as const }, { ...office, status: 'unknown' as const },
      { ...office, status: 'reuse' as const }, { ...office, access: 'unknown' as const },
      { ...office, provisional: true }, { ...office, locations: null }, { ...office, endpoint: 'speaker' as const },
      { ...office, endpoint: 'ap' as const }, { ...office, endpoint: 'camera' as const },
    ];
    for (const route of uncertain)
      expect(inspect([route], trim + ' ' + photos).staged.returns.size).toBe(0);
    const uncited = prewireAllowance(draft([office]), history, trim, [], () => {});
    expect(uncited.staged.returns.size).toBe(0);
  });
});

describe('a single flat allowance after crediting separately sold work', () => {
  const manual = (description: string, room = 'Office', hours = 2) => ({
    key: 'manual-' + description, description, hours, room, note: '',
  });
  const jack: DraftLine = {
    name: 'Cat6 keystone', quantity: 1, laborHoursPerUnit: 0.25, room: 'Office',
    key: 'jack', source: 'pricelist', productId: 'jack', sku: 'jack', model: '', note: '',
    system: 'Network', category: '', manufacturer: '', priceCents: 500, costCents: 200,
    msrpCents: null, taxable: true, imageUrl: '',
  };
  it('applies a jack, an existing trip and measured records once each without erasing the pull', () => {
    const p = draft([office, den]);
    p.lines.push({ ...jack });
    p.labor.push(manual('Trim visit'), manual('Return to terminate Office jacks'), manual('Measured location records'));
    const text = source(p.prewire!, both + ' ' + photos);
    for (let i = 0; i < 2; i++) {
      expect(estimateLabor(p, history, text)).toMatchObject([{ newRuns: 2, hours: 1.1, credit: 0.5 }]);
      expect(p.labor.filter(l => l.key === 'task-cable')).toHaveLength(1);
    }
  });

  it.each([
    ['Office','Measured photos','Service',0.1],
    ['Office','Wiring measured location records','Labor',0.1],
    ['Office','Speaker measured photos','Labor',0],
    ['Office','Measured photos','Hardware',0],
    ['Office','Measured photos and training','Labor',0],
    ['Den','Measured photos','Service',0],
    ['','Measured photos','Service',0],
  ] as const)('reserves the right job for a service in %s called %s in %s', (room,name,category,credit) => {
    const p=draft([office,den]);
    p.lines.push({...jack, room, name, category, laborHoursPerUnit:0.5});
    for (let i=0;i<2;i++) expect(estimateLabor(p,history,source(p.prewire!,both+' '+photos))[0])
      .toMatchObject({newRuns:2, hours:credit ? 1.5 : 1.6, credit});
  });

  it('does not spend trim money for another room or use it to cover termination labor', () => {
    const p = draft([office, den]);
    p.labor.push(manual('Cable trim visit', 'Den'));
    expect(estimateLabor(p, history, source(p.prewire!, trim))).toMatchObject([{ hours: 1.35, credit: 0 }]);
  });

  it('credits the whole room when the previous work explicitly covers it', () => {
    const p = draft([office, den]);
    p.labor.push(manual('Wiring installation'));
    expect(estimateLabor(p, history, source(p.prewire!, both + ' ' + photos)))
      .toMatchObject([{ hours: 0.75, credit: 0.85 }]);
  });
});
