import { isLineIncluded } from '@shared/proposals/calc';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { LIMITS } from '@shared/proposals/constants';
import { z } from 'zod';
import { isCover } from '@shared/rack-placement';
import type { ProposalRack } from '@shared/proposal-racks';
import { devices, db } from '../../rackbuilder/db';
import { matchDevice, normalize, type JobEquipment } from '../../rackbuilder/lib/job-link';
import { catalogProducts } from '../../rackbuilder/lib/products';
import { planEquipment } from '../../rackbuilder/lib/racks';
import { floorFrames } from '../consultations/room-evidence';
import { excludeStandaloneAmps } from '../consultations/design-capacity';

export const draftRackLines = z.array(quoteLineSchema.pick({
  id: true, name: true, sku: true, manufacturer: true, model: true, category: true, kind: true,
  quantity: true, location: true, system: true, optional: true, selected: true,
})).max(LIMITS.quoteLines);
type Line = z.infer<typeof draftRackLines>[number];

const frame = (l: Line) => [l.sku, l.model, l.name].join(' ').match(/\b(?:SR-(?:FS-SYSTEM-DC-|WMS?-)|0E-WMR)(\d{1,2})(?:U|RMS)\b/i);
const rackRoom = (l: Line) => /\bracks?\b/i.test(l.location + ' ' + l.system);

// Use the same material matching, mounts, company settings and size trials as
// the accepted job. Suggestions never create a job or touch signed scope.
export async function proposalRacks(input: Line[]): Promise<ProposalRack[]> {
  const lines = excludeStandaloneAmps(input.filter(l => isLineIncluded(l) && l.kind === 'equipment' && l.quantity > 0));
  if (!lines.length) return [];
  const frames = lines.filter(frame);
  const rooms = new Set((frames.length ? frames : lines.filter(rackRoom)).map(l => l.location.trim().toLowerCase()));
  if (!rooms.size) rooms.add('');
  const library = await db.select({ id: devices.id, model: devices.model, category: devices.category, aliases: devices.aliases,
    manufacturer: devices.manufacturer, ru: devices.ru, archived: devices.archived, rackMountable: devices.rackMountable }).from(devices);
  const products = await catalogProducts();
  const plans: ProposalRack[] = [];
  const matched = lines.map(line => {
    const row = { name: line.name, brand: line.manufacturer, model: line.model || line.sku };
    // Imported proposals can put an entire marketing description in model.
    // Try the manufacturer's part number before falling back to the display text.
    const sku = line.sku.trim();
    const exact = sku ? { name: '', brand: row.brand, model: sku } : null;
    const device = (exact && matchDevice(exact, library)) ?? matchDevice(row, library)
      ?? (exact && matchDevice(exact, products)) ?? matchDevice(row, products);
    return { line, device, location: line.location.trim().toLowerCase() };
  });
  for (const location of rooms) {
    const local = matched.filter(row => rooms.size === 1 || row.location === location);
    const enclosures = local.filter(r => frame(r.line));
    const ordered = enclosures[0]?.line;
    const model = ordered && frame(ordered);
    const room = ordered?.location || local.find(r => rackRoom(r.line))?.line.location || 'Main rack';
    const review = new Set<string>();
    if (enclosures.length > 1 || (ordered?.quantity ?? 0) > 1) {
      plans.push({ room, size: 'Check rack assignments', spare: 'Split equipment between enclosures before sizing.',
        vents: { one: 0, two: 0 }, included: 0, parts: [], review: [] });
      continue;
    }
    if (rooms.size > 1 && matched.some(r => r.device?.rackMountable && !rooms.has(r.location)))
      review.add('Assign remaining rack equipment to a rack room.');
    const equipment: JobEquipment = { lines: [], review: [], lineCount: local.length, endpoints: [], unmatched: 0, enclosures: [] };
    if (model && Number(model[1]) > 0 && Number(model[1]) <= 60)
      equipment.enclosures.push({ type: /SR-FS/i.test(model[0]) ? 'floor' : 'wall', heightU: Number(model[1]), location });
    const included = floorFrames.find(f => f.sku === model?.[0].toUpperCase())?.included ?? 0;
    let one = 0, two = 0, count = 0;
    for (const { line, device } of local) {
      if (frame(line)) continue;
      if (!device || device.rackMountable === false) {
        if (!device && /\b(?:rackmount|rack system|network switch|amplifier|receiver|router|NVR|WattBox|UPS)\b/i.test(line.name))
          review.add('Confirm rack fit for ' + line.name + '.');
        continue;
      }
      if (!Number.isInteger(line.quantity) || (count += line.quantity) > 300) {
        review.add('Check equipment quantities before ordering.');
        continue;
      }
      if (normalize(device.model) === 'srvent1u') { one += line.quantity; continue; }
      if (normalize(device.model) === 'srvent2u') { two += line.quantity; continue; }
      equipment.lines.push({ itemId: line.id, name: line.name, brand: line.manufacturer, location, model: line.model,
        qty: line.quantity, device });
    }
    if (!equipment.lines.length && !ordered && !review.size) continue;
    if (!equipment.lines.length) {
      plans.push({ room, size: model ? 'Quoted ' + model[1] + 'U' : 'Check equipment', spare: 'Confirm equipment before sizing.',
        vents: { one: 0, two: 0 }, included, parts: [], review: [...review] });
      continue;
    }
    const plan = await planEquipment(equipment);
    const { rack, expansion, vents, generated } = plan;
    const parts: string[] = [];
    const need = (qty: number, name: string) => {
      if (qty > 0) parts.push(qty + ' × ' + name);
      if (qty < 0) review.add('Review ' + (-qty) + ' extra ' + name + '.');
    };
    // The job uses supplied singles in open space first. Reuse them without
    // sizing up for loose stock or splitting required WattBox ventilation.
    const split = Math.max(0, Math.min(
      Math.ceil((one - vents.one) / 2), vents.two - included - two,
      plan.devices.filter(p => isCover(p) && p.name === 'Strong SR-VENT-2U').length,
    ));
    vents.one += 2 * split;
    vents.two -= split;
    need(vents.one - one, '1U vent');
    need(Math.max(0, vents.two - included) - two, '2U vent');
    const supports = new Map<string, number>();
    for (const name of generated.filter(name => /shelf|mount|branded panel/i.test(name)))
      supports.set(name, (supports.get(name) ?? 0) + 1);
    for (const [name, n] of supports)
      need(name === 'Strong SR-SHELF-FIXED-2U' ? Math.max(0, n - included) : n, name);
    for (const item of plan.notPlaced) review.add(item.name + ' · ' + item.reason);
    for (const check of plan.checks) for (const problem of check.problems) review.add(problem.message);
    if (!expansion.ok) review.add('Insufficient expansion space.');
    if (plan.recommended) review.add('Try a ' + plan.recommended + ' rack.');
    const multi = (pattern: RegExp) => equipment.lines.reduce((n, line) =>
      n + (pattern.test(line.device?.model ?? '') ? line.qty : 0), 0);
    const missingKit = multi(/^Amp Multi$/i) - multi(/^Amp Multi Rack Mount$/i);
    if (missingKit > 0) parts.push(missingKit + ' × Sonos Amp Multi Rack Mount');
    plans.push({ room, size: (ordered ? 'Quoted ' : 'Suggested ') + rack.heightU + 'U ' + rack.type,
      spare: (expansion.availableU ?? '?') + 'U for expansion · ' + expansion.requiredU + 'U minimum',
      vents, included, parts, review: [...review] });
  }
  return plans;
}
