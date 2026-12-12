// Transcription (CNS-020..CNS-022): a recording without a transcript goes to Deepgram's pre-recorded API
// (nova-3, smart format, speaker labels, punctuation) by its https link or as the uploaded bytes. Speaker labels are
// kept ("Speaker 1", "Speaker 2"). The fetch is injectable; tests never reach Deepgram.
import type { TranscriptSegmentRow } from '@shared/schema/consultations';
import { transcriptFromSegments } from './intake';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEEPGRAM_URL = 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&diarize=true&punctuate=true&utterances=true';
export const TRANSCRIBE_TIMEOUT_MS = 240_000;

export class TranscriptionError extends Error {
  constructor(message: string, public retryable: boolean) {
    super(message);
  }
}

interface DeepgramUtterance { start?: number; end?: number; transcript?: string; speaker?: number }
interface DeepgramResponse {
  metadata?: { duration?: number; request_id?: string };
  results?: {
    utterances?: DeepgramUtterance[];
    channels?: Array<{ alternatives?: Array<{ transcript?: string; paragraphs?: { paragraphs?: Array<{ speaker?: number; start?: number; end?: number; sentences?: Array<{ text?: string }> }> } }> }>;
  };
}

export interface TranscriptionResult {
  transcript: string;
  segments: TranscriptSegmentRow[];
  durationSeconds: number | null;
  requestId: string | null;
  ms: number;
}

/** Deepgram's answer → speaker turns (utterances, else paragraphs, else the plain transcript). */
export function segmentsFromDeepgram(body: DeepgramResponse): TranscriptSegmentRow[] {
  const speaker = (n: number | undefined) => `Speaker ${(n ?? 0) + 1}`;
  const out: TranscriptSegmentRow[] = [];
  for (const u of body.results?.utterances ?? []) {
    const text = (u.transcript ?? '').trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.speaker === speaker(u.speaker)) {
      last.text = `${last.text} ${text}`;
      last.end = u.end ?? last.end;
    } else out.push({ speaker: speaker(u.speaker), start: u.start ?? null, end: u.end ?? null, text });
  }
  if (out.length) return out;
  const alt = body.results?.channels?.[0]?.alternatives?.[0];
  for (const p of alt?.paragraphs?.paragraphs ?? []) {
    const text = (p.sentences ?? []).map((s) => s.text ?? '').join(' ').trim();
    if (text) out.push({ speaker: speaker(p.speaker), start: p.start ?? null, end: p.end ?? null, text });
  }
  if (out.length) return out;
  const plain = (alt?.transcript ?? '').trim();
  return plain ? [{ speaker: 'Speaker 1', start: 0, end: null, text: plain }] : [];
}

export async function transcribeWithDeepgram(
  fetchFn: FetchLike,
  apiKey: string,
  source: { url: string } | { bytes: Buffer; contentType: string },
  timeoutMs = TRANSCRIBE_TIMEOUT_MS,
): Promise<TranscriptionResult> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetchFn(DEEPGRAM_URL, {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'url' in source ? 'application/json' : source.contentType,
        Accept: 'application/json',
      },
      body: 'url' in source ? JSON.stringify({ url: source.url }) : new Uint8Array(source.bytes),
      signal: AbortSignal.timeout(Math.max(10_000, timeoutMs)),
      redirect: 'error',
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') throw new TranscriptionError('Deepgram did not finish in time. It will be tried again.', true);
    throw new TranscriptionError('ProTech OS could not reach Deepgram. It will be tried again.', true);
  }
  if (res.status === 401 || res.status === 403) throw new TranscriptionError('Deepgram refused the key. Check the Deepgram key on Admin → Integrations → Plaud recorder.', false);
  if (res.status === 402) throw new TranscriptionError('Deepgram says the account is out of credit.', false);
  if (res.status === 429) throw new TranscriptionError('Deepgram is busy (rate limit). It will be tried again.', true);
  if (res.status >= 500) throw new TranscriptionError(`Deepgram had a problem (${res.status}). It will be tried again.`, true);
  if (res.status >= 400) throw new TranscriptionError('Deepgram could not read this recording (the link may have expired or the file is not audio). Upload the file or paste the transcript.', false);
  let body: DeepgramResponse;
  try {
    body = (await res.json()) as DeepgramResponse;
  } catch {
    throw new TranscriptionError('Deepgram answered with something unreadable. It will be tried again.', true);
  }
  const segments = segmentsFromDeepgram(body);
  if (!segments.length) throw new TranscriptionError('Deepgram heard no speech in this recording.', false);
  return {
    transcript: transcriptFromSegments(segments),
    segments,
    durationSeconds: body.metadata?.duration ? Math.round(body.metadata.duration) : null,
    requestId: body.metadata?.request_id ?? null,
    ms: Date.now() - started,
  };
}
