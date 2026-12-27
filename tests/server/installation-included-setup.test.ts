import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { installationScope } from '../../server/proposals/consultations/installation-scope';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';

const history: EstimateHistory = { eligible: 0, matches: [], notes: [], adjustments: [], accessories: [] };
function line(name: string, laborHoursPerUnit = 1, room = 'Library'): DraftLine {
  return {
    name,
    key: name + room,
    sku: name,
    productId: name,
    room,
    laborHoursPerUnit,
    quantity: 1,
    source: 'catalog',
    category: '',
    system: '',
    manufacturer: '',
    model: '',
    note: '',
    imageUrl: '',
    priceCents: 1000,
    costCents: 600,
    msrpCents: null,
    taxable: true,
  };
}
function quote(...lines: DraftLine[]): DraftPlan {
  return {
    lines,
    rooms: lines.map((l) => l.room),
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    labor: [],
    openQuestions: [],
    finished: true,
  };
}

describe('setup already covered by device labor', () => {
  const visit = 'Turn off the router radio and test roaming.';
  const scope = 'Disable the router radio. Test roaming under load.';

  it('keeps confirmed work in the scope without adding time or altering device minutes', () => {
    const p = quote(line('Wireless access point', 0.5));
    const report = estimateLabor(p, history, visit, scope);
    installationScope(p, visit, report);
    expect(p.scope).toContain('switch off the old wireless signal');
    expect(p.scope).toContain('check the connection as you move between rooms');
    expect(p.labor).toEqual([]);
    expect(p.lines[0].laborHoursPerUnit).toBe(0.5);
  });

  it('preserves work on a client device or a service visit with no device minutes', () => {
    const ap = line('Wireless access point');
    for (const device of [{ ...ap, clientSupplied: true as const }, { ...ap, laborHoursPerUnit: 0 }]) {
      expect(installationLabor(quote(device, line('Motorized shade')), visit, scope)).toMatchObject([
        { key: 'cutover', target: 0.5 },
        { key: 'roaming', target: 0.5 },
      ]);
    }
  });

  it('requires independent confirmation of a dedicated wireless survey and charges only the matching task', () => {
    const p = quote(line('Wireless access point'));
    const extra = ' Perform a dedicated signal survey.';
    const amounts = (source: string, text: string) => installationLabor(p, source, text).map((t) => t.target);
    expect(amounts(visit + extra, scope + extra)).toEqual([0, 0.5]);
    expect(amounts(visit, scope + extra)).toEqual([0, 0]);
    expect(amounts(visit + extra + ' Skip the dedicated signal survey.', scope + extra)).toEqual([0, 0]);
  });

  it('keeps fault diagnosis and project backups separate from basic control and shade setup', () => {
    const p = quote(line('Control4 universal remote'), line('Motorized shade'));
    const spoken = 'Clean up the menu. I will leave the disc out so you can play it. Take a copy of the project before changing it. Press one button that raises both.';
    const text = 'Rename the room and simplify Watch to the two active devices. Test the problem disc for picture loss. Save a fresh copy from the current controller. Program a single button that raises both shades.';
    const tasks = installationLabor(p, spoken, text);
    expect(tasks.find((t) => t.key === 'controls')?.target).toBe(0);
    expect(tasks.find((t) => t.key === 'shade-scenes')?.target).toBe(0);
    expect(tasks.find((t) => t.key === 'backup')?.target).toBeGreaterThan(0);
    expect(tasks.find((t) => t.key === 'playback')?.target).toBeGreaterThan(0);
  });
});
