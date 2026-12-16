import { LIMITS } from './constants';

/**
 * Transcript normalization and deterministic segmentation.
 *
 * - Normalizes BOM and CRLF/CR line endings.
 * - WebVTT: skips the WEBVTT header and NOTE/STYLE/REGION metadata blocks, strips cue
 *   settings, voice/class/style/timestamp tags; keeps cue timestamps and <v Speaker> names.
 * - SRT: strips cue numbers and timing syntax (timestamps are kept as segment fields)
 *   and formatting tags such as <i>, <b>, <font>, {\an8}.
 * - Plain text (Plaud exports, pasted notes): recognizes "Speaker 1 00:00:03" headers,
 *   "[00:01:02] Jordan: text" and "Jordan: text" turns. Lines that merely begin with
 *   "NOTE" are ordinary content in plain text.
 * - Long turns are split on whitespace into segments of at most ~1,200 characters.
 * - Segment IDs are S0001, S0002, … in document order (deterministic for identical input).
 */

export interface TranscriptSegment {
  id: string;
  speaker: string;
  start: string;
  end: string;
  text: string;
}

export type TranscriptFormat = 'vtt' | 'srt' | 'text';

export function normalizeTranscriptText(input: string): string {
  return input.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

const TS = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const TIMING_RE = new RegExp(String.raw`^\s*(${TS})\s*-->\s*(${TS})(?:\s+.*)?$`);

export function detectFormat(text: string): TranscriptFormat {
  const first = text.trimStart().split('\n', 1)[0] ?? '';
  if (/^WEBVTT(?:\s|$)/.test(first)) return 'vtt';
  const lines = text.split('\n');
  let timings = 0;
  for (let i = 1; i < lines.length && timings < 3; i++) {
    if (TIMING_RE.test(lines[i]) && /^\s*\d+\s*$/.test(lines[i - 1])) timings++;
  }
  if (timings >= 1 && /^\s*\d+\s*$/.test(lines.find((l) => l.trim() !== '') ?? '')) return 'srt';
  return 'text';
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lrm;|&rlm;/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Removes non-semantic subtitle markup while preserving the spoken words. */
function stripCueMarkup(s: string): string {
  return decodeEntities(
    s
      .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, '') // inline timestamp tags
      .replace(/<\/?(?:c|i|b|u|ruby|rt|lang|font|span)(?:[.\s][^>]*)?>/gi, '')
      .replace(/<\/v>/gi, '')
      .replace(/\{\\[^}]*\}/g, ''), // ASS-style overrides such as {\an8}
  );
}

interface Turn {
  speaker: string;
  start: string;
  end: string;
  text: string;
}

function parseVtt(text: string): Turn[] {
  const blocks = text.split(/\n{2,}/);
  const turns: Turn[] = [];
  blocks.forEach((block, bi) => {
    const lines = block.split('\n').filter((l, i, arr) => !(i === arr.length - 1 && l.trim() === ''));
    if (!lines.length || lines.every((l) => !l.trim())) return;
    const head = lines[0].trim();
    if (bi === 0 && /^WEBVTT(?:\s|$)/.test(head)) return; // header block
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(head)) return; // metadata blocks
    let i = 0;
    if (!TIMING_RE.test(lines[0])) i = 1; // optional cue identifier
    const m = TIMING_RE.exec(lines[i] ?? '');
    if (!m) return;
    const payload = lines.slice(i + 1);
    let speaker = '';
    const parts: string[] = [];
    for (const raw of payload) {
      const v = /<v(?:\.[^\s>]+)?\s+([^>]+)>/i.exec(raw);
      if (v && !speaker) speaker = v[1].trim();
      const line = stripCueMarkup(raw.replace(/<v(?:\.[^\s>]+)?\s+[^>]+>/gi, '')).trim();
      if (line) parts.push(line);
    }
    if (!parts.length) return;
    let body = parts.join(' ');
    if (!speaker) {
      const sp = SPEAKER_COLON_RE.exec(body);
      if (sp && isLikelySpeaker(sp[1])) {
        speaker = sp[1].trim();
        body = sp[2];
      }
    }
    turns.push({ speaker, start: m[1], end: m[2], text: body });
  });
  return turns;
}

function parseSrt(text: string): Turn[] {
  const blocks = text.split(/\n{2,}/);
  const turns: Turn[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    let i = 0;
    if (/^\s*\d+\s*$/.test(lines[0])) i = 1;
    const m = TIMING_RE.exec(lines[i] ?? '');
    if (!m) {
      // Not a cue: keep the words as content rather than dropping them.
      const body = stripCueMarkup(lines.join(' ')).trim();
      if (body) turns.push({ speaker: '', start: '', end: '', text: body });
      continue;
    }
    let body = stripCueMarkup(lines.slice(i + 1).join(' ')).replace(/\s+/g, ' ').trim();
    if (!body) continue;
    let speaker = '';
    const sp = SPEAKER_COLON_RE.exec(body);
    if (sp && isLikelySpeaker(sp[1])) {
      speaker = sp[1].trim();
      body = sp[2];
    }
    turns.push({ speaker, start: m[1], end: m[2], text: body });
  }
  return turns;
}

const SPEAKER_COLON_RE = /^([^:\n]{1,40}?):\s+([\s\S]+)$/;
const NOT_SPEAKERS = new Set(['note', 'notes', 'summary', 'todo', 'action', 'action items', 'agenda', 'http', 'https', 're', 'fwd', 'subject', 'date', 'time', 'location', 'address', 'budget', 'scope', 'ps']);

/** Heuristic for "Name: words" labels — conservative so ordinary sentences are not mistaken for speakers. */
export function isLikelySpeaker(label: string): boolean {
  const l = label.trim();
  if (!l || l.length > 40) return false;
  if (NOT_SPEAKERS.has(l.toLowerCase())) return false;
  if (/^speaker\s*\d+$/i.test(l)) return true;
  // Title-case words, up to four, letters/digits/.'- only, optionally followed by a short parenthetical
  // (e.g. "Jordan", "Pat Example", "Dr. Lee", "Alex (ProTech)").
  return /^[A-Z][\p{L}\d.'’-]*(?:\s+[A-Z\d][\p{L}\d.'’-]*){0,3}(?:\s+\([^()\n]{1,30}\))?$/u.test(l);
}

const HEADER_TS_ONLY = new RegExp(String.raw`^\s*\[?(${TS})\]?\s*$`);
const HEADER_SPEAKER_TS = new RegExp(String.raw`^\s*(.{1,60}?)\s+[\[(]?(${TS})[\])]?\s*$`);
const HEADER_TS_SPEAKER_TEXT = new RegExp(String.raw`^\s*\[?(${TS})\]?\s*[-–—]?\s*([^:\n]{1,40}?):\s*(.*)$`);
const HEADER_TS_TEXT = new RegExp(String.raw`^\s*\[(${TS})\]\s*(.+)$`);

function parseText(text: string): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) turns.push({ ...cur, text: cur.text.trim() });
    cur = null;
  };
  const start = (speaker: string, ts: string, body: string) => {
    flush();
    cur = { speaker, start: ts, end: '', text: body };
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) {
      // Blank line ends a paragraph only when it carries no speaker/timestamp (keeps Plaud turns intact).
      if (cur && !cur.speaker && !cur.start) flush();
      else if (cur) cur.text += '\n';
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = HEADER_TS_ONLY.exec(line))) {
      start(cur?.speaker && !cur.text.trim() ? cur.speaker : '', m[1], '');
      continue;
    }
    if ((m = HEADER_TS_SPEAKER_TEXT.exec(line)) && isLikelySpeaker(m[2])) {
      start(m[2].trim(), m[1], m[3]);
      continue;
    }
    if ((m = HEADER_TS_TEXT.exec(line))) {
      start('', m[1], m[2]);
      continue;
    }
    if ((m = HEADER_SPEAKER_TS.exec(line)) && isLikelySpeaker(m[1].replace(/[:\-–—]\s*$/, ''))) {
      start(m[1].replace(/[:\-–—]\s*$/, '').trim(), m[2], '');
      continue;
    }
    if ((m = SPEAKER_COLON_RE.exec(line)) && isLikelySpeaker(m[1])) {
      start(m[1].trim(), '', m[2]);
      continue;
    }
    if (!cur) cur = { speaker: '', start: '', end: '', text: '' };
    cur.text += (cur.text && !cur.text.endsWith('\n') ? '\n' : '') + line.trim();
  }
  flush();
  return turns.map((t) => ({ ...t, text: t.text.replace(/\n{2,}/g, '\n').trim() }));
}

/** Splits text into chunks of at most `max` characters, breaking on whitespace when possible. */
export function splitOnWhitespace(text: string, max: number = LIMITS.transcriptSegmentChars): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = -1;
    for (let i = max; i > max * 0.5; i--) {
      if (/\s/.test(rest[i])) {
        cut = i;
        break;
      }
    }
    if (cut === -1) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Merges consecutive subtitle cues from the same speaker into readable segments. */
function mergeCues(turns: Turn[], max: number): Turn[] {
  const out: Turn[] = [];
  for (const t of turns) {
    const prev = out[out.length - 1];
    if (prev && prev.speaker === t.speaker && prev.text.length + 1 + t.text.length <= max) {
      prev.text = `${prev.text} ${t.text}`;
      prev.end = t.end || prev.end;
    } else {
      out.push({ ...t });
    }
  }
  return out;
}

export function segmentTranscript(input: string, max: number = LIMITS.transcriptSegmentChars): { format: TranscriptFormat; segments: TranscriptSegment[] } {
  const text = normalizeTranscriptText(input);
  const format = detectFormat(text);
  let turns = format === 'vtt' ? parseVtt(text) : format === 'srt' ? parseSrt(text) : parseText(text);
  if (format !== 'text') turns = mergeCues(turns, max);
  const segments: TranscriptSegment[] = [];
  for (const t of turns) {
    const chunks = splitOnWhitespace(t.text, max);
    chunks.forEach((chunk, i) => {
      segments.push({
        id: `S${String(segments.length + 1).padStart(4, '0')}`,
        speaker: t.speaker,
        start: i === 0 ? t.start : '',
        end: i === chunks.length - 1 ? t.end : '',
        text: chunk,
      });
    });
  }
  return { format, segments };
}

/**
 * Evidence matching normalization (documented): Unicode NFKC, typographic quotes/dashes
 * folded to ASCII, all whitespace runs collapsed to one space, trimmed. Matching is
 * otherwise exact and case-sensitive.
 */
export function normalizeForEvidence(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when `quote` occurs in the segment text (or "Speaker: text" form) after normalization. */
export function evidenceOccursIn(segment: Pick<TranscriptSegment, 'text' | 'speaker'>, quote: string): boolean {
  const q = normalizeForEvidence(quote);
  if (q.replace(/\s/g, '').length < 4) return false;
  if (normalizeForEvidence(segment.text).includes(q)) return true;
  if (segment.speaker && normalizeForEvidence(`${segment.speaker}: ${segment.text}`).includes(q)) return true;
  return false;
}

export function segmentLabel(s: TranscriptSegment): string {
  return [s.id, s.start ? `[${s.start}]` : '', s.speaker ? `${s.speaker}:` : ''].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Analysis types (stored after server-side grounding)
// ---------------------------------------------------------------------------

export type Confidence = 'high' | 'medium' | 'low';

export interface SourceRef {
  segmentId: string;
  quote: string;
  /** Attached server-side from the cited segment, never from the model. */
  timestamp: string;
  speaker: string;
}

export interface AnalysisRequirement {
  description: string;
  sourceRefs: SourceRef[];
  verified: boolean;
}

export interface AnalysisProductMatch {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  priceCents: number;
  pricingStatus: 'verified' | 'needs_price' | 'sample';
  imageUrl: string;
}

export interface AnalysisItem {
  description: string;
  catalogProductId: string | null;
  quantity: number | null;
  location: string;
  system: string;
  rationale: string;
  confidence: Confidence;
  sourceRefs: SourceRef[];
  verified: boolean;
  product: AnalysisProductMatch | null;
  /** Item-level notes produced by grounding (e.g. removed citation, unknown catalog ID). */
  flags: string[];
}

export interface TranscriptAnalysis {
  title: string;
  summary: string;
  scope: string;
  assumptions: string[];
  exclusions: string[];
  questions: string[];
  requirements: AnalysisRequirement[];
  proposedItems: AnalysisItem[];
  warnings: string[];
  generatedAt: string;
  provider: { provider: string; model: string; responseId?: string };
  candidateCount: number;
}

export function isDraftable(item: Pick<AnalysisItem, 'catalogProductId' | 'quantity' | 'product'>): boolean {
  return !!item.catalogProductId && item.quantity !== null && !!item.product && item.product.pricingStatus !== 'needs_price';
}
