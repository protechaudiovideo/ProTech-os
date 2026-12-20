import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import { displayComparison, displayEquipment } from './research-checks';

// Given one required TV, the only unambiguous one-TV configuration includes
// that TV. With no required TV each optional one can be the sole TV. The same
// holds for mounts. This covers the eligible combinations without expanding
// the power set of options. Multi-TV pairings without a unique mapping remain
// advisory, as do missing model numbers, ambiguous specs and web findings.
function candidates(items: QuoteLine[]) {
  const fixed = items.filter((item) => !item.optional);
  if (!fixed.length) return items;
  return fixed.length === 1 ? fixed : [];
}

/** Internal explanation only. Client links receive a generic update message. */
export function unsafeOption({ lines }: Pick<QuoteContent, 'lines'>): string | undefined {
  if (!lines.some((line) => line.optional)) return;
  const fixedGroups = new Set(lines.filter((line) => !line.optional).map((line) => line.optionGroup.trim()));
  const rooms = new Map<string, QuoteLine[]>();
  for (const line of lines) {
    const group = line.optionGroup.trim();
    if (line.optional && group && fixedGroups.has(group)) {
      return `Revise “${group}” before presenting. A required item already occupies this option group.`;
    }
    if (line.kind !== 'equipment' || line.quantity <= 0) continue;
    const name = line.location.trim() || 'Whole project';
    if (!rooms.has(name)) rooms.set(name, []);
    rooms.get(name)!.push(line);
  }
  for (const [room, equipment] of rooms) {
    const { displays, mounts } = displayEquipment(equipment);
    const brackets = candidates(mounts);
    for (const display of candidates(displays)) {
      for (const bracket of brackets) {
        if (!(display.optional || bracket.optional) || display.quantity !== bracket.quantity) continue;
        const group = display.optionGroup.trim();
        if (group && group === bracket.optionGroup.trim()) continue;
        const { a, b, weightTV, max } = displayComparison(display, bracket);
        const mismatch =
          a && b && a !== b
            ? `VESA patterns differ (${a} and ${b} mm)`
            : weightTV && max && weightTV.value > max.value
              ? `the display weighs ${weightTV.text} and the mount supports ${max.text}`
              : null;
        if (mismatch) {
          return `Revise the options in ${room} before presenting. ${display.name} and ${bracket.name} can be chosen together, but ${mismatch}.`;
        }
      }
    }
  }
}
