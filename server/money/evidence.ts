// One record per job. The schedule and job status describe plans, never physical work.
// The field team supplies dated observations. Handover is written only by verified closeout.
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { jobBillingEvidence, projects, type CloseoutMark, type JobBillingEvidence } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { fieldProgress } from '../lifecycle/visits';
import { crewMember } from './handover-proof';
import { trackedInstallationConflict } from './installed';

// Work observations appear on a crew screen. Logins belong in the secure handoff.
export const operationalNote = z.string().trim().refine(value =>
  !/(?:[$£€]\s*\d|\b(?:password|passcode|pin code|keypad code|access code|bank account|routing number|card number|credit card|margin|markup|profit|pay rate|hourly rate)\b|\b(?:usd|dollars)\s*\d|\d\s*(?:usd|dollars)\b)/i.test(value),
  'Keep credentials and financial details out of work notes.');

export const installationEvent = z.object({
  event: z.enum(['prewire_return', 'prewire_complete', 'install_canceled', 'first_install_day']),
  occurredOn: z.iso.date(),
  note: operationalNote.min(3).max(500),
  revision: z.number().int().nonnegative(),
}).strict();

type By = { userId: string | null; name: string };
type FieldProgress = {
  prewirePlanned: boolean;
  prewireComplete: boolean;
  installationStarted: boolean;
  prewireBlockers: string[];
  installBlockers: string[];
  handoverBlockers?: string[];
};
let readProgress: (db: Db, jobId: string) => Promise<FieldProgress | null> = (db,id) => fieldProgress(db,id);
type Crew = (db: Db, jobId: string, userId: string, date: string) => Promise<boolean>;
type Tracked = (db: Db, jobId: string, allowMinor: boolean) => Promise<string | null>;
let onCrew: Crew = (...args) => crewMember(...args);
let trackedHold: Tracked = (...args) => trackedInstallationConflict(...args);
export function registerFieldProgress(fn: NonNullable<typeof readProgress>, crew: Crew, tracked: Tracked) {
  const previous = { readProgress, onCrew, trackedHold };
  readProgress = fn;
  onCrew = crew;
  trackedHold = tracked;
  return () => { ({ readProgress, onCrew, trackedHold } = previous); };
}

type Site = { customerId: string | null; propertyId: string | null };
const siteFields = { customerId: projects.customerId, propertyId: projects.propertyId };
export function changedSite(proof: CloseoutMark | null | undefined, site: Site) {
  const observed = (proof as (CloseoutMark & { site?: Site }) | null)?.site;
  return !!observed && (observed.customerId !== site.customerId || observed.propertyId !== site.propertyId);
}
const mark = (by: By, note: string, site: Site): CloseoutMark & { site: Site } => ({
  site,
  byId: by.userId, byName: by.name, at: new Date().toISOString(), note,
});

export async function billingEvidence(db: Db, jobId: string) {
  const [record] = await db.select().from(jobBillingEvidence).where(eq(jobBillingEvidence.jobId, jobId));
  return record ?? null;
}

/** Hold conflicting evidence for review. No room plan means the original dated observation suffices. */
export async function reviewEvidence(db: Db, jobId: string) {
  const row = await billingEvidence(db, jobId);
  const progress = (row?.prewireCompleteOn || row?.firstInstallOn) ? await readProgress(db, jobId) : null;
  const [site] = row ? await db.select(siteFields).from(projects).where(eq(projects.id, jobId)) : [];
  const moved = 'The customer or site changed. Review the field record for the current location.';
  const prewireConflict = site && changedSite(row?.prewireProof, site) ? moved : row?.prewireCompleteOn && progress?.prewirePlanned && !progress.prewireComplete
    ? 'Review the open prewire work in Readiness before confirming all wiring is finished.' : null;
  const installConflict = site && changedSite(row?.installProof, site) ? moved : row?.firstInstallOn && progress && !progress.installationStarted
    ? 'Confirm the equipment installation in Readiness or correct the first installation date.' : null;
  const handoverConflict = site && row?.handoverOn && changedSite(row.handoverProof, site) ? moved : row?.handoverOn && progress?.handoverBlockers?.length
    ? 'Review the new room blockers in Readiness before billing handover.'
    : row?.handoverOn ? await trackedHold(db, jobId, !row.punchCompleteOn) : null;
  return { row, prewireConflict, installConflict, handoverConflict };
}

export async function installationDate(db: Db, jobId: string): Promise<string | null> {
  const { row, installConflict } = await reviewEvidence(db, jobId);
  return installConflict ? null : row?.firstInstallOn ?? null;
}

/** Also used by issuance to serialize the initial observation and subsequent corrections. */
export async function lockBillingJob(db: Db, jobId: string) {
  const [job] = await db.select(siteFields).from(projects).where(eq(projects.id, jobId)).for('update');
  if (!job) throw notFound('No such job.');
  return job;
}

async function writeEvidence(db: Db, jobId: string, patch: Partial<JobBillingEvidence>) {
  const [row] = await db.insert(jobBillingEvidence).values({ ...patch, jobId }).onConflictDoUpdate({
    target: jobBillingEvidence.jobId,
    set: { ...patch, revision: sql`${jobBillingEvidence.revision} + 1`, updatedAt: new Date() },
  }).returning();
  return row!;
}

function actualDate(date: string) {
  if (!z.iso.date().safeParse(date).success || date > localDate()) {
    throw badRequest('Record the date the work happened. Future dates belong on the schedule.');
  }
}

/** Call from the same transaction as the audit entry. Never issue, send or collect from this action. */
export async function recordInstallationEvidence(db: Db, jobId: string, input: z.infer<typeof installationEvent>, by: By, checkCrew = false) {
  const { occurredOn, event, note, revision } = installationEvent.parse(input);
  actualDate(occurredOn);
  const site = await lockBillingJob(db, jobId);
  if (checkCrew && (!by.userId || !await onCrew(db, jobId, by.userId, occurredOn)))
    throw forbidden('Only the crew assigned on that date or a project manager can record this work.');
  const before = await billingEvidence(db, jobId);
  const field = {
    prewire_complete: 'prewireCompleteOn', prewire_return: 'prewireReturnOn',
    first_install_day: 'firstInstallOn', install_canceled: 'installCanceledOn',
  } as const;
  const proof = event.startsWith('prewire') ? before?.prewireProof : before?.installProof;
  if (before?.[field[event]] === occurredOn && proof?.note === note && proof.byId === by.userId && !changedSite(proof, site))
    return { before, after: before, replay: true };
  if ((before?.revision ?? 0) !== revision)
    throw conflict('Someone updated this job. Reload the observations and review the dates.', 'stale_evidence');
  if (event === 'prewire_complete' && before?.prewireReturnOn && occurredOn < before.prewireReturnOn)
    throw conflict('Finish the return work before recording all prewire complete.', 'prewire_return');
  const install = event === 'first_install_day';
  if (before?.handoverOn && (event === 'install_canceled' || (install && occurredOn > before.handoverOn)))
    throw conflict('Review the client handover before changing the installation record.', 'handover_conflict');
  if (event === 'install_canceled' && before?.firstInstallOn && occurredOn !== before.firstInstallOn)
    throw conflict('A later cancellation does not undo a completed installation. Check the date of the first installation.', 'install_conflict');

  const patch = event.startsWith('prewire')
    ? { prewireCompleteOn: event === 'prewire_complete' ? occurredOn : null,
        prewireReturnOn: event === 'prewire_return' ? occurredOn : null, prewireProof: mark(by, note, site) }
    : { firstInstallOn: install ? occurredOn : null,
        installCanceledOn: install ? null : occurredOn, installProof: mark(by, note, site) };
  return { before, after: await writeEvidence(db, jobId, patch), replay: false };
}

/** Called transactionally by closeout after training, programming, usable systems and punch ownership checks. */
export async function recordHandoverEvidence(db: Db, jobId: string, handoverOn: string | null, punchCompleteOn: string | null, by: By, note: string) {
  if (handoverOn) actualDate(handoverOn);
  if (punchCompleteOn) actualDate(punchCompleteOn);
  const site = await lockBillingJob(db, jobId);
  const current = await billingEvidence(db, jobId);
  if (handoverOn && (changedSite(current?.installProof, site) ||
    (current?.handoverOn && changedSite(current.handoverProof, site))))
    throw conflict('Reopen handover and confirm installation for the current customer and site.', 'site_changed');
  if ((current?.handoverOn ?? null) === handoverOn && (current?.punchCompleteOn ?? null) === punchCompleteOn) return current;
  if (handoverOn && (!current?.firstInstallOn || handoverOn < current.firstInstallOn))
    throw conflict('Confirm the first actual equipment installation on or before handover.', 'install_required');
  // PostgreSQL validates the proposed INSERT before evaluating the conflict branch.
  return writeEvidence(db, jobId, {
    firstInstallOn: current?.firstInstallOn ?? null, handoverOn, punchCompleteOn, handoverProof: mark(by, note, site),
  });
}
