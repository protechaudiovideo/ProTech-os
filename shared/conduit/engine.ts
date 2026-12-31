import { z } from 'zod';
import { hasMaxDecimals, toScaled } from '../proposals/money';
import { cables, conduits } from './profiles';

const text = z.string().trim().min(1).max(100);
const diameter = z.number().min(0.01).max(1000)
  .refine(v => hasMaxDecimals(v, 6), 'Use up to six decimal places in millimeters.');
const feet = z.number().min(0).max(1_000_000)
  .refine(v => hasMaxDecimals(v, 4), 'Use up to four decimal places in feet.');
const cableById = new Map(cables.map(c => [c.id, c]));
const conduitById = new Map(conduits.map(c => [c.id, c]));

const cableSchema = z.strictObject({
  id: text,
  qty: z.number().int().min(1).max(10_000),
  customOdMm: diameter.optional(),
  label: text.optional(),
  deviceId: z.string().trim().min(1).max(255).optional(),
  deviceName: z.string().trim().min(1).max(255).optional(),
}).superRefine((line, ctx) => {
  if (line.id !== 'custom' && !cableById.has(line.id)) {
    ctx.addIssue({ code: 'custom', path: ['id'], message: 'Choose a cable from the library or use a custom cable.' });
  }
  if ((line.id === 'custom') !== (line.customOdMm != null)) {
    ctx.addIssue({ code: 'custom', path: ['customOdMm'], message: 'Enter the jacket diameter only for a custom cable.' });
  }
});

export const runSchema = z.strictObject({
  name: text,
  type: text,
  size: text,
  customIdMm: diameter.optional(),
  expansion: z.boolean(),
  cables: z.array(cableSchema).max(200),
  lengthFt: feet.optional(),
  heightFt: feet.optional(),
  stockFt: feet.positive().optional(),
}).superRefine((run, ctx) => {
  if ((run.type === 'custom') !== (run.customIdMm != null)) {
    ctx.addIssue({ code: 'custom', path: ['customIdMm'], message: 'Enter the inside diameter only for custom conduit.' });
  }
  if (run.type === 'custom' ? run.size !== 'custom' : !conduitById.get(run.type)?.sizes.some(s => s.size === run.size)) {
    ctx.addIssue({ code: 'custom', path: ['size'], message: 'Choose a valid size for this conduit type.' });
  }
});
export type Run = z.infer<typeof runSchema>;
export type FillStatus = 'comfortable' | 'tight' | 'over';

// Circular cross sections share the factor π/4. Compare squared diameters
// in fixed units so rounding a displayed percentage cannot change a count.
const square = (mm: number) => BigInt(toScaled(mm, 6)) ** 2n;

/** Internal area targets only. No routing, code certification or order action. */
export function calculate(input: Run) {
  const run = runSchema.parse(input);
  const family = conduitById.get(run.type);
  const sizes = family?.sizes ?? [{ size: 'custom', idMm: run.customIdMm! }];
  const target = run.expansion ? 25 : 35;
  const details = run.cables.map(line => {
    const profile = cableById.get(line.id);
    return {
      id: line.id,
      name: profile?.name ?? line.label ?? `${line.customOdMm} mm cable`,
      odMm: profile?.odMm ?? line.customOdMm!,
      qty: line.qty,
      estimated: !!profile?.estimated,
    };
  });
  const used = details.reduce((sum, cable) => sum + square(cable.odMm) * BigInt(cable.qty), 0n) * 100n;
  const comparisons = sizes.map(({ size, idMm }) => {
    const area = square(idMm);
    const status: FillStatus = used > 40n * area ? 'over' : used > BigInt(target) * area ? 'tight' : 'comfortable';
    return { size, idMm, fill: Number(used) / Number(area), status };
  });
  const selected = comparisons.find(s => s.size === run.size)!;
  const available = BigInt(target) * square(selected.idMm) - used;
  // Each answer is an alternative, not capacity to add all these cables together.
  const remaining = details.map(({ id, name, odMm }) => ({
    id, name, maxAlone: Number(BigInt(target) * square(selected.idMm) / (100n * square(odMm))),
    qty: available > 0n ? Number(available / (100n * square(odMm))) : 0,
  }));
  const recommended = details.length
    ? comparisons.filter(s => s.status === 'comfortable').sort((a, b) => a.idMm - b.idMm)[0]?.size ?? null
    : null;
  return {
    ...selected, target, recommended, comparisons, details, remaining,
    estimated: !!family?.estimated || details.some(c => c.estimated),
  };
}

type StockGroup = {
  type: string;
  name: string;
  size: string;
  customIdMm?: number;
  stockFt: number;
  units: number;
  lengths: number[];
  runs: string[];
};

// Cut the longest flexible runs first. Only use the remainder of a roll
// when the next run fits in one continuous piece.
function wholeRolls(lengths: number[], stock: number) {
  const remaining: number[] = [];
  for (const length of [...lengths].sort((a, b) => b - a)) {
    const index = remaining.findIndex(r => r >= length);
    if (index < 0) remaining.push(stock - length);
    else remaining[index] -= length;
  }
  return remaining.length;
}

/** Rigid lengths pool offcuts. Flexible runs need continuous stock. */
export function materialList(runs: readonly Run[]) {
  // Accumulate in ten-thousandths of a foot. e.g. 0.1 + 0.2 ft uses one 0.3 ft piece.
  const pending = new Map<string, StockGroup>();
  const missing: { name: string; length: boolean; stock: boolean; cables: boolean; longerRoll?: boolean }[] = [];
  for (const input of runs) {
    const { name, type, size, customIdMm, lengthFt, heightFt, stockFt, cables } = runSchema.parse(input);
    const units = toScaled(lengthFt ?? 0, 4) + toScaled(heightFt ?? 0, 4);
    const longerRoll = stockFt && conduitById.get(type)?.flexible && units > toScaled(stockFt, 4);
    if (!units || !stockFt || !cables.length || longerRoll) {
      missing.push({ name, length: !units, stock: !stockFt, cables: !cables.length, ...(longerRoll && { longerRoll: true }) });
      continue;
    }
    const key = JSON.stringify([type, size, customIdMm, stockFt]);
    const previous = pending.get(key);
    if (previous) {
      previous.units += units;
      previous.lengths.push(units);
      previous.runs.push(name);
    } else {
      const label = conduitById.get(type)?.name ?? `Custom ${customIdMm} mm ID`;
      pending.set(key, {
        type, name: label, size, ...(customIdMm != null && { customIdMm }),
        stockFt, units, lengths: [units], runs: [name],
      });
    }
  }
  const groups = Array.from(pending.values(), ({ units, lengths, ...group }) => ({
    ...group, lengthFt: units / 10_000,
    pieces: conduitById.get(group.type)?.flexible
      ? wholeRolls(lengths, toScaled(group.stockFt, 4))
      : Math.ceil(units / toScaled(group.stockFt, 4)),
  }));
  return { groups, missing, complete: groups.length > 0 && !missing.length };
}
