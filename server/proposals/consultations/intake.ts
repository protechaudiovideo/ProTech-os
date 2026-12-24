import { badRequest } from '../../lib/http';
import { consultationVisit, corroborates } from './estimate-match';
// Consultation intake (CNS-010..CNS-016): Ben's Zapier Zap (Plaud "new recording / transcript ready" → Webhooks by
// Zapier POST, JSON or form-encoded), Plaud's developer webhooks (signed events), an uploaded recording, or a pasted
// transcript. Field names are mapped tolerantly because Zapier lets the person choose and rename fields, and every
// value is treated as untrusted text. A recording id is filed once ("plaud:<id>"); a later event for the same
// recording fills in what was missing (for example the transcript after "recording completed").
import { createHash } from 'node:crypto';
import { eligibleRecording, salesKey } from './settings';
import { NOTES_ONLY } from '@shared/consultations';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { consultations, type Consultation, type ConsultationSource, type TranscriptSegmentRow } from '@shared/schema/consultations';
import type { Db } from '../../db';

const MAX_TITLE = 200;
const AUTO_SALES_AGE_MS = 7 * 86400000;
const clientVisitTitle = /\b(?:consultations?|site[ -]visits?|(?:client|home|residential|av|site) walkthroughs?)\b/i;
const notesOnlyTitle = /\b(?:personal|private|internal|training|medical|dental|legal|service (?:call|visit|appointment)|troubleshooting|warranty|maintenance|repair)\b/i;

export interface NormalizedRecording {
  externalId: string | null;
  title: string;
  recordedAt: Date | null;
  durationSeconds: number | null;
  transcript: string | null;
  segments: TranscriptSegmentRow[];
  summary: string | null;
  /** https only; anything else is dropped (and noted). */
  audioUrl: string | null;
  /** Plaud event name when it came from the developer platform. */
  event: string | null;
  notes: string[];
}

type Bag = Record<string, unknown>;

/** Flattens nested objects to lower-case keys without separators ("data.file_id" → "datafileid" and "fileid"). */
function flatten(input: unknown, prefix = '', out: Map<string, unknown> = new Map(), depth = 0): Map<string, unknown> {
  if (depth > 4 || input === null || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input as Bag)) {
    const key = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      flatten(v, prefix + key, out, depth + 1);
    } else {
      if (!out.has(key)) out.set(key, v);
      if (prefix && !out.has(prefix + key)) out.set(prefix + key, v);
    }
  }
  return out;
}

function pick(map: Map<string, unknown>, names: string[]): unknown {
  for (const n of names) {
    const v = map.get(n);
    if (v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')) return v;
  }
  return undefined;
}

const str = (v: unknown, max?: number): string | null => {
  if (v === undefined || v === null) return null;
  const s = (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '').replace(/\u0000/g, '').trim();
  return s ? (max === undefined ? s : s.slice(0, max)) : null;
};

function parseDate(v: unknown): Date | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{10,13}$/.test(v.trim()))) {
    const n = Number(v);
    const d = new Date(n < 1e12 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === 'string') {
    const d = new Date(v.trim());
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Seconds; "ms" keys and very large numbers are milliseconds; "1:02:03" / "62:03" are clock times. */
function parseDuration(map: Map<string, unknown>): number | null {
  const ms = pick(map, ['durationms', 'durationmillis', 'lengthms']);
  if (ms !== undefined && Number.isFinite(Number(ms))) return Math.round(Number(ms) / 1000);
  const v = pick(map, ['duration', 'durationseconds', 'durationsec', 'length', 'recordingduration', 'audioduration']);
  if (v === undefined) return null;
  if (typeof v === 'string' && /^\d{1,2}(:\d{2}){1,2}$/.test(v.trim())) {
    return v.trim().split(':').map(Number).reduce((t, n) => t * 60 + n, 0);
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n > 86_400 ? n / 1000 : n);
}

export function httpsUrl(v: unknown): string | null {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const clock = (s: string): number | null => {
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((t, n) => t * 60 + n, 0);
};

/**
 * Splits a plain transcript into speaker turns. Understands "Speaker 1: text", "[00:01:02] Ben: text",
 * "Speaker 1 00:00:05" header lines (Plaud's export) followed by text, and SRT/VTT cues; other text stays as is.
 */
export function segmentsFromText(text: string): TranscriptSegmentRow[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: TranscriptSegmentRow[] = [];
  let pendingSpeaker: string | null = null;
  let pendingStart: number | null = null;
  const push = (speaker: string, start: number | null, body: string) => {
    const t = body.trim();
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.speaker === speaker && start === null) last.text = `${last.text} ${t}`;
    else out.push({ speaker, start, end: null, text: t });
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^WEBVTT/i.test(line) || /^\d+$/.test(line) || /^\d{2}:\d{2}:\d{2}[.,]\d{3}\s+-->/.test(line)) continue;
    let m = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+([^:]{1,40}):\s*(.*)$/.exec(line);
    if (m) {
      push(m[2]!.trim(), clock(m[1]!), m[3]!);
      pendingSpeaker = null;
      continue;
    }
    m = /^([A-Za-z][\w .'-]{0,39}?)\s+\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?$/.exec(line);
    if (m && /^(speaker|[A-Z])/i.test(m[1]!)) {
      pendingSpeaker = m[1]!.trim();
      pendingStart = clock(m[2]!);
      continue;
    }
    m = /^(Speaker\s*\d+|[A-Z][\w.'-]*(?:\s[A-Z][\w.'-]*)?):\s*(.*)$/.exec(line);
    if (m && m[1]!.length <= 30) {
      push(m[1]!.trim(), null, m[2]!);
      pendingSpeaker = null;
      continue;
    }
    if (pendingSpeaker) {
      out.push({ speaker: pendingSpeaker, start: pendingStart, end: null, text: line });
      pendingSpeaker = null;
      pendingStart = null;
      continue;
    }
    const last = out[out.length - 1];
    if (last) last.text = `${last.text} ${line}`;
    else out.push({ speaker: 'Speaker', start: null, end: null, text: line });
  }
  return out;
}

function segmentsFromArray(arr: unknown[]): TranscriptSegmentRow[] {
  const out: TranscriptSegmentRow[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const m = flatten(item);
    const text = str(pick(m, ['text', 'content', 'transcript', 'sentence', 'words']));
    if (!text) continue;
    const speakerRaw = pick(m, ['speaker', 'speakername', 'name', 'role', 'speakerid']);
    const speaker = typeof speakerRaw === 'number' ? `Speaker ${speakerRaw + 1}` : str(speakerRaw, 60) ?? 'Speaker';
    const toSec = (v: unknown, isMs: boolean) => (v === undefined || !Number.isFinite(Number(v)) ? null : Number(v) / (isMs ? 1000 : 1));
    const startMs = pick(m, ['starttimems', 'startms']);
    const endMs = pick(m, ['endtimems', 'endms']);
    // Plaud transcript exports with a segment UID use millisecond offsets.
    // Generic timestamped Zapier payloads continue to use seconds.
    const exported = m.has('segmentuid') && m.has('starttime') && m.has('endtime');
    const start = startMs !== undefined ? toSec(startMs, true) : toSec(pick(m, ['start', 'starttime', 'begin']), exported);
    const end = endMs !== undefined ? toSec(endMs, true) : toSec(pick(m, ['end', 'endtime']), exported);
    out.push({ speaker, start, end, text });
  }
  return out;
}

export function transcriptFromSegments(segments: TranscriptSegmentRow[]): string {
  return segments.map((s) => `${s.speaker}: ${s.text}`).join('\n');
}

const ID_KEYS = ['recordingid', 'fileid', 'noteid', 'recordid', 'audioid', 'datafileid', 'datarecordingid', 'dataid', 'id', 'uuid'];
const TITLE_KEYS = ['title', 'filename', 'name', 'subject', 'recordingtitle', 'notetitle'];
const DATE_KEYS = ['starttime', 'startat', 'recordedat', 'recordingstarttime', 'createdat', 'createtime', 'created', 'date', 'time', 'timestamp'];
const TRANSCRIPT_KEYS = ['transcript', 'transcription', 'transcripttext', 'fulltranscript', 'trans', 'fulltext', 'content', 'text'];
const SUMMARY_KEYS = ['summary', 'aisummary', 'summarytext', 'abstract', 'notes', 'aisummarytext'];
const AUDIO_KEYS = ['audiourl', 'fileurl', 'downloadurl', 'recordingurl', 'mediaurl', 'audio', 'url', 'presignedurl', 'tempurl'];

function findArray(body: unknown, depth = 0): unknown[] | null {
  if (!body || typeof body !== 'object' || depth > 3) return null;
  for (const [k, v] of Object.entries(body as Bag)) {
    const key = k.toLowerCase().replace(/[^a-z]/g, '');
    if (Array.isArray(v) && /(transcript|transcription|segments|utterances|sentences|trans)/.test(key) && v.some((x) => x && typeof x === 'object')) return v;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = findArray(v, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

/** Maps a Zapier or Plaud payload (JSON or form fields) to one recording. */
export function normalizePlaudPayload(body: unknown): NormalizedRecording {
  const notes: string[] = [];
  let parsed: unknown = body;
  // Zapier's form mode sometimes carries the whole thing as one JSON field.
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const k of ['payload', 'data', 'json']) {
      const v = (parsed as Bag)[k];
      if (typeof v === 'string' && /^\s*[{[]/.test(v)) {
        try {
          parsed = { ...(parsed as Bag), [k]: JSON.parse(v) };
        } catch {
          /* keep as text */
        }
      }
    }
  }
  const map = flatten(parsed);
  const event = str(pick(map, ['event', 'eventtype', 'type', 'topic']), 80);
  const rawId = str(pick(map, ID_KEYS), 200);
  const externalId = rawId ? `plaud:${rawId.replace(/\s+/g, '')}` : null;
  const arr = findArray(parsed);
  if (arr && (pick(map, ['nextcursor']) ||
    (map.has('contentfingerprint') && (Number(map.get('total')) > arr.length || Number(map.get('offset')) > 0)))) {
    throw badRequest('Incomplete transcript. Combine all Plaud pages for the same recording before submitting.');
  }
  let segments: TranscriptSegmentRow[] = arr ? segmentsFromArray(arr) : [];
  let transcript: string | null = null;
  const tv = pick(map, TRANSCRIPT_KEYS);
  if (typeof tv === 'string' && tv.trim()) {
    transcript = tv.replace(/\u0000/g, '');
    if (!segments.length) segments = segmentsFromText(transcript);
  } else if (segments.length) {
    transcript = transcriptFromSegments(segments);
  }
  const audioRaw = pick(map, AUDIO_KEYS);
  const audioUrl = httpsUrl(audioRaw);
  if (audioRaw !== undefined && !audioUrl) notes.push('The recording link was not an https address, so it was not used.');
  const stamp = pick(map, DATE_KEYS);
  // Plaud file exports use UTC start_at values without a suffix. Do not
  // reinterpret them in the worker's local timezone or override an offset.
  const utcFile = /^f_[a-f0-9]{32}$/i.test(rawId ?? '') && stamp === map.get('startat')
    && typeof stamp === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(stamp);
  const recordedAt = parseDate(utcFile ? stamp + 'Z' : stamp);
  const title = str(pick(map, TITLE_KEYS), MAX_TITLE) ?? (recordedAt ? `Consultation ${recordedAt.toISOString().slice(0, 10)}` : 'Consultation recording');
  return {
    externalId,
    title,
    recordedAt,
    durationSeconds: parseDuration(map),
    transcript,
    segments,
    summary: str(pick(map, SUMMARY_KEYS)),
    audioUrl,
    event,
    notes,
  };
}

export interface FileResult {
  consultation: Consultation;
  created: boolean;
  /** True when an existing recording got something it was missing (a transcript or a link). */
  updated: boolean;
}

// Earlier intake clipped a summary or array turn at 20k and assembled text at
// 400k. Only accept an exact continuation at one of these historical cutoffs.
function extendsClippedText(old: string | null, next: string | null, cutoff: number) {
  return old?.length === cutoff && !!next && next.length > cutoff && next.startsWith(old);
}

function restoresTranscript(existing: Consultation, rec: NormalizedRecording) {
  if (!existing.transcript || !rec.transcript || existing.draft || existing.quoteId) return false;
  if (extendsClippedText(existing.transcript, rec.transcript, 400_000)) return true;
  // A clipped turn in the middle of a segment array is not a prefix of
  // the full recording. Require every other turn and its metadata to match.
  if (existing.segments.length !== rec.segments.length ||
      !existing.segments.some(s => s.text.length === 20_000) ||
      existing.transcript !== transcriptFromSegments(existing.segments) ||
      rec.transcript !== transcriptFromSegments(rec.segments)) return false;
  return rec.transcript.length > existing.transcript.length && existing.segments.every((s, i) => {
    const incoming = rec.segments[i]!;
    return s.speaker === incoming.speaker && s.start === incoming.start && s.end === incoming.end &&
      (s.text === incoming.text || extendsClippedText(s.text, incoming.text, 20_000));
  });
}

/**
 * Files a recording: new, or merged into the one with the same recording id. A merge only fills in what is missing,
 * and puts the consultation back in the queue when it was waiting for exactly that.
 */
export async function fileRecording(db: Db, rec: NormalizedRecording, source: ConsultationSource, opts: { createdById?: string | null } = {}): Promise<FileResult> {
  const webhook = source === 'plaud' || source === 'zapier';
  // Some Zapier templates omit the recording id. Deduplicate exact replays
  // without combining unrelated recordings by customer or calendar day.
  const externalId = rec.externalId ?? (webhook && (rec.transcript || rec.audioUrl)
    ? 'plaud-replay:' + createHash('sha256').update(JSON.stringify([rec.title, rec.recordedAt, rec.transcript || rec.audioUrl])).digest('hex')
    : null);
  // Recognize new client visit titles first. Ambiguous titles still need calendar and transcript corroboration.
  const tested = webhook && Boolean(await salesKey(db));
  async function identify(title: string, at: Date | null, text: string | null) {
    if (!tested || !text?.trim() || /^\[/.test(title.trim()) || notesOnlyTitle.test(title)) return null;
    if (at && Math.abs(Date.now() - at.getTime()) >= AUTO_SALES_AGE_MS) return null;
    const salesTitle = ('[Sales] ' + title).slice(0, MAX_TITLE);
    if (clientVisitTitle.test(title)) return salesTitle;
    if (!at) return null;
    const visit = await consultationVisit(db, at).catch(() => null);
    return visit && corroborates(visit, text) ? salesTitle : null;
  }
  const identified = await identify(rec.title, rec.recordedAt, rec.transcript);
  const title = identified ?? rec.title;
  const notesOnly = webhook && (!eligibleRecording({ source, title }) || !tested);
  const values = {
    source,
    externalId,
    title,
    recordedAt: rec.recordedAt,
    durationSeconds: rec.durationSeconds,
    audioUrl: rec.audioUrl,
    transcript: rec.transcript,
    segments: rec.segments,
    summary: rec.summary,
    status: notesOnly ? 'needs_person' as const : 'received' as const,
    statusReason: notesOnly ? NOTES_ONLY : rec.notes.join(' ') || null,
    createdById: opts.createdById ?? null,
  };
  if (!externalId) {
    const [row] = await db.insert(consultations).values(values).returning();
    return { consultation: row!, created: true, updated: false };
  }
  const [inserted] = await db.insert(consultations).values(values).onConflictDoNothing({ target: consultations.externalId, where: sql`external_id is not null` }).returning();
  if (inserted) return { consultation: inserted, created: true, updated: false };
  const [existing] = await db.select().from(consultations).where(eq(consultations.externalId, externalId));
  if (!existing) throw new Error('Consultation vanished while filing');
  const patch: Partial<typeof consultations.$inferInsert> = {};
  const repairTranscript = webhook && !!rec.externalId && restoresTranscript(existing, rec);
  if ((!existing.transcript && rec.transcript) || repairTranscript) {
    Object.assign(patch, { transcript: rec.transcript, segments: rec.segments });
  }
  if (!existing.audioUrl && rec.audioUrl) patch.audioUrl = rec.audioUrl;
  if (rec.summary && (!existing.summary || (webhook && rec.externalId && extendsClippedText(existing.summary, rec.summary, 20_000)))) {
    patch.summary = rec.summary;
  }
  if (!existing.recordedAt && rec.recordedAt) patch.recordedAt = rec.recordedAt;
  if (!existing.durationSeconds && rec.durationSeconds) patch.durationSeconds = rec.durationSeconds;
  if (!Object.keys(patch).length) return { consultation: existing, created: false, updated: false };
  // Waiting for a transcript or a recording? Then it can go again.
  // The file, transcript and recording time can arrive in separate deliveries.
  // Only reconsider a newly completed recording, never an old replay or a private tag.
  const fresh = !repairTranscript && tested && existing.statusReason === NOTES_ONLY && !existing.draft &&
    !!(patch.transcript || patch.recordedAt) && !!(existing.transcript || patch.transcript) &&
    Date.now() - existing.createdAt.getTime() < AUTO_SALES_AGE_MS;
  const protectedTitle = (value: string) =>
    !eligibleRecording({ title: value, source }) && (/^\[/.test(value.trim()) || notesOnlyTitle.test(value));
  if (fresh && !protectedTitle(existing.title) && !protectedTitle(rec.title)) {
    const label = eligibleRecording({ source, title: existing.title }) ? existing.title :
      eligibleRecording({ source, title: rec.title }) ? rec.title :
      await identify(existing.title, existing.recordedAt ?? rec.recordedAt, existing.transcript ?? rec.transcript) ??
      (rec.title === existing.title ? null :
        await identify(rec.title, existing.recordedAt ?? rec.recordedAt, existing.transcript ?? rec.transcript));
    if (label) patch.title=label;
  }
  const waiting = existing.status === 'needs_person' && !existing.draft &&
    (Boolean(patch.title) || (existing.statusReason !== NOTES_ONLY && !existing.transcript));
  const [row] = await db
    .update(consultations)
    .set({ ...patch, ...(waiting ? { status: 'received' as const, statusReason: null, attempts: 0 } : {}), updatedAt: new Date() })
    .where(and(eq(consultations.id, existing.id), isNull(consultations.quoteId),
      ...(patch.transcript ? [existing.transcript ? eq(consultations.transcript, existing.transcript) : isNull(consultations.transcript)] : []),
      ...(repairTranscript ? [isNull(consultations.draft)] : []),
      ...(patch.summary ? [existing.summary ? eq(consultations.summary, existing.summary) : isNull(consultations.summary)] : []),
      ...(patch.recordedAt ? [isNull(consultations.recordedAt)] : []),
      ...(waiting ? [eq(consultations.status,'needs_person'),isNull(consultations.draft)] : [])))
    .returning();
  return { consultation: row ?? existing, created: false, updated: Boolean(row) };
}
