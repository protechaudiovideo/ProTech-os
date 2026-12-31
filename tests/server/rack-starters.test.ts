import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, devices } from '../../server/rackbuilder/db';
import { seedStarterDevices } from '../../server/rackbuilder/lib/seed';
import { matchDevice } from '../../server/rackbuilder/lib/job-link';
import { autoArrange, rackChecks, type RackDoc } from '@shared/rackbuilder-rules';
import { resetDb } from './helpers';

describe('rack starter library', () => {
  it('refreshes the previous untouched starter geometry without changing an edited controller', async () => {
    await resetDb();
    const old = { category: 'control', notes: 'Rack planning reference.  Confirm fit, cooling, cable clearance and unspecified ratings before installation.' };
    await db.insert(devices).values([
      { ...old, manufacturer: 'Control4', model: 'CORE 3', ru: 1, width: 'half' },
      { ...old, manufacturer: 'Crestron', model: 'CP4', ru: null, updatedAt: new Date(0) },
      { ...old, manufacturer: 'Lutron', model: 'Caséta Smart Hub' },
      { ...old, manufacturer: 'Middle Atlantic', model: 'U1', productUrl: 'https://www.legrandav.com/products/racks' },
    ]);
    await seedStarterDevices();
    await seedStarterDevices();
    const rows = await db.select().from(devices);
    const unit = (model: string) => rows.find(d => d.model === model);
    expect(unit('CORE 3')).toMatchObject({ width: 'full', ru: 1 });
    expect(unit('CP4')).toMatchObject({ ru: null });
    expect(unit('Caséta Smart Hub')?.aliases).toEqual(['L-BDG2-WH', 'L-BDGPRO2-WH']);
    expect(unit('U1')?.productUrl).toMatch(/u_utility_rackshelf\/u1$/);
  });

  it('enriches untouched legacy starters once and preserves custom or archived rows', async () => {
    await resetDb();
    const legacy = { manufacturer: 'WattBox', category: 'power', notes: 'Unverified starter reference; RU unknown;' };
    await db.insert(devices).values([
      { ...legacy, model: 'WB-800-IPVM-12', depthIn: 6 },
      { ...legacy, model: 'WB-800-IPVM-6', archived: true },
      { ...legacy, model: 'WB-800-FP', verified: true, aliases: ['My panel'] },
      { ...legacy, model: 'WB-100-RSW-8', updatedAt: new Date(0) },
    ]);
    await seedStarterDevices();
    const first = await db.select().from(devices);
    await seedStarterDevices();
    const second = await db.select().from(devices);
    expect(second.length).toBe(first.length);
    const unit = (model: string) => second.find(d => d.model === model);
    expect(unit('WB-800-IPVM-12')).toMatchObject({ depthIn: 6, ru: 2, outletCount: 12 });
    expect(unit('WB-800-IPVM-6')).toMatchObject({ archived: true, ru: null });
    expect(unit('WB-800-FP')).toMatchObject({ aliases: ['My panel'], ru: null });
    expect(unit('WB-100-RSW-8')).toMatchObject({ ru: null });
    await db.update(devices).set({ ru: null, aliases: [] }).where(eq(devices.model, 'CORE 3'));
    await seedStarterDevices();
    const [core] = await db.select().from(devices).where(eq(devices.model, 'CORE 3'));
    expect(core).toMatchObject({ ru: null, aliases: [] });
  });

  it('turns exact SKUs and proposal names into rack equipment', async () => {
    await resetDb();
    await seedStarterDevices();
    const rows = await db.select().from(devices);
    const lookup = (name: string) => matchDevice({ brand: 'AVPro Edge', name, model: null }, rows)?.model;
    const multiKit = 'Sonos Amp Multi 2U Rack Mount | Black';
    expect(matchDevice({ brand: 'Sonos', name: multiKit, model: '4S-RKMTAWW1BLK' }, rows)?.model).toBe('Amp Multi Rack Mount');
    expect(matchDevice({ brand: 'Sonos', name: multiKit + ' (4S-RKMTAWW1BLK)', model: null }, rows)?.model).toBe('Amp Multi Rack Mount');
    expect(matchDevice({ brand: 'Sonos', name: 'Sonos Amp Rack Mount', model: null }, rows)?.model).toBe('Sonos Amp Rack Mount');
    expect(matchDevice({ brand: 'Sonos', name: 'Sonos Amp Multi', model: '4S-AMPLTIUS1BLK' }, rows)?.model).toBe('Amp Multi');
    expect(matchDevice({ brand: 'Middle Atlantic', name: null, model: '656747375453' }, rows)?.model).toBe('RSHA-SONOS-AMP2');
    expect(matchDevice({ brand: 'Crestron', name: null, model: 'CP4' }, rows)).toMatchObject({ ru: 1 });
    expect(matchDevice({ brand: 'Lutron', name: null, model: 'L-BDGPRO2-WH' }, rows)?.model).toBe('Caséta Smart Hub');
    expect(lookup('AVPro Edge AC-MX-42 HDMI matrix')).toBe('AC-MX-42');
    expect(lookup('AC-MX-42-P HDMI matrix')).toBeUndefined();
    expect(lookup('Bracket for AC-MX-42')).toBeUndefined();
    const specs = new Map(rows.map(d => [d.id, d]));
    const names = ['AN-220-RT', 'Araknis 220 Series 24-Port PoE+ Switch', 'C4-CORE3', 'MN893LL/A',
      'LUM-221-NVR-8CH-4T', 'WB-800-IPVM-12', 'Strong 2U Standard Shelf', 'DEN-AVR-X2800H', 'WB-OVRC-UPS-1100-1'];
    const doc: RackDoc = {
      version: 1, rack: { id: 'r', name: 'Test', heightU: 27, depthIn: 18.25, type: 'floor' },
      devices: names.map((name, i) => {
        const match = matchDevice({ name, model: null, brand: null }, rows);
        expect(match, name).toBeTruthy();
        return { id: String(i), modelId: match!.id, name, uBottom: 1 };
      }),
    };
    const result = autoArrange(doc, specs);
    expect(result.unplaced).toEqual([]);
    expect(rackChecks({ ...doc, devices: result.devices }, specs).every(check => check.ok)).toBe(true);
    expect(result.devices.find(p => p.name === 'DEN-AVR-X2800H')?.shelfId).toBe('6');
    expect(result.devices.find(p => p.name === 'WB-OVRC-UPS-1100-1')?.uBottom).toBe(1);
  });
});
