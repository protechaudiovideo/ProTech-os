// Admin → Data move → Files (core Admin only, signed-in session): import codes per app (created, shown once,
// revoked), what each export reported, what arrived, and the checks: files received vs the export's list,
// and files the module's rows reference that never arrived.
import { Router } from 'express';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { datamoveFileCodes, datamoveFiles, users, type DatamoveFileCode } from '@shared/schema';
import type { Db } from '../../db';
import { notFound } from '../../lib/http';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { audit } from '../../core/audit';
import { getStorage, storageHas } from '../../platform/files';
import { datamoveBlocked, environmentName, runKind } from '../runner';
import { FILE_APPS, getFileApp, refusePath, type FileApp } from './apps';
import { CODE_TTL_MS, baseUrl, createImportCode, exportCommand } from './import';

type Status = 'pass' | 'warn' | 'fail';
export interface FileCheck {
  kind: 'export' | 'received' | 'summary' | 'references' | 'refused';
  status: Status;
  message: string;
  examples?: string[];
}

/** How many referenced-but-not-received keys are looked up in storage (files made in ProTech OS itself). */
const STORAGE_LOOKUPS = 25;

export function codeStatus(c: DatamoveFileCode, now = Date.now()): 'open' | 'finished' | 'revoked' | 'expired' {
  if (c.revokedAt) return 'revoked';
  if (c.finishedAt) return 'finished';
  if (c.expiresAt.getTime() <= now) return 'expired';
  return 'open';
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function received(db: Db, app: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int`, bytes: sql<string>`coalesce(sum(${datamoveFiles.size}), 0)::bigint` })
    .from(datamoveFiles)
    .where(eq(datamoveFiles.app, app));
  return { files: r!.n, bytes: Number(r!.bytes) };
}

/** The checks for one app. */
export async function fileChecks(db: Db, app: FileApp): Promise<FileCheck[]> {
  const checks: FileCheck[] = [];
  const codes = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.app, app.key)).orderBy(desc(datamoveFileCodes.id));
  const latest = codes.find((c) => c.startedAt && c.manifest);
  const rows = await db.select({ path: datamoveFiles.path, size: datamoveFiles.size, storageKey: datamoveFiles.storageKey }).from(datamoveFiles).where(eq(datamoveFiles.app, app.key));
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const total = { files: rows.length, bytes: rows.reduce((s, r) => s + r.size, 0) };

  if (!latest) {
    checks.push({ kind: 'export', status: 'warn', message: `No export has reported yet. ${total.files} files received (${mb(total.bytes)}).` });
  } else {
    const manifest = latest.manifest!;
    const accepted = manifest.filter((f) => !refusePath(app, f.path) && f.size <= app.maxBytes);
    const refused = manifest.length - accepted.length;
    const listedBytes = accepted.reduce((s, f) => s + f.size, 0);
    const missing = accepted.filter((f) => byPath.get(f.path)?.size !== f.size);
    const arrivedBytes = listedBytes - missing.reduce((s, f) => s + f.size, 0);
    const notMoved = Object.entries(latest.notMoved ?? {});
    checks.push({
      kind: 'received',
      status: missing.length ? 'fail' : 'pass',
      message: `The export (code …${latest.hint}) listed ${accepted.length} files (${mb(listedBytes)}); ${accepted.length - missing.length} of them arrived (${mb(arrivedBytes)})` +
        (missing.length ? `; ${missing.length} not yet.` : '.') + ` ${total.files} files received in total (${mb(total.bytes)}).`,
      examples: missing.slice(0, 20).map((f) => `${f.path} (${mb(f.size)})`),
    });
    if (refused || notMoved.length) {
      checks.push({
        kind: 'refused',
        status: refused ? 'fail' : 'warn',
        message: [
          refused ? `${refused} listed files are outside ${app.label}'s rules (path or size) and were not taken.` : '',
          notMoved.length ? `Outside the expected folders, not moved: ${notMoved.map(([k, n]) => `${k} (${n})`).join(', ')}.` : '',
        ].filter(Boolean).join(' '),
        examples: manifest.filter((f) => refusePath(app, f.path) || f.size > app.maxBytes).slice(0, 20).map((f) => `${f.path}: ${refusePath(app, f.path) ?? `${mb(f.size)} is over ${mb(app.maxBytes)}`}`),
      });
    }
    if (latest.result) {
      const r = latest.result;
      checks.push({
        kind: 'summary',
        status: r.failed ? 'fail' : 'pass',
        message: `The export finished: ${r.stored} sent, ${r.skipped} already here, ${r.failed} failed (${mb(r.bytes)} read).`,
        examples: r.failures.slice(0, 20).map((f) => `${f.path}: ${f.reason}`),
      });
    } else {
      checks.push({ kind: 'summary', status: 'warn', message: 'The export has not reported that it finished (still running, or it stopped part way: run the same command again).' });
    }
  }

  const refs = await app.references(db);
  const received = new Set(rows.map((r) => r.storageKey));
  const notReceived = [...refs.keys.entries()].filter(([key]) => !received.has(key));
  const lookups = notReceived.slice(0, STORAGE_LOOKUPS);
  const storage = getStorage();
  const inStorage = await Promise.all(lookups.map(([key]) => storageHas(storage, key).catch(() => false)));
  const missing = lookups.filter((_, i) => !inStorage[i]);
  const unchecked = notReceived.length - lookups.length;
  const madeHere = lookups.length - missing.length;
  checks.push({
    kind: 'references',
    status: missing.length || unchecked ? 'fail' : refs.elsewhere.length ? 'warn' : 'pass',
    message:
      `${refs.keys.size} files are referenced by ${app.label} rows; ${refs.keys.size - notReceived.length} arrived through the file move` +
      (madeHere ? `, ${madeHere} were made in ProTech OS` : '') +
      (missing.length ? `, ${missing.length} are missing` : '') +
      (unchecked ? `, and ${unchecked} more did not arrive (not looked up one by one)` : '') +
      '.' +
      (refs.elsewhere.length ? ` ${refs.elsewhere.length} references are not to file storage (e.g. ${refs.elsewhere.slice(0, 3).join('; ')}).` : ''),
    examples: [...missing.map(([key, what]) => `${what} → ${key}`), ...notReceived.slice(STORAGE_LOOKUPS, STORAGE_LOOKUPS + 20).map(([key, what]) => `${what} → ${key}`)].slice(0, 20),
  });
  return checks;
}

function publicCode(c: DatamoveFileCode & { createdBy?: string | null }) {
  return {
    id: c.id, hint: c.hint, status: codeStatus(c), createdBy: c.createdBy ?? null, createdAt: c.createdAt, expiresAt: c.expiresAt, revokedAt: c.revokedAt,
    scriptFetchedAt: c.scriptFetchedAt, startedAt: c.startedAt, finishedAt: c.finishedAt,
    listed: c.manifest ? { files: c.manifest.length, bytes: c.manifest.reduce((s, f) => s + f.size, 0) } : null,
    notMoved: c.notMoved, result: c.result, rejected: c.rejected, rejections: c.rejections.slice(-10).reverse(),
  };
}

const appParam = z.string().max(40);
const idParam = z.coerce.number().int().positive();

export function datamoveFileRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/', async (_req, res) => {
    const apps = await Promise.all(
      FILE_APPS.map(async (a) => {
        const codes = await db
          .select({ code: datamoveFileCodes, createdBy: users.name })
          .from(datamoveFileCodes)
          .leftJoin(users, eq(users.id, datamoveFileCodes.createdById))
          .where(eq(datamoveFileCodes.app, a.key))
          .orderBy(desc(datamoveFileCodes.id))
          .limit(10);
        return {
          key: a.key, label: a.label, where: a.where, maxBytes: a.maxBytes,
          received: await received(db, a.key),
          codes: codes.map((c) => publicCode({ ...c.code, createdBy: c.createdBy })),
        };
      }),
    );
    res.json({ environment: environmentName(), kind: runKind(), blocked: datamoveBlocked(), codeHours: CODE_TTL_MS / 3_600_000, apps });
  });

  r.get('/apps/:app/checks', async (req, res) => {
    const app = getFileApp(appParam.parse(req.params.app));
    if (!app) throw notFound();
    res.json({ checks: await fileChecks(db, app) });
  });

  r.post('/apps/:app/codes', async (req, res) => {
    const app = getFileApp(appParam.parse(req.params.app));
    if (!app) throw notFound();
    const p = currentPrincipal(req);
    const { code, row } = await createImportCode(db, app, p.userId);
    await audit(db, req, { module: 'core', action: 'datamove.files.code_created', entity: 'datamove_file_code', entityId: String(row.id), after: { app: app.key, hint: row.hint, expiresAt: row.expiresAt } });
    const scriptUrl = `${baseUrl(req)}/api/import-files/script/${code}`;
    // The code is in this answer only; the database keeps its SHA-256.
    res.status(201).json({ id: row.id, app: app.key, hint: row.hint, expiresAt: row.expiresAt, scriptUrl, command: exportCommand(scriptUrl) });
  });

  r.post('/codes/:id/revoke', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const p = currentPrincipal(req);
    const [row] = await db
      .update(datamoveFileCodes)
      .set({ revokedAt: new Date(), revokedById: p.userId })
      .where(and(eq(datamoveFileCodes.id, id), isNull(datamoveFileCodes.revokedAt)))
      .returning();
    if (!row) throw notFound();
    await audit(db, req, { module: 'core', action: 'datamove.files.code_revoked', entity: 'datamove_file_code', entityId: String(row.id), after: { app: row.app, hint: row.hint } });
    res.json(publicCode(row));
  });

  return r;
}
