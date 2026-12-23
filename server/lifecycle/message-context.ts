import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ClientComm } from '@shared/schema';
import { isManualDraft, unsafeJobMessage } from '@shared/job-messages';
import { COMM_KINDS, renderComm, type CommKind } from '@shared/lifecycle';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { notFound } from '../lib/http';
import { jobLines } from './readiness';
import { getCommSettings, prettyDate } from './store';
import { getSettings } from '../autosms/core';

type Row = Record<string, unknown>;
export const kindDef = (key: string) => COMM_KINDS.find(kind => kind.key === key);
export const digest = (data: unknown) => sha256(JSON.stringify(data));
export const safeEmail = (value: unknown) => {
  const mail = String(value ?? '').trim().toLowerCase();
  return z.email().safeParse(mail).success ? mail : null;
};

type Audience = { id: string | null; name: string; email: string; audience: 'client' | 'builder' };

export async function messageContext(db: Db, jobId: string) {
  const [job] = (await db.execute(sql`select p.name, p.customer_id, p.property_id, p.status, p.project_manager, p.completed_at,
      c.first_name, c.display_name, c.email, coalesce(c.mobile, c.phone) as phone, c.is_active, c.removed_at, c.merged_into_id,
      l.install_start, l.install_end, l.crew_user_ids, l.stage_confirmations,
      (select jsonb_agg(jsonb_build_array(b.id,b.starts_at,b.status,b.title) order by b.id) from core.calendar_bookings b
        where b.project_id=p.id and b.event_type='project') as bookings,
      (select jsonb_agg(jsonb_build_array(d.id,d.accepted_at,d.signed_at,d.declined_at) order by d.id)
        from core.client_documents d where d.job_id=p.id and d.accepted_at is not null) as signed_scope,
      (select jsonb_agg(jsonb_build_array(i.id,i.name,i.email,i.role) order by i.id) from core.contacts i
        where i.customer_id=p.customer_id and i.email is not null and lower(trim(i.role)) in ('gc','general contractor','builder','home builder')) as builders,
      (select jsonb_build_array(s.address1,s.address2,s.city,s.state,s.postal_code) from core.properties s
        where s.id=p.property_id and s.customer_id=p.customer_id) as address
    from core.projects p left join core.job_lifecycle l on l.job_id=p.id left join core.customers c on c.id=p.customer_id
    where p.id=${jobId}`)).rows as Row[];
  if (!job) throw notFound('No such job.');
  const { rows } = await jobLines(db, jobId);
  const [settings, sms] = await Promise.all([getCommSettings(db), getSettings(db)]);
  const names = { senderName: sms?.senderName ?? 'Ben', companyName: sms?.companyName ?? 'ProTech Audio & Video' };
  const active = !!job.customer_id && job.is_active && !job.removed_at && !job.merged_into_id && (!job.property_id || !!job.address)
    && !['cancelled', 'canceled', 'deleted', 'archived', 'lost'].includes(String(job.status).toLowerCase());
  const client = safeEmail(job.email);
  const audiences: Audience[] = [];
  if (active && client) audiences.push({ id: null, name: String(job.display_name ?? 'Client'), email: client, audience: 'client' });
  if (active) for (const [id, name, raw] of (job.builders ?? []) as Array<[string, string, string]>) {
    const email = safeEmail(raw);
    if (email && email !== client) audiences.push({ id, name, email, audience: 'builder' });
  }
  const conf = (job.stage_confirmations ?? {}) as Record<string, { at: string }>;
  const installStart = job.install_start ? String(job.install_start) : null;
  const facts = {
    jobId, jobName: String(job.name), firstName: String(job.first_name ?? '') || String(job.display_name ?? '').split(/\s+/)[0] || null,
    email: active ? client : null, phone: active && job.phone ? String(job.phone) : null,
    customerId: active ? String(job.customer_id) : null, installStart,
    finalInvoiceAt: conf.final_invoice?.at ?? null,
    completeAt: conf.complete?.at ?? (job.completed_at ? new Date(String(job.completed_at)).toISOString() : null),
  };
  // A visit can move independently of the broad install window. Include only
  // scheduling and scope revisions, not the results of field checks.
  const hasVisits = (await db.execute(sql`select to_regclass('core.field_visits') as table_name`)).rows[0]?.table_name;
  const visits = hasVisits ? (await db.execute(sql`select id,visit_date,crew_user_ids,room,phase,revision,schedule_revision,
    plan->'materials' as materials,cancelled_at from core.field_visits where job_id=${jobId} order by id`)).rows : [];
  // Include material identity, quantities and readiness. Ignore changes like a checklist tick.
  const scope = digest([jobId, facts.customerId, job.property_id, job.address, job.name, job.status, job.project_manager,
    job.display_name, job.first_name, job.install_start, job.install_end, job.crew_user_ids, job.bookings, visits, job.signed_scope,
    rows.sort((a,b) => String(a.id).localeCompare(String(b.id)))]);
  const versionFor = (kind: CommKind, person?: Audience) => {
    const def = kindDef(kind);
    const template = settings.kinds[kind];
    return digest([scope, kind, person, def?.channel === 'email' ? settings.fromEmail : names, template.subject, template.body]);
  };
  const templates = audiences.flatMap(person => COMM_KINDS.filter(k => isManualDraft(k.key)).map(({ key, label }) => {
    const vars = { firstName: person.name.split(/\s+/)[0], jobName: facts.jobName, installDate: prettyDate(installStart), ...names };
    const template = settings.kinds[key];
    return { kind: key, label, contactId: person.id, contextVersion: versionFor(key, person),
      subject: renderComm(template.subject || label, vars), body: renderComm(template.body, vars) };
  }));
  return { facts, settings, audiences, templates, versionFor, materialCount: rows.length };
}

export type MessageContext = Awaited<ReturnType<typeof messageContext>>;
export const messageVersion = (row: ClientComm) => digest([row.id, row.jobId, row.kind, row.channel, row.audience, row.contactId,
  row.contextVersion, row.dueAt.toISOString(), row.recipient, row.subject, row.body]);

export function contentBlock(subject: string | null, body: string) {
  if (unsafeJobMessage((subject ?? '') + ' ' + body)) return 'Use the secure form for temporary access. Remove sensitive information.';
  if (!body.trim() || /[\r\n]/.test(subject ?? '') || /\[add [^\]]+\]|\{[a-z_]+\}/i.test((subject ?? '') + ' ' + body)) return 'Complete all the message details before review.';
  return null;
}

export async function outreachBlock(db: Db, row: ClientComm, now: Date) {
  if (!['checkin_2mo', 'review_request'].includes(row.kind)) return null;
  const [state] = (await db.execute(sql`select
    (exists(select 1 from core.service_tickets t where (t.customer_id=p.customer_id or t.job_id=p.id) and t.status not in ('closed','resolved'))
      or exists(select 1 from core.payments m where m.customer_id=p.customer_id and m.status='disputed')) as issue,
    exists(select 1 from core.timeline_events e where e.customer_id=p.customer_id and e.kind in ('text','email','call')
      and e.occurred_at > ${row.kind === 'checkin_2mo' ? new Date(now.getTime()-60*86400_000) : row.reviewedAt ?? now}) as contacted
    from core.projects p where p.id=${row.jobId}`)).rows as Row[];
  if (!state || state.issue) return 'Review the open client issue and arrange follow-up before requesting feedback.';
  if (state.contacted) return 'Check recent contact with the client before following up.';
  return null;
}
