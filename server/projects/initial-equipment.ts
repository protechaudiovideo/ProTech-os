import { transferLabor } from "./transfer-labor";
import { createHash, randomUUID } from 'node:crypto';
import { eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { projects as jobs } from '@shared/schema/core';
import { items, projects, dtoolsDiffReports, projectLaborFields } from '@shared/schema/projects';
import { badRequest, conflict, notFound, HttpError } from '../lib/http';
import type { Db } from '../db';
import { summarize, type DiffLine } from './dtools-merge';

const short = z.string().trim().min(1).max(255);
const sourceLine = z.strictObject({
  sourceRow: z.number().int().positive().describe("Original equipment export row number including header."), dtoolsItemId: short.max(100).optional(),
  phase: short.optional(), model: short.optional(), laborHours: z.number().finite().nonnegative().optional(),
  itemName: short.max(2000), qtyRequired: z.number().int().positive().max(1_000_000),
  clientSupplied: z.boolean(), location: short.optional(), system: short.optional(), group: short.max(100).optional(),
  itemDescription: short.max(10000).optional(), modelPartSku: short.optional(), brand: short.optional(),
  category: short.optional(), vendor: short.optional(), comments: short.max(10000).optional(),
  installLocation: short.max(2000).optional(), costPerUnit: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
  ...projectLaborFields,
});
export const initialEquipment = z.strictObject({
  expectedProjectName: short,
  dtoolsProjectId: z.uuid().toLowerCase().optional().describe("Verified D-Tools project API UUID only. Omit when unavailable."), dtoolsProjectNumber: short.max(50).regex(/^[A-Za-z0-9_-]+$/).toUpperCase(),
  sourceVersion: short.describe('Accepted quote number, version and approved changes. No credentials or links.'),
  expectedRows: z.number().int().positive().max(500), expectedUnits: z.number().int().positive().max(500_000_000),
  lines: z.array(sourceLine).min(1).max(500),
});

export async function importInitialEquipment(db: Db, userId: string | undefined, projectId: string, body: z.infer<typeof initialEquipment>) {
  const { lines, expectedRows, expectedUnits, dtoolsProjectId, dtoolsProjectNumber, sourceVersion } = body;
  if (lines.length !== expectedRows || lines.reduce((sum, l) => sum + l.qtyRequired, 0) !== expectedUnits)
    throw badRequest('Check the equipment row count and total units separately.');
  const keys = new Set(lines.map(l => l.sourceRow));
  const sourceIds = lines.flatMap(l => l.dtoolsItemId ? [l.dtoolsItemId.toLowerCase()] : []);
  if (new Set(sourceIds).size !== sourceIds.length) throw badRequest('Duplicate D-Tools item ID.');
  if (keys.size !== lines.length || lines.some(l => l.itemName.startsWith('[Add ')))
    throw badRequest('Use unique source line IDs and real equipment names.');
  const rows = lines.map(({ clientSupplied, costPerUnit, sourceRow, phase, laborHours, model, ...line }) => {
    const unitCents = Math.round(Number(costPerUnit ?? '0') * 100);
    const total = unitCents * line.qtyRequired;
    if (total >= 1e12) throw badRequest('Extended equipment cost exceeds the supported range.');
    return {
      ...line, id: randomUUID(), projectId, itemType: 'Equipment', updatedByUserId: userId,
      costPerUnit: (unitCents / 100).toFixed(2), extendedCost: (total / 100).toFixed(2),
      whoSuppliesItem: clientSupplied ? 'Client' : null,
      lastUpdatedStatus1: clientSupplied ? 'Client Supplied' : 'Not Ordered',
      inBinReady: clientSupplied ? 'N/A' : 'No',
    };
  });
  const sourceHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const result = { projectId, sourceHash, rows: expectedRows, units: expectedUnits };
  return db.transaction(async tx => {
    // Serialize imports of this source, then exclude concurrent inserts through the project FK.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${dtoolsProjectNumber}, 0))`);
    const [target] = await tx.select().from(projects).where(eq(projects.id, projectId)).for('update');
    if (!target) throw notFound('Materials project not found.');
    if (target.name !== body.expectedProjectName || target.status !== 'Active')
      throw conflict('Recheck the target name and active status.');
    const [job] = dtoolsProjectId
      ? await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.dtoolsId, dtoolsProjectId))
      : [];
    if (target.coreProjectId && job?.id !== target.coreProjectId)
      throw conflict('The existing job link does not match this source.');
    const links = await tx.select({ id: projects.id }).from(projects).where(or(
      dtoolsProjectId ? eq(sql`lower(${projects.dtoolsProjectId})`, dtoolsProjectId) : undefined,
      eq(sql`upper(trim(${projects.dtoolsProjectNumber}))`, dtoolsProjectNumber), job && eq(projects.coreProjectId, job.id),
    ));
    if (links.some(l => l.id !== projectId)) throw conflict('Another materials list already references that source or job.');
    const [prior] = await tx.select().from(dtoolsDiffReports)
      .where(eq(dtoolsDiffReports.projectId, projectId)).orderBy(dtoolsDiffReports.createdAt).limit(1);
    const replay = prior?.trigger === 'initial-equipment' && prior.signature === sourceHash &&
      target.dtoolsProjectId === (dtoolsProjectId ?? null) && target.dtoolsProjectNumber === dtoolsProjectNumber;
    if (!replay) {
      if (prior || target.dtoolsProjectId || target.dtoolsProjectNumber ||
          (await tx.select({ id: items.id }).from(items).where(eq(items.projectId, projectId)).limit(1)).length)
        throw conflict('Initial imports require an empty, previously unimported materials list.');
      await tx.update(projects).set({ dtoolsProjectId, dtoolsProjectNumber, coreProjectId: job?.id, updatedAt: new Date() })
        .where(eq(projects.id, projectId));
      await tx.insert(items).values(rows);
    }
    const saved = await tx.select().from(items).where(eq(items.projectId, projectId)).for('update');
    const priorLines = replay ? prior.lines as DiffLine[] : undefined;
    const byId = new Map(saved.map(i => [i.id, i]));
    if (saved.length !== expectedRows) throw conflict('Saved row count has changed. Review the materials list.');
    const details: DiffLine[] = rows.map((row, index) => {
      const { sourceRow, phase, model, laborHours } = lines[index]!;
      const item = byId.get(priorLines?.[index]?.local.itemIds[0] ?? row.id);
      if (!item || Object.entries(row).some(([k, v]) => k !== 'updatedByUserId' && k !== 'id' && item[k as keyof typeof item] !== v))
        throw conflict('Saved line differs from the approved import. Review the materials list.');
      return { key: String(sourceRow), phase, model, laborHours, label: row.itemName, kind: 'same', action: 'none',
        dtools: { rows: 1, units: row.qtyRequired }, local: { rows: 1, units: row.qtyRequired, itemIds: [item.id] } };
    });
    if (!replay) {
      // A supplied batch is not an independent check against D-Tools. Never release purchasing.
      await tx.insert(dtoolsDiffReports).values({
        projectId, dtoolsProjectId, trigger: 'initial-equipment', createdById: userId,
        signature: sourceHash, lines: details, summary: { ...summarize(details), sourceVersion, needsReview: 1 },
        needsReview: 1, reconciledAt: null,
      });
    }
    const labor = !replay && dtoolsProjectId
      ? await transferLabor(tx, projectId, dtoolsProjectId, { mode: 'import', userId }) : undefined;
    return { ...result, alreadyImported: !!replay, labor };
  }).catch((error: unknown) => {
    if (error instanceof HttpError) throw error;
    // Database errors can contain the entire submitted list. Never return them to the caller.
    throw new HttpError(500, 'Could not verify the equipment import. Read the project before retrying.');
  });
}
