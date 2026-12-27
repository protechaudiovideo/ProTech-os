import type { Consultation } from '@shared/schema/consultations';
import { cleanTranscript } from './design';
import { excerpts } from './openai-draft';

// Only these holds can be lifted by a later delivery. A human hold, a
// withdrawal or a prior draft is never permission to start another run.
const WAIT_BOTH = 'Waiting for the complete transcript and detailed summary from PLAUD.';
const WAIT_TRANSCRIPT = 'Waiting for the complete transcript from PLAUD.';
const WAIT_SUMMARY = 'Waiting for the detailed summary from PLAUD.';
export const awaitingPlaud = (reason: string | null) =>
  reason === WAIT_BOTH || reason === WAIT_TRANSCRIPT || reason === WAIT_SUMMARY;

export function recorderText(value: string | null | undefined) {
  const text = value?.trim();
  return text && !/^(?:n\/?a|null|none|undefined|pending|processing|in progress|not ready|unavailable|\[\]|\{\})[. …]*$/i.test(text)
    ? text : null;
}

type Recording = Pick<Consultation,'source'|'transcript'|'segments'|'summary'>;
export function missingPlaudEvidence(row: Recording) {
  if (row.source !== 'plaud' && row.source !== 'zapier') return null;
  // Check the actual recording before installer clarifications are appended.
  // Empty or fully withheld evidence cannot support an estimate. The exact
  // old clipping limits are also the repair boundaries used by intake.
  const raw = recorderText(row.transcript) ?? row.segments.map(s => s.text).join('\n');
  const summary = recorderText(row.summary);
  const spoken = !!raw && raw.length !== 400_000 && !row.segments.some(s => s.text.length === 20_000)
    && cleanTranscript(raw).some(line => !!recorderText(line));
  const detailed = !!summary && summary !== raw.trim() && summary.length !== 20_000 && excerpts(summary).length > 0;
  return spoken ? detailed ? null : WAIT_SUMMARY : detailed ? WAIT_TRANSCRIPT : WAIT_BOTH;
}
