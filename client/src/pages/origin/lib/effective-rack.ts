// The rack as the person chose it on the cards: Dante swaps and "Use <amp>" optimal swaps applied.
// Audit A-ORG-12 (Ben's pick, D-20): the app's header count and total used only the Dante swaps, and
// the PDF ignored both swaps. The header, total and PDF now all come from this one helper.
// The card shows the optimal swap first, then the Dante swap; the same order is used here.

export type Swaps = Record<number, boolean>;

export function swappedName(ra: any, i: number, danteSwaps: Swaps, optimalSwaps: Swaps): string {
  if (optimalSwaps[i] && ra.optimalAlternative) return ra.optimalAlternative.name;
  if (danteSwaps[i] && ra.danteVariant) return ra.danteVariant.name;
  if (danteSwaps[i] && ra.danteAlternative) {
    return ra.danteAlternative.replacements.map((r: any) => `${r.quantity > 1 ? r.quantity + "x " : ""}${r.name}`).join(" + ");
  }
  return ra.amplifierName;
}

export function swappedPrice(ra: any, i: number, danteSwaps: Swaps, optimalSwaps: Swaps): number | null {
  if (optimalSwaps[i] && ra.optimalAlternative) return ra.optimalAlternative.price;
  if (danteSwaps[i] && ra.danteVariant) return ra.danteVariant.price;
  if (danteSwaps[i] && ra.danteAlternative) return ra.danteAlternative.totalCost;
  return ra.totalCost;
}

/** Physical boxes for one card: a Dante replacement set can be more than one amplifier. */
export function swappedUnits(ra: any, i: number, danteSwaps: Swaps, optimalSwaps: Swaps): number {
  if (optimalSwaps[i] && ra.optimalAlternative) return 1;
  if (danteSwaps[i] && ra.danteAlternative) return ra.danteAlternative.replacements.reduce((s: number, r: any) => s + r.quantity, 0);
  return 1;
}

export function rackTotals(result: any, danteSwaps: Swaps, optimalSwaps: Swaps): { count: number; total: number | null } {
  let count = 0;
  let total = 0;
  let valid = true;
  result.amplifierRack.forEach((ra: any, i: number) => {
    count += swappedUnits(ra, i, danteSwaps, optimalSwaps);
    const price = swappedPrice(ra, i, danteSwaps, optimalSwaps);
    if (price != null) total += price;
    else valid = false;
  });
  return { count, total: valid ? total : null };
}

/** The result with the swaps applied, for the PDF. */
export function effectiveResult(result: any, danteSwaps: Swaps, optimalSwaps: Swaps): any {
  const { count, total } = rackTotals(result, danteSwaps, optimalSwaps);
  return {
    ...result,
    totalAmplifiers: count,
    totalCost: total,
    amplifierRack: result.amplifierRack.map((ra: any, i: number) => {
      const optimal = optimalSwaps[i] && ra.optimalAlternative;
      const dante = !optimal && danteSwaps[i] && (ra.danteVariant || ra.danteAlternative);
      const channelAssignments = optimal
        ? ra.channelAssignments.map((ch: any, ci: number) => {
            const cap = ra.optimalAlternative.channelWatts?.[ci] || ch.ampChannelWatts;
            return { ...ch, ampChannelWatts: cap, utilizationPercent: cap > 0 ? Math.round((ch.channelLoadWatts / cap) * 1000) / 10 : 0 };
          })
        : ra.channelAssignments;
      return {
        ...ra,
        amplifierName: swappedName(ra, i, danteSwaps, optimalSwaps),
        amplifierDante: dante ? !ra.amplifierDante : ra.amplifierDante,
        totalCost: swappedPrice(ra, i, danteSwaps, optimalSwaps),
        powerUtilizationPercent: optimal ? ra.optimalAlternative.utilization : ra.powerUtilizationPercent,
        status: optimal ? "optimal" : ra.status,
        channelAssignments,
      };
    }),
  };
}
