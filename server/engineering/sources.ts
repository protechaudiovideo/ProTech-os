import { and, asc, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';
import type { EngineeringContext, EngineeringSource } from '@shared/engineering';
import { answerText, QUESTIONS, SENSITIVE_IDS, type Answers } from '@shared/intake/logic';
import { segmentTranscript, type TranscriptSegment } from '@shared/proposals/transcript';
import type { RackDoc } from '@shared/rackbuilder-rules';
import { consultations as c, consultationRuns as runs } from '@shared/schema/consultations';
import { projects, timelineEvents as events } from '@shared/schema/core';
import { intakes } from '@shared/schema/intake';
import { layoutPlans } from '@shared/schema/layout';
import { projectRacks, projects as racks, rackVersions } from '@shared/schema/rackbuilder';
import { serviceSites as sites, siteEquipment as gear } from '@shared/schema/service';
import { eligibleRecording } from '../proposals/consultations/settings';
import type { Db } from '../db';

// Limit staff-facing excerpts to technical context. A source can be opened separately
// by an authorized editor. No sealed intake fields, audio URLs or raw files are read.
const sensitive = /[$€£¥@]|https?:|(?:\d[ ().+-]*){9}|\b(?:password|passcode|credential[s]?|access code|gate code|door code|alarm code|pin code|wifi key|token|secret|confidential|internal only|off the record|budget|dollars?|costs?|markup|margin|pricing|price|payment|deposit)\b/i;
export function excerpt(value?: string | null) {
  return (value ?? '').split(/\r?\n|(?<=[.!?])\s+/).map(s => s.trim())
    .filter(s => s && !sensitive.test(s)).join('\n');
}

function conversation(ctx: EngineeringContext, source: Omit<EngineeringSource, 'text'>,
  segments: Pick<TranscriptSegment, 'text' | 'speaker' | 'start'>[], transcript: string | null) {
  const turns = segments.length ? segments : segmentTranscript(transcript ?? '').segments;
  const mentions = ctx.lines.flatMap(line => [line.model, line.sku, line.location, line.system])
    .map(s => s?.trim().toLowerCase()).filter(s => s?.length >= 3);
  const engineering = /\b(?:need|want|install|instead|use|require|wire\w*|power|fit|speaker\w*|mount\w*|tv|control\s?4|lighting|network|audio|video|door|lock|camera\w*|amp\w*)\b/i;
  // Keep timestamps stable even if another speaker's turn is filtered out.
  const snippets = turns.flatMap((t, index) => {
    const text = excerpt(t.text);
    if (!text || (!engineering.test(text) && !mentions.some(m => text.toLowerCase().includes(m)))) return [];
    return [{ ...source, id: source.id + ':' + index, speaker: excerpt(t.speaker) || undefined,
      timestamp: t.start || undefined, text: text.slice(0, 1200) }];
  });
  if (snippets.length > 40 || snippets.some(s => s.text.length === 1200)) {
    ctx.warnings.push('Showing selected conversation excerpts. Check the recording for additional constraints.');
  }
  ctx.sources.push(...snippets.slice(-40));
}

export async function addConversations(db: Db, ctx: EngineeringContext, parentId: string | null, transcriptId: string | null,
  customerId: string | null, crm: boolean) {
  // Duplicate and Revise preserve the parent quote but do not copy transcript IDs.
  // Only follow its own chain of earlier versions within this opportunity and tenant.
  const ids = [ctx.quoteId];
  if (parentId) {
    const ancestors = await db.execute<{ id: string; source_transcript_id: string | null }>(sql`
      with recursive lineage as (
        select id, parent_quote_id, version, source_transcript_id from proposals.quotes
        where tenant_id=${ctx.tenantId} and opportunity_id=${ctx.opportunityId} and id=${parentId} and version<${ctx.version}
        union all
        select p.id, p.parent_quote_id, p.version, p.source_transcript_id from proposals.quotes p
        join lineage l on p.id=l.parent_quote_id and p.version<l.version
        where p.tenant_id=${ctx.tenantId} and p.opportunity_id=${ctx.opportunityId}
      ) select id, source_transcript_id from lineage order by version desc`);
    for (const ancestor of ancestors.rows) {
      ids.push(ancestor.id);
      transcriptId ??= ancestor.source_transcript_id;
    }
  }
  if (transcriptId) {
    const { rows: [studio] } = await db.execute<{ title: string; segments: string; transcript: string; created_at: string }>(sql`
      select title, segments, transcript, created_at from proposals.transcripts
      where tenant_id=${ctx.tenantId} and opportunity_id=${ctx.opportunityId} and id=${transcriptId}`);
    if (studio && !/^\s*\[client\]/i.test(studio.title)) {
      conversation(ctx, { id: 'transcript:' + transcriptId, kind: 'transcript', title: 'Proposal transcript',
        url: '/proposals/studio/' + encodeURIComponent(transcriptId), date: studio.created_at },
      JSON.parse(studio.segments), studio.transcript);
    }
  }

  const linked = await db.select({ id: c.id, title: c.title, source: c.source, recorded: c.recordedAt,
    transcript: c.transcript, segments: c.segments, summary: c.summary }).from(c)
    .where(and(or(inArray(c.quoteId, ids), exists(db.select({ id: runs.id }).from(runs)
      .where(and(eq(runs.consultationId, c.id), inArray(runs.quoteId, ids))))),
    or(isNull(c.opportunityId), eq(c.opportunityId, ctx.opportunityId)),
    customerId ? or(isNull(c.customerId), eq(c.customerId, customerId)) : isNull(c.customerId)))
    .orderBy(asc(c.id));
  for (const row of linked) {
    if (!eligibleRecording(row) || /^\s*\[client\]/i.test(row.title)) continue;
    const source = { kind: 'consultation' as const, id: 'consultation:' + row.id, title: 'Sales consultation',
      url: '/proposals/consultations/' + row.id, date: row.recorded?.toISOString() };
    if (row.segments.length || row.transcript) {
      conversation(ctx, source, row.segments.map(s => ({ ...s, start: s.start == null ? '' :
        Math.floor(s.start / 60) + ':' + String(Math.floor(s.start % 60)).padStart(2, '0') })), row.transcript);
    } else if (excerpt(row.summary)) {
      ctx.sources.push({ ...source, leadOnly: true, text: excerpt(row.summary).slice(0, 1800) });
    }
  }
  if (!crm || !customerId) return;

  // The CRM timeline contains JustCall notes and summaries and Fireflies summaries
  // and action items. They are leads, never changes to the customer's commitments.
  const jobs = await db.select({ id: projects.id }).from(projects).where(eq(projects.customerId, customerId)).limit(2);
  const ambiguous = jobs.some(j => j.id !== ctx.jobId);
  const records = await db.select({ id: events.id, ref: events.sourceRef, origin: events.module,
    job: events.projectId, occurred: events.occurredAt, body: events.body }).from(events)
    .where(and(eq(events.customerId, customerId), inArray(events.module, ['import:justcall', 'import:fireflies']),
      or(isNull(events.projectId), ctx.jobId ? eq(events.projectId, ctx.jobId) : undefined)))
    .orderBy(desc(events.occurredAt), desc(events.id)).limit(20);
  if (ambiguous && records.some(e => !e.job)) {
    ctx.warnings.push('Some calls or meetings have no confirmed job. Check their project before adding any changes to this design.');
  }
  for (const event of records) {
    if (!event.job && ambiguous) continue;
    const text = excerpt(event.body?.replace(/^(?:From JustCall|From Fireflies|Agent:.*|Recording:.*|Attendees:.*|Transcript:.*)$/gim, ''));
    if (!text) continue;
    const kind = event.origin === 'import:justcall' ? 'call' : 'meeting';
    ctx.sources.push({ kind, id: kind + ':' + (event.ref ?? event.id), leadOnly: true, text: text.slice(0, 2200),
      title: kind === 'call' ? 'JustCall notes' : 'Fireflies meeting', date: event.occurred.toISOString(),
      url: '/customers/' + customerId });
  }
}

const technicalSections = new Set(['building', 'network', 'existing', 'permissions', 'equipment']);
const privateQuestions = new Set(['wifi_ssid', 'static_ip', 'security_system', 'vlan']);

export async function addJobSources(db: Db, ctx: EngineeringContext, jobId: string, customerId: string, view: (module: string) => boolean) {
  if (view('intake')) {
    const rows = await db.select({ id: intakes.id, updated: intakes.updatedAt, answers: intakes.answers })
      .from(intakes).where(and(eq(intakes.coreProjectId, jobId),
        eq(intakes.customerId, customerId),
        sql`exists (select 1 from intake.site_status s where s.id=${intakes.id} and s.state='current')`)).orderBy(desc(intakes.updatedAt), asc(intakes.id));
    for (const row of rows) {
      for (const [key, question] of QUESTIONS) {
        if (!technicalSections.has(question.sectionId) || SENSITIVE_IDS.has(key) || privateQuestions.has(key)) continue;
        const answer = (row.answers as Answers)[key];
        if (!answer) continue;
        const value = answerText(question, answer);
        const text = excerpt([value === '—' ? '' : value, answer.notes, answer.clientNotes].filter(Boolean).join('\n'));
        if (!text) continue;
        ctx.sources.push({ kind: 'intake', id: 'intake:' + row.id + ':' + key, title: 'Site intake',
          text: question.label + ': ' + text.slice(0, 1500), date: row.updated.toISOString(), url: '/intake?id=' + row.id });
      }
    }
  }
  if (view('layout')) {
    const rows = await db.select({ id: layoutPlans.id, doc: layoutPlans.doc, version: layoutPlans.version, updated: layoutPlans.updatedAt })
      .from(layoutPlans).where(and(eq(layoutPlans.coreProjectId, jobId), isNull(layoutPlans.deletedAt), eq(layoutPlans.status, 'current'))).orderBy(asc(layoutPlans.id));
    for (const { id, doc, version, updated } of rows) {
      const text = doc.floors.map(f => {
        const rooms = doc.rooms.filter(r => r.floorId === f.id).map(r => r.name);
        const devices = doc.devices.filter(d => d.floorId === f.id).map(d => d.label || d.type);
        const cables = doc.cables.filter(w => w.floorId === f.id).map(w => w.label).filter(Boolean);
        return [f.name, rooms.join(', '), devices.join(', '), cables.join(', ')].filter(Boolean).join(' · ');
      }).join('\n');
      ctx.sources.push({ kind: 'layout', id: 'layout:' + id, title: 'Floor plan v' + version, text: excerpt(text).slice(0, 3000),
        date: updated.toISOString(), url: '/layout/plans/' + id, leadOnly: doc.devices.some(d => d.flagged) });
    }
  }
  if (view('rackbuilder')) {
    const rows = await db.select({ id: projectRacks.id, doc: rackVersions.doc, version: rackVersions.version,
      approved: projectRacks.approvedVersion, updated: racks.updatedAt }).from(racks)
      .innerJoin(projectRacks, eq(projectRacks.projectId, racks.id))
      .innerJoin(rackVersions, and(eq(rackVersions.rackId, projectRacks.id), eq(rackVersions.version, projectRacks.currentVersion)))
      .where(and(eq(racks.coreProjectId, jobId), eq(racks.archived, false))).orderBy(asc(projectRacks.id));
    for (const r of rows) {
      const doc = r.doc as RackDoc;
      if (!doc?.rack || doc.isSample || !Array.isArray(doc.devices)) continue;
      const text = [doc.rack.name, doc.rack.location, doc.rack.heightU + 'U', ...doc.devices.map(d => d.name)].filter(Boolean).join(' · ');
      ctx.sources.push({ kind: 'rack', id: 'rack:' + r.id, title: 'Rack design v' + r.version, text: excerpt(text).slice(0, 3000),
        date: r.updated.toISOString(), url: '/rack-builder/jobs/' + jobId, leadOnly: r.version !== r.approved });
    }
  }
  if (view('service')) {
    const equipment = await db.select({ id: gear.id, name: gear.name, brand: gear.brand, model: gear.model, siteId: gear.siteId,
      location: gear.location, quantity: gear.quantity, updated: gear.updatedAt }).from(gear).innerJoin(sites, eq(gear.siteId, sites.id))
      .where(and(eq(gear.jobId, jobId), eq(sites.customerId, customerId), isNull(sites.archivedAt), isNull(gear.removedAt)))
      .orderBy(asc(gear.id));
    for (const item of equipment) {
      const text = [item.location, item.name, item.brand, item.model, 'Qty ' + item.quantity].filter(Boolean).join(' · ');
      ctx.sources.push({ kind: 'service', id: 'service:' + item.id, title: 'Existing equipment', text: excerpt(text),
        date: item.updated.toISOString(), url: '/service/sites/' + item.siteId });
    }
  }
}
