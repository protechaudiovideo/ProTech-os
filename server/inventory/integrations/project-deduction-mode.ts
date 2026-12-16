export type ProjectDeductionRevertMode = "flag" | "restore";

// Deliberately not cached: each request uses one consistent mode snapshot.
// Missing, misspelled and otherwise invalid values are always conservative.
export function projectDeductionRevertMode(): ProjectDeductionRevertMode {
  return process.env.PROJECT_DEDUCTION_REVERT_MODE === "restore" ? "restore" : "flag";
}
