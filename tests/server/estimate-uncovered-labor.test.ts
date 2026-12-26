import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';
import { estimateLabor, prepareCatalogLabor } from '../../server/proposals/consultations/estimate-labor';

const history: EstimateHistory = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const contact = 'DSC PowerG Wireless Contact';
const repeater = 'Honeywell Wireless Alarm Repeater';
const retrofit = 'Ring Retrofit Kit with Five-Piece Alarm Bundle';
const golf = 'Carl’s Place Built-In Golf Room Kit';
const install = 'Install the selected items in the den.';

function part(name: string, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    key: name,
    name,
    sku: '',
    model: '',
    productId: name,
    category: '',
    source: 'pricelist',
    manufacturer: '',
    laborHoursPerUnit: 0,
    quantity: 1,
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    taxable: true,
    room: 'Den',
    system: '',
    note: '',
    imageUrl: '',
    ...overrides,
  };
}

function draft(...lines: DraftLine[]): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: install,
    assumptions: [],
    rooms: ['Den', 'Office'],
    finished: true,
    lines,
    labor: [],
    openQuestions: [],
  };
}

const holds = (p: DraftPlan) => p.openQuestions.filter((q) => q.startsWith('Confirm labor coverage for '));

describe('private coverage review for installed equipment with no usable hours', () => {
  it('groups unpriced installations, keeps the estimate unchanged and blocks completion', () => {
    const p = draft(part(contact, { quantity: 20 }), part(golf), part(retrofit), part(repeater));
    const lines = structuredClone(p.lines);
    prepareCatalogLabor(p, install);
    expect(estimateLabor(p, history, install)).toEqual([]);
    const result = estimateCompleteness(p, {
      hours: 0,
      gaps: [],
      checks: [],
      engineering: { findings: [], status: 'local', searches: 0, costCents: null },
    });
    expect(result.status).toBe('incomplete');
    expect(result.blockers).toEqual(holds(p));
    expect(p.finished).toBe(false);
    estimateLabor(p, history, install);
    expect(holds(p)).toHaveLength(1);
    for (const line of lines) expect(holds(p)[0]).toContain(line.name);
    expect(p.lines).toEqual(lines);
    expect(p.labor).toEqual([]);
    expect(p.scope).toBe(install);
    expect(p.assumptions).toEqual([]);
  });

  it.each([
    'PowerG Wireless Magnetic Contact, 915MHz',
    '5800RP Wireless Repeater',
    'Retrofit Kit with 5-Piece Alarm Bundle',
    'Built-In Golf Room Kit',
  ])('recognizes a legacy catalog identifier for %s, including a placeholder retained for review', (sku) => {
    const p = draft(part('Imported product', { sku, source: 'catalog', laborHoursPerUnit: 0.01, priceCents: 0 }));
    estimateLabor(p, history, install);
    expect(holds(p)).toHaveLength(1);
    expect(p.lines[0].laborHoursPerUnit).toBe(0.01);
    expect(p.labor).toHaveLength(0);
  });

  it('keeps delivery, rough-in, bundled accessories and unrelated kits out of the alert', () => {
    const p = draft(
      part(contact, { note: 'Supply only' }),
      part(golf, { note: 'Delivery only' }),
      part(retrofit, { note: 'Sealed spare' }),
      part(repeater, { note: 'Prewire only' }),
      part('UniFi Camera Junction Box', { sku: 'UACC-Camera-JB-W' }),
      part('Recorder hard drive'),
      part('Network wireless repeater'),
      part('Golf room kit replacement bracket'),
      part('Ring mounting kit'),
    );
    estimateLabor(p, history, install);
    expect(holds(p)).toEqual([]);
    for (const scope of ['Supply only.', 'Delivery only.', 'Prewire only.']) {
      const order = draft(part(contact), part(golf));
      estimateLabor(order, history, scope);
      expect(holds(order)).toEqual([]);
    }
  });

  it('respects explicit labor in the same room without using training or work elsewhere', () => {
    const p = draft(
      part(contact),
      part(repeater),
      part(golf),
      part(retrofit),
      part('Golf room kit assembly labor', { category: 'Service', laborHoursPerUnit: 2 }),
    );
    p.labor = [
      { key: 'contacts', description: 'Install wireless contacts', hours: 1, room: 'Den', note: '' },
      { key: 'training', description: 'Alarm user training', hours: 1, room: 'Den', note: '' },
      { key: 'other', description: 'Install alarm repeater', hours: 1, room: 'Office', note: '' },
    ];
    const original = structuredClone(p.labor);
    estimateLabor(p, history, install);
    expect(holds(p)).toHaveLength(1);
    expect(holds(p)[0]).toContain(repeater);
    expect(holds(p)[0]).toContain(retrofit);
    expect(holds(p)[0]).not.toContain(contact);
    expect(holds(p)[0]).not.toContain(golf);
    expect(p.labor).toEqual(original);
  });

  it('checks the installed room on a mixed delivery and leaves outstanding lookups alone', () => {
    const office = 'Office PowerG Wireless Contact';
    const p = draft(part(contact), part(office, { room: 'Office' }), part(repeater));
    p.pendingProducts = [{ name: golf, query: golf, room: 'Den', status: 'needs_price' }];
    estimateLabor(
      p,
      history,
      'Installer: Den contacts are delivery only. Install the office contacts and the den repeater.',
    );
    expect(holds(p)).toHaveLength(1);
    expect(holds(p)[0]).toContain(office);
    expect(holds(p)[0]).toContain(repeater);
    expect(holds(p)[0]).not.toContain(contact);
    expect(holds(p)[0]).not.toContain(golf);
    expect(p.pendingProducts[0].status).toBe('needs_price');
    expect(p.labor).toEqual([]);
  });

  it('does not let a panel, a partially priced bundle or unrelated retrofit work hide missing labor', () => {
    const p = draft(part('Alarm panel', { laborHoursPerUnit: 1 }), part(retrofit), part(repeater));
    p.labor = [
      { key: 'lighting', description: 'Install lighting retrofit', room: '', hours: 2, note: '' },
      { key: 'repeater', description: 'Install alarm repeater', room: '', hours: 0, note: '' },
    ];
    estimateLabor(p, history, 'The alarm repeater is not delivery only. Install it.');
    expect(holds(p)[0]).toContain(repeater);
    expect(holds(p)[0]).toContain(retrofit);
    expect(p.labor.map((l) => l.hours)).toEqual([2, 0]);
  });

  it('clears the generated check after review without removing unrelated questions', () => {
    const p = draft(part(contact, { model: 'PowerG Wireless Magnetic Contact, 915MHz' }));
    p.openQuestions.push('Confirm labor coverage for another visit.');
    estimateLabor(p, history, install);
    expect(holds(p)).toHaveLength(2);
    p.lines[0].laborHoursPerUnit = 0.1;
    estimateLabor(p, history, install);
    expect(holds(p)).toEqual(['Confirm labor coverage for another visit.']);
  });
});
