/** Stored alongside NEW checks / explicit future admin edits; never backfilled. */
export type PaycheckCalculationMetadata = {
  policy: "weekly-40";
  calculatedRegularMinutes: number | null;
  calculatedOvertimeMinutes: number | null;
  manualOvertimeMinutes: number | null;
};

export const paycheckMetadataKey = (id: string) => `paycheck-calculation:${id}`;

export function parsePaycheckMetadata(value: string): PaycheckCalculationMetadata {
  const data = JSON.parse(value);
  if (data.policy !== "weekly-40" || !["calculatedRegularMinutes", "calculatedOvertimeMinutes", "manualOvertimeMinutes"]
    .every(key => data[key] === null || (Number.isSafeInteger(data[key]) && data[key] >= 0))) {
    throw new Error("Invalid paycheck calculation metadata");
  }
  return data;
}

export function effectiveOvertime(calculated: number, manual: number | null | undefined) {
  return manual ?? calculated; // Explicit zero is an override too.
}
