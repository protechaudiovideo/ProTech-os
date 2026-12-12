// The D-Tools cut over (D-43, DTM-030..033): once everything useful is in ProTech OS, Ben switches D-Tools off.
// Cutting over turns off the CRM's hourly D-Tools sync and the Projects auto-import (their existing settings), and
// stops the move-out from running; who and when is recorded. Undo turns them back to what they were before.
// Nothing is deleted, in D-Tools or here.
import { eq } from 'drizzle-orm';
import { dtoolsCutover, type DToolsCutover } from '@shared/schema';
import { dtoolsImportSettings } from '@shared/schema/projects';
import type { Db } from '../../db';
import { conflict } from '../../lib/http';

const ID = 'dtools';
const PROJECTS_AUTO_IMPORT_ID = 'dtools-auto-import';

export async function getCutover(db: Db): Promise<DToolsCutover | null> {
  const [row] = await db.select().from(dtoolsCutover).where(eq(dtoolsCutover.id, ID));
  return row ?? null;
}

/** True once Ben cut over: the hourly D-Tools sync, the Projects auto-import and the move-out stay off. */
export async function isDToolsCutOver(db: Db): Promise<boolean> {
  return !!(await getCutover(db))?.active;
}

export const CUT_OVER_MESSAGE = 'D-Tools was cut over: ProTech OS is the master now. Undo the cut over (Admin → Data move → D-Tools move-out) to read from D-Tools again.';

async function projectsAutoImportEnabled(db: Db): Promise<boolean> {
  const [row] = await db.select({ enabled: dtoolsImportSettings.enabled }).from(dtoolsImportSettings).where(eq(dtoolsImportSettings.id, PROJECTS_AUTO_IMPORT_ID));
  return row?.enabled ?? true;
}

/** The Projects module's own switch for its automatic D-Tools import (the same row its settings page changes). */
async function setProjectsAutoImport(db: Db, enabled: boolean) {
  const now = new Date();
  await db.insert(dtoolsImportSettings).values({ id: PROJECTS_AUTO_IMPORT_ID, enabled, updatedAt: now, nextCheckAt: enabled ? now : null })
    .onConflictDoUpdate({ target: dtoolsImportSettings.id, set: { enabled, updatedAt: now, ...(enabled ? { nextCheckAt: now } : {}) } });
}

export async function cutOver(db: Db, by: { id: string | null; name: string }) {
  const current = await getCutover(db);
  if (current?.active) throw conflict('D-Tools is already cut over.', 'already_cut_over');
  const previous = { projectsAutoImport: await projectsAutoImportEnabled(db) };
  await setProjectsAutoImport(db, false);
  const values = { active: true, cutAt: new Date(), cutById: by.id, cutByName: by.name, previous, updatedAt: new Date() };
  const [row] = await db.insert(dtoolsCutover).values({ id: ID, ...values }).onConflictDoUpdate({ target: dtoolsCutover.id, set: values }).returning();
  return row!;
}

export async function undoCutOver(db: Db, by: { id: string | null; name: string }) {
  const current = await getCutover(db);
  if (!current?.active) throw conflict('D-Tools is not cut over.', 'not_cut_over');
  await setProjectsAutoImport(db, current.previous?.projectsAutoImport ?? true);
  const [row] = await db.update(dtoolsCutover).set({ active: false, undoneAt: new Date(), undoneById: by.id, undoneByName: by.name, updatedAt: new Date() })
    .where(eq(dtoolsCutover.id, ID)).returning();
  return row!;
}
