import type { QuoteTotals } from './calc';
import type { QuoteLine } from './schemas';
import { mulDivRound } from './money';
import { DEFAULT_BUSINESS_RULES } from '../business-rules';

export function isProjectFee(line: QuoteLine) {
  return (
    line.kind === 'allowance' &&
    !line.optional &&
    !line.productId &&
    !line.laborHours &&
    (line.ruleKey === 'pm' || line.ruleKey === 'mobilization')
  );
}

// Existing signed and presented documents use their original grouping and fingerprints.
// Only newly applied rules have a rate snapshot. The editor can also group legacy fees.
export function isDocumentFee(line: QuoteLine) {
  return isProjectFee(line) && line.feePercent !== undefined;
}

export interface ProjectFees {
  /** Already included in allowanceCents and equipmentCents. */
  projectFeesCents?: number;
  projectFees?: { label: string; amountCents?: number }[];
}

export function projectFees(lines: QuoteLine[], totals: QuoteTotals, showPrices: boolean, editor = false): ProjectFees {
  const fees = lines.filter(editor ? isProjectFee : isDocumentFee);
  if (!fees.length) return {};
  const projectFeesCents = fees.reduce((sum, line) => sum + totals.lines[line.id]!.extendedCents, 0);
  const projectFees = fees.map((line) => {
    const amountCents = totals.lines[line.id]!.extendedCents;
    const pm = line.ruleKey === 'pm';
    const base = pm ? totals.subtotalCents - projectFeesCents : totals.laborCents;
    const defaults = DEFAULT_BUSINESS_RULES.proposalPricing;
    const percent = line.feePercent ?? (pm ? defaults.pmPercent : defaults.mobilizationPercent);
    const label =
      editor && line.name === (pm ? 'Project management' : 'Mobilization and trash removal')
        ? pm
          ? defaults.pmLabel
          : defaults.mobilizationLabel
        : line.name;
    // An edited draft may not have been repriced by the server yet.
    const exact = base > 0 && mulDivRound(base, Math.round(percent * 100), 10_000) === amountCents;
    return {
      label: exact && showPrices ? label + ' (' + percent + '%)' : label,
      ...(showPrices ? { amountCents } : {}),
    };
  });
  return { projectFeesCents, projectFees };
}

/** With item prices hidden show only the combined charge and its scope. */
export function feeRows(fees: ProjectFees) {
  if (!fees.projectFees?.length) return [];
  if (fees.projectFees.some((f) => f.amountCents === undefined)) {
    return [
      {
        label: fees.projectFees.map((f) => f.label).join(' · '),
        amountCents: fees.projectFeesCents ?? 0,
      },
    ];
  }
  return fees.projectFees.map((f) => ({
    label: f.label,
    amountCents: f.amountCents!,
  }));
}

/** Keep the investment breakdown additive on the signing page and PDF. */
export function investmentRows(totals: ProjectFees & { subtotalCents: number }) {
  if (!totals.projectFees?.length) return [];
  return [
    { label: 'Equipment & services', amountCents: totals.subtotalCents - (totals.projectFeesCents ?? 0) },
    ...feeRows(totals),
  ];
}
