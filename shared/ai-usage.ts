// Money is in millionths of a US dollar. Incurred is the saved or
// reconstructed estimate for metered work, never a provider invoice.
export type AiCounts = {
  attempts: number;
  metered: number;
  incurredMicros: number;
  reservedMicros: number;
  // Attempts with an unknown or incomplete charge. A partial receipt can
  // contribute to incurredMicros and still need reconciliation.
  unknownCost: number;
  // Sum of known elapsed task times, excluding untimed attempts.
  durationMs: number;
  timed: number;
};

export type AiTask = AiCounts & {
  id: string;
  task: string;
  provider: string;
  gap: string | null;
};

export type AiUsage = {
  from: string;
  to: string;
  currency: 'USD';
  totals: AiCounts;
  tasks: AiTask[];
  gaps: string[];
};
