import { and, desc, eq, ilike, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { intakeLinks, intakes } from '@shared/schema';
import { QUESTIONS, SECTIONS, SENSITIVE_IDS, type Answer, type Answers } from '@shared/intake/logic';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { forbidden } from '../lib/http';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import './today';
import { canConfirmSite, confirmation, confirmIntakeSite, intakeSite, siteState } from './sites';
import { answersPatch, createIntake, merge, staffAnswer, summary } from './staff';

const id = z.string().uuid();
const name = z.string().trim().min(1).max(200)
  .refine(s => !/https?:\/\/|\b(?:password|passcode|passphrase|token|pin|(?:entry|gate|alarm) code)\b/i.test(s), 'Use a site name without links or credentials.');
function safeSummary<T extends { name: string }>(row: T) {
  return { ...row, name: name.safeParse(row.name).success ? row.name : '[name withheld]' };
}

// Only enumerated answers from these sections may be exchanged. Never echo stored
// free text, notes, "Other" text, or data from an unknown/retired question.
const section = z.enum(['setup', 'schedule', 'parking', 'building', 'network', 'existing', 'permissions', 'logistics', 'equipment', 'comms', 'docs', 'risk']);
const questions = new Map([...QUESTIONS].filter(([key, q]) => section.safeParse(q.sectionId).success
  && !SENSITIVE_IDS.has(key) && key !== 'budget_range' && (q.type === 'multi' || q.type === 'select') && q.options?.length));
const custom = (answer?: Answer) => !!answer?.other?.trim() || answer?.value === 'Other';

async function shared(db: Db, intakeId: string) {
  const [active] = await db.select({ id: intakeLinks.id }).from(intakeLinks)
    .where(and(eq(intakeLinks.intakeId, intakeId), isNull(intakeLinks.revokedAt))).limit(1);
  return !!active;
}

registerTool({
  name: 'intake_list', module: 'intake', access: 'read', strictInput: true,
  description: 'Find site intakes by name, customer ID or CRM job ID (requires CRM read), newest update first. Only current siteState forms count for the job. Unresolved or review forms need matching. Previous forms remain in history. No answers or links. Use intake_get to inspect one.',
  input: { query: name.optional(), jobId: id.optional(), customerId: id.optional(), offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(50).default(20) },
  async handler({ query, customerId, jobId, offset, limit }, { db, principal }) {
    if (jobId && (!atLeast(principal.access.crm ?? 'none', 'view') || !hasScope(principal, 'crm', 'view'))) throw forbidden('CRM access required.');
    const rows = await db.select({ ...summary, siteState }).from(intakes).where(and(
      query ? ilike(intakes.name, '%' + query.replace(/[%_\\]/g, c => '\\' + c) + '%') : undefined,
      jobId ? eq(intakes.coreProjectId, jobId) : undefined,
      customerId ? eq(intakes.customerId, customerId) : undefined,
    )).orderBy(desc(intakes.updatedAt), desc(intakes.id)).limit(limit + 1).offset(offset);
    return { items: rows.slice(0, limit).map(safeSummary), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'intake_get', module: 'intake', access: 'read', strictInput: true,
  description: 'Read a site intake version, available sections and structured choices for one section. Excludes free text, notes, credentials, access details and budget. CRM readers see site status and job and property IDs. Shared and previous forms are read-only here. A held link is inactive. Use intake_confirm_site only when site.canConfirm is true and a person confirms the match.',
  input: { id, section: section.default('setup') },
  async handler({ id, section: selected }, { db, principal }) {
    const [row] = await db.select({ ...summary, answers: intakes.answers }).from(intakes).where(eq(intakes.id, id));
    if (!row) throw notFound();
    const { answers, ...header } = row;
    const items = [...questions.values()].filter(q => q.sectionId === selected).map(q => {
      const answer = (answers as Answers)[q.id];
      const choices = q.options!.filter(option => q.type === 'select' ? answer?.value === option : Array.isArray(answer?.values) && answer.values.includes(option));
      return { questionId: q.id, label: q.label, type: q.type, options: q.options, choices, customAnswer: custom(answer) };
    });
    const site = await intakeSite(db, principal, id);
    return { ...safeSummary(header), site, shared: !site?.linkHeld && await shared(db, id), section: selected, items,
      sections: SECTIONS.filter(s => section.safeParse(s.id).success).map(({ id, title }) => ({ id, title })) };
  },
});

registerTool({
  name: 'intake_create', module: 'intake', access: 'write', strictInput: true,
  description: 'Start a private site intake, optionally for a customer or CRM job. A jobId requires CRM read and supplies the matching customer and confirmed property. If unclear the intake stays private and pending. Check intake_get. A linked customer gets a CRM timeline entry. No client link or notification. Reuse the same requestId and inputs on retry.',
  input: { requestId: id.describe('Fresh UUID for this intake'), name, jobId: id.optional(), customerId: id.optional() },
  async handler({ requestId, ...body }, { db, req }) {
    return createIntake(db, req, body, requestId);
  },
});

const edits = z.array(z.strictObject({
  questionId: z.string().min(1).max(100),
  choices: z.array(z.string().min(1).max(200)).min(1).max(40),
})).min(1).max(25).optional();

registerTool({
  name: 'intake_update', module: 'intake', access: 'write', strictInput: true,
  description: 'Rename a private intake or replace specified choice selections. Use the current intake_get version and exact listed options. Submit one choice for select, all desired choices for multi. Cannot clear answers, replace custom text or change a shared or earlier-site form. Read back before retrying.',
  input: { id, expectedVersion: z.number().int().positive(), name: name.optional(), edits },
  async handler({ id, expectedVersion, name, edits }, { db, principal, req }) {
    if (!name && !edits) throw badRequest('Provide a name or choices.');
    const patch: Answers = {};
    for (const { questionId, choices } of edits ?? []) {
      const q = questions.get(questionId);
      if (!q || Object.hasOwn(patch, questionId) || new Set(choices).size !== choices.length
        || (q.type === 'select' && choices.length !== 1) || !choices.every(c => q.options!.includes(c))) {
        throw badRequest('Choose a supported question once and use its listed options.');
      }
      patch[questionId] = q.type === 'multi' ? { values: choices } : { value: choices[0] };
    }
    const validated = answersPatch(staffAnswer).parse(patch);
    return db.transaction(async tx => {
      const [row] = await tx.select({ answers: intakes.answers, version: intakes.version }).from(intakes).where(eq(intakes.id, id)).for('update');
      if (!row) throw notFound();
      if (row.version !== expectedVersion) throw conflict('Version changed. Read intake_get before retrying.');
      if ((await intakeSite(tx, principal, id))?.readOnly) throw conflict('This intake is retained as site history.');
      if (await shared(tx, id)) throw conflict('Shared intakes are read-only here.');
      if (Object.keys(patch).some(k => custom((row.answers as Answers)[k]))) throw conflict('An answer contains custom text. Review it in Intake.');
      const [after] = await tx.update(intakes).set({
        ...(name ? { name } : {}),
        ...(edits ? { answers: merge({ answers: row.answers, sealed: null }, validated).answers } : {}),
        version: row.version + 1, updatedById: principal.userId, updatedAt: new Date(),
      }).where(eq(intakes.id, id)).returning(summary);
      await audit(tx, req, { module: 'intake', action: 'intake.updated', entity: 'intake', entityId: id,
        before: { version: row.version }, after: { version: after.version, renamed: !!name, questions: Object.keys(patch) } });
      return safeSummary(after);
    });
  },
});

registerTool({
  name: 'intake_confirm_site', module: 'intake', access: 'write', strictInput: true, permitted: canConfirmSite,
  description: 'Confirm an unbound private intake for an already matched job site after explicit staff confirmation. Requires project manager with Projects, CRM and Intake write. Use intake_get version, site.currentId and site.version. Never moves a previous intake or changes the job. For shared forms, credentials and ambiguous sites, a manager must review in Intake. No client link or notification.',
  input: { id, ...confirmation.shape },
  async handler({ id, ...input }, { db, req }) {
    return confirmIntakeSite(db, req, id, input);
  },
});
