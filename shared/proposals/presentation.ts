import type { Presentation } from './schemas';

/** Defaults for NEW quotes. Never overlay these on a saved or signed proposal.
 * Group amounts are included equipment sell totals, before labor, tax or project discounts. */
export const PROTECH_PRESENTATION = {
  groupBy: 'location', groupBySystem: true, showGroupTotals: true, showSystemTotals: true,
  showItemPrices: false, showUnitPrices: true, showExtendedPrices: true, showLaborHours: false, showOptionalPrices: true,
  showQuantity: true, showImages: true, showDescriptions: true, showModelNumbers: true,
  allowPdfDownload: false, separateLabor: true, showDiscount: true, discountAsPercent: false, showSubtotal: true,
} as const satisfies Presentation;

/** Keep historical three-field settings and documents readable without
 * changing their serialized form or requiring a rewrite of old links. */
export function resolvePresentation(p: Presentation): Required<Presentation> {
  const groupBySystem = p.groupBy === 'location' && (p.groupBySystem ?? false);
  const showGroupTotals = p.showGroupTotals ?? p.showItemPrices;
  return {
    groupBy: p.groupBy, groupBySystem, showGroupTotals,
    showSystemTotals: groupBySystem && (p.showSystemTotals ?? showGroupTotals),
    showItemPrices: p.showItemPrices,
    showUnitPrices: p.showItemPrices && (p.showUnitPrices ?? true),
    showExtendedPrices: p.showItemPrices && (p.showExtendedPrices ?? true),
    showOptionalPrices: p.showOptionalPrices ?? p.showItemPrices,
    showLaborHours: p.showLaborHours,
    showQuantity: p.showQuantity ?? true, showModelNumbers: p.showModelNumbers ?? false,
    showImages: p.showImages ?? true, showDescriptions: p.showDescriptions ?? true,
    allowPdfDownload: p.allowPdfDownload === true,
    separateLabor: p.separateLabor ?? true, showSubtotal: p.showSubtotal ?? true,
    showDiscount: p.showDiscount ?? true,
    discountAsPercent: (p.showDiscount ?? true) && (p.discountAsPercent ?? true),
  };
}

/** One compact secondary line in the reader, upgrade picker and signing PDF.
 * Keep part numbers off older copies and don't repeat the name as the model. */
export function modelLabel(item: { name: string; manufacturer: string; model: string }, p: Presentation) {
  if (!p.showModelNumbers) return '';
  const normalized = (part: string) => part.toLowerCase().replace(/[\s-]/g, '');
  const name = normalized(item.name);
  return [item.manufacturer, item.model].filter(part => part && !name.includes(normalized(part))).join(' ');
}
