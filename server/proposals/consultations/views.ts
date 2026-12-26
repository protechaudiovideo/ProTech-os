// What the Consultations pages, the editor banner and the MCP tools see (CNS-060..CNS-066). Prices are sell prices
// (Proposals users see those already); costs never leave the server here.
import { segmentsFromText } from './intake';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { customers } from '@shared/schema';
import { consultationRuns, consultations, type Consultation } from '@shared/schema/consultations';
import { NOTES_ONLY, CONSULTATION_SOURCE_LABELS, CONSULTATION_STATUS_LABELS, type ConsultationDetail, type ConsultationListItem } from '@shared/consultations';
import type { Db } from '../../db';
import { os } from '../os/context';
import { eligibleRecording, salesKey, resolveKey } from './settings';

type QuoteRef = { id: string; label: string; status: string };

async function quoteRefs(ids: string[]): Promise<Map<string, QuoteRef>> {
  const want = [...new Set(ids.filter(Boolean))];
  if (!want.length) return new Map();
  const { ctx, tenantId } = await os();
  const out = new Map<string, QuoteRef>();
  for (const id of want) {
    const r = (await ctx.db.prepare('SELECT q.id, q.version, q.status, q.content FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id WHERE q.tenant_id = ? AND q.id = ? AND o.deleted_at IS NULL').get(tenantId, id)) as { id: string; version: number; status: string; content: string } | undefined;
    if (!r) continue;
    let title = '';
    try {
      title = String((JSON.parse(r.content) as { title?: string }).title ?? '').trim();
    } catch {
      /* keep the plain label */
    }
    // Plain words, no proposal codes on screens (Ben's preference).
    out.set(r.id, { id: r.id, label: `${title || 'Draft proposal'}, version ${r.version}`, status: r.status });
  }
  return out;
}

async function customerNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter(Boolean))];
  if (!want.length) return new Map();
  const rows = await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(inArray(customers.id, want));
  return new Map(rows.map((r) => [r.id, r.name]));
}

function item(c: Consultation, names: Map<string, string>, quotes: Map<string, QuoteRef>): ConsultationListItem {
  // Retire the old key-setup instructions without changing saved transcripts or drafts.
  const statusReason = c.statusReason?.includes('no Claude key is set') ? NOTES_ONLY : c.statusReason;
  return {
    id: c.id,
    title: c.title,
    source: c.source,
    sourceLabel: CONSULTATION_SOURCE_LABELS[c.source] ?? c.source,
    status: c.status,
    statusLabel: c.status === 'draft_ready' && c.draft?.estimateTaxBps !== undefined && c.draft.stoppedReason
      ? 'Incomplete estimate' : statusReason === NOTES_ONLY ? 'Notes only' : CONSULTATION_STATUS_LABELS[c.status] ?? c.status,
    statusReason,
    recordedAt: c.recordedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    durationSeconds: c.durationSeconds,
    customer: c.customerId && names.has(c.customerId) ? { id: c.customerId, name: names.get(c.customerId)! } : null,
    quote: c.quoteId ? quotes.get(c.quoteId) ?? null : null,
    openQuestions: c.openQuestions.length,
  };
}

export async function listConsultations(db: Db, opts: { status?: string | null; limit?: number } = {}): Promise<ConsultationListItem[]> {
  const rows = await db
    .select()
    .from(consultations)
    .where(opts.status ? eq(consultations.status, opts.status as Consultation['status']) : undefined)
    .orderBy(desc(sql`coalesce(${consultations.recordedAt}, ${consultations.createdAt})`))
    .limit(Math.min(opts.limit ?? 100, 200));
  const [names, quotes] = await Promise.all([customerNames(db, rows.map((r) => r.customerId!).filter(Boolean)), quoteRefs(rows.map((r) => r.quoteId!).filter(Boolean))]);
  return rows.map((r) => item(r, names, quotes));
}

export async function getConsultationRow(db: Db, id: string): Promise<Consultation | null> {
  const [row] = await db.select().from(consultations).where(eq(consultations.id, id));
  return row ?? null;
}

export async function consultationDetail(db: Db, c: Consultation): Promise<ConsultationDetail> {
  const ids = [c.customerId, ...c.customerSuggestions.map((s) => s.customerId)].filter((x): x is string => Boolean(x));
  const [names, quotes, runs, claude, deepgram, openai] = await Promise.all([
    customerNames(db, ids),
    quoteRefs(c.quoteId ? [c.quoteId] : []),
    db.select().from(consultationRuns).where(eq(consultationRuns.consultationId, c.id)).orderBy(desc(consultationRuns.startedAt)).limit(10),
    resolveKey(db, 'claude'),
    resolveKey(db, 'deepgram'),
    eligibleRecording(c) ? salesKey(db) : null,
  ]);
  const d = c.draft;
  // Earlier plain-text imports clipped the displayed speaker turn at 20k.
  // Reconstruct from the stored original without changing the consultation.
  const segments = c.source === 'paste' && c.transcript && c.segments.some((s) => s.text.length === 20_000)
    ? segmentsFromText(c.transcript) : c.segments;
  return {
    ...item(c, names, quotes),
    transcript: segments.length ? null : c.transcript,
    segments,
    summary: c.summary,
    audioUrl: c.audioUrl,
    hasUploadedAudio: Boolean(c.audioFileKey),
    customerSource: c.customerSource,
    suggestions: c.customerSuggestions.filter((s) => names.has(s.customerId)).map((s) => ({ customerId: s.customerId, name: names.get(s.customerId)!, why: s.why })),
    openQuestionList: c.openQuestions,
    operatorNotes: c.operatorNotes,
    draft: d ? {
      monitoringOffer: d.monitoringOffer,
      pendingProducts: d.pendingProducts,
      title: d.title, summary: d.summary, scope: d.scope, assumptions: d.assumptions, rooms: d.rooms,
      lines: d.lines.map((l) => ({ key: l.key, clientSupplied: l.clientSupplied, name: l.name, manufacturer: l.manufacturer, model: l.model, quantity: l.quantity, room: l.room, system: l.system, note: l.note, unitPriceCents: l.priceCents, laborHoursPerUnit: l.laborHoursPerUnit })),
      labor: d.labor,
      equipmentCents: Math.round(d.lines.reduce((t, l) => t + l.quantity * l.priceCents, 0)),
      laborHours: Math.round((d.lines.reduce((t, l) => t + l.quantity * l.laborHoursPerUnit, 0) + d.labor.reduce((t, l) => t + l.hours, 0)) * 100) / 100,
      finished: d.finished,
      stoppedReason: d.stoppedReason ?? null,
    } : null,
    runs: runs.map((r) => ({
      id: r.id, kind: r.kind, status: r.status, model: r.model, startedAt: r.startedAt.toISOString(), ms: r.ms,
      inputTokens: r.inputTokens + r.cacheWriteTokens, outputTokens: r.outputTokens, cacheReadTokens: r.cacheReadTokens,
      costCents: Math.round(Number(r.costMicroCents)) / 100, toolCalls: r.toolCalls, rejectedCalls: r.rejectedCalls, error: r.error,
    })),
    ready: { openai: Boolean(openai), claude: Boolean(claude), deepgram: Boolean(deepgram) },
  };
}

/** The consultation a proposal was drafted from (any version it made), for the editor's banner. */
export async function consultationForQuote(db: Db, quoteId: string) {
  const [direct] = await db.select().from(consultations).where(eq(consultations.quoteId, quoteId)).limit(1);
  let row: Consultation | null = direct ?? null;
  if (!row) {
    const [run] = await db.select({ consultationId: consultationRuns.consultationId }).from(consultationRuns).where(eq(consultationRuns.quoteId, quoteId)).limit(1);
    if (run) row = await getConsultationRow(db, run.consultationId);
  }
  if (!row) return null;
  return { id: row.id, title: row.title, recordedAt: row.recordedAt?.toISOString() ?? null, openQuestions: row.openQuestions, latest: row.quoteId === quoteId };
}
