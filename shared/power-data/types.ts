/** Values are in watts under the condition in note. Never use a PoE or AC
 * output capacity as equipment input power. */
export type PowerEvidence = {
  basis: 'maximum' | 'rated' | 'typical' | 'supply' | 'poe' | 'base' | 'standby' | 'unknown';
  watts?: number;
  url: string;
  note: string;
};

export type PowerInfo = {
  basis: PowerEvidence['basis'] | 'stored' | 'reference' | 'passive';
  /** Manufacturer figure for the stated condition. Only operating AC input
   * belongs in DeviceSpec.watts. A DC supply limit stays here. */
  watts: number | null;
  url: string | null;
  note: string;
  derived: boolean;
  needsReview: boolean;
};
