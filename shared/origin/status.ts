// Origin Calculator load scale (decision D-13): one scale for the engine, the screen and the PDF.
// These are the calculator's own cutoffs, the ones it picks amplifiers by (85% is the selection ceiling).

export type LoadStatus = 'risk' | 'high' | 'aboveTarget' | 'optimal' | 'oversized';

export function loadStatus(percent: number): LoadStatus {
  if (percent >= 90) return 'risk';
  if (percent >= 85) return 'high';
  if (percent >= 80) return 'aboveTarget';
  if (percent >= 30) return 'optimal';
  return 'oversized';
}

export const LOAD_STATUS_LABEL: Record<LoadStatus, string> = {
  risk: 'Risk',
  high: 'High',
  aboveTarget: 'Above Target',
  optimal: 'Optimal',
  oversized: 'Oversized',
};
