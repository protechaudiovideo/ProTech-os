// The starter curriculum (server/onboarding/curriculum.ts): 43 content items, ProTech Academy links, the outside-tools
// catalog, 6 policies (placeholders until the owner supplies text), 5 paths and the team directory with Dale.
// Idempotent and safe to run any number of times: each row is inserted only when its key is new, so edits made in the
// app are never overwritten. Runs once per server process on the first Onboarding request (and from tests), under a
// transaction-level advisory lock so two cold starts cannot seed twice.
import { eq, sql } from 'drizzle-orm';
import {
  onbApps, onbContentItems, onbContentVersions, onbDocuments, onbDocumentVersions, onbQuestions, onbSettings, onbTeam,
  onbTemplateItems, onbTemplateVersions, onbTemplates, type OnbSettings,
} from '@shared/schema';
import type { Db } from '../db';
import { APPS, CONTENT, DIRECTORY, DOCUMENTS, GUIDE_MODULES, GUIDE_URL, TEMPLATES, guideModuleUrl, validateCurriculum } from './curriculum';

/** Bump when the curriculum gains new keys, so running servers add them on their next request. */
export const SEED_VERSION = 1;
const LOCK_KEY = 4_501_045; // any stable number; onboarding's seed lock

let done: Promise<void> | null = null;

export function ensureOnboardingSeed(db: Db): Promise<void> {
  if (!done) done = runSeed(db).catch((err) => { done = null; throw err; });
  return done;
}

/** Tests reset the database between files: forget that this process already seeded. */
export function resetSeedMemo() {
  done = null;
}

export const DEFAULT_SETTINGS: OnbSettings = {
  guide: {
    url: GUIDE_URL,
    title: 'ProTech Academy',
    version: '2026-11-19',
    chapters: GUIDE_MODULES.map((m) => ({ title: `${m.code} · ${m.title}`, url: guideModuleUrl(m.id) })),
  },
  firstDayInstructions: null,
  toolList: null,
  scheduleNote: {
    text: 'Draft operating pattern from internal notes: project installs are scheduled mainly Monday–Thursday as four ten-hour days; Friday is used for service availability. Your assigned calendar always controls.',
    asOf: '2026-11-18',
  },
};

async function runSeed(db: Db) {
  const [row] = await db.select({ v: onbSettings.seedVersion }).from(onbSettings).where(eq(onbSettings.key, 'default'));
  if (row && row.v >= SEED_VERSION) return;
  const problems = validateCurriculum();
  if (problems.length) throw new Error(`Onboarding curriculum invalid:\n${problems.join('\n')}`);

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_KEY})`);
    const [again] = await tx.select({ v: onbSettings.seedVersion }).from(onbSettings).where(eq(onbSettings.key, 'default'));
    if (again && again.v >= SEED_VERSION) return;

    await tx.insert(onbSettings).values({ key: 'default', data: DEFAULT_SETTINGS, seedVersion: 0 }).onConflictDoNothing();

    for (const d of DIRECTORY) {
      await tx.insert(onbTeam).values({ kind: d.kind, name: d.name, nickname: d.nickname ?? null, title: d.title, bio: d.bio, howToReach: d.howToReach, sortOrder: d.sortOrder }).onConflictDoNothing();
    }

    for (const [i, a] of APPS.entries()) {
      await tx.insert(onbApps).values({
        key: a.key, name: a.name, description: a.description, icon: a.icon, category: a.category, status: a.status ?? 'active',
        blocksFirstDay: a.blocksFirstDay, technicianVisible: a.defaultTechnicianVisible ?? true, webUrl: a.webUrl, iosUrl: a.iosUrl,
        androidUrl: a.androidUrl, adminSetupUrl: a.adminSetupUrl, trainingUrl: a.trainingUrl, permissionLevel: a.permissionLevel,
        setupInstructions: a.setupInstructions, troubleshooting: a.troubleshooting, mfaNotes: a.mfaNotes,
        verificationMethod: a.verificationMethod, adminNotes: a.adminNotes, sortOrder: i * 10,
      }).onConflictDoNothing();
    }

    for (const c of CONTENT) {
      const ins = await tx.insert(onbContentItems).values({ key: c.key, kind: c.kind, topic: c.topic, inLibrary: c.inLibrary ?? true }).onConflictDoNothing().returning();
      if (!ins.length) continue; // exists: leave edits alone
      const [v] = await tx.insert(onbContentVersions).values({
        contentItemId: ins[0]!.id, version: 1, status: 'published', title: c.title, summary: c.summary, whyItMatters: c.whyItMatters,
        estimatedMinutes: c.estimatedMinutes, passMark: c.passMark ?? 80, blocks: c.blocks, rubric: c.rubric ?? [], steps: c.steps ?? [],
        sources: c.sources ?? [], ownerApproved: false, changeNote: 'Initial proposed content (pending owner review)', publishedAt: new Date(),
        publishedByName: 'Launchpad starter curriculum',
      }).returning();
      if (c.questions?.length) {
        await tx.insert(onbQuestions).values(c.questions.map((q, i) => ({
          contentVersionId: v!.id, sortOrder: i, kind: q.kind, scenario: q.scenario ?? null, prompt: q.prompt, options: q.options,
          correctOptionIds: q.correct, explanation: q.explanation, critical: q.critical ?? false,
        })));
      }
    }

    for (const d of DOCUMENTS) {
      const ins = await tx.insert(onbDocuments).values({ key: d.key, title: d.title, appliesTo: d.appliesTo, requiresFormalSignature: d.requiresFormalSignature }).onConflictDoNothing().returning();
      if (!ins.length) continue;
      await tx.insert(onbDocumentVersions).values({
        documentId: ins[0]!.id, version: 1, status: 'published', placeholder: true, publishedAt: new Date(),
        body: `Owner content required.\n\nThe approved "${d.title}" has not been supplied yet. Until it is published here, this acknowledgment stays blocked and does not count as complete.`,
      });
    }

    for (const t of TEMPLATES) {
      const ins = await tx.insert(onbTemplates).values({ key: t.key, name: t.name, description: t.description, kind: t.kind }).onConflictDoNothing().returning();
      if (!ins.length) continue;
      const [v] = await tx.insert(onbTemplateVersions).values({ templateId: ins[0]!.id, version: 1, status: 'published', publishedAt: new Date(), changeNote: 'Proposed default path (pending owner review)' }).returning();
      await tx.insert(onbTemplateItems).values(t.items.map((it, i) => ({
        templateVersionId: v!.id, key: it.key, phase: it.phase, sortOrder: i * 10, kind: it.kind, title: it.title,
        description: it.description ?? null, required: it.required ?? true, contentKey: it.contentKey ?? null, appKey: it.appKey ?? null,
        documentKey: it.documentKey ?? null, dueOffsetDays: it.dueOffsetDays ?? null, estimatedMinutes: it.estimatedMinutes ?? null,
        prerequisiteKeys: it.prerequisiteKeys ?? [], actor: it.actor ?? 'trainee', helperLabel: it.helperLabel ?? null,
      })));
    }

    await tx.update(onbSettings).set({ seedVersion: SEED_VERSION, updatedAt: new Date() }).where(eq(onbSettings.key, 'default'));
  });
}
