import { randomUUID } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { ProjectAccount } from '@shared/projects/project-accounts';
import { projectAccounts as accounts, projects } from '@shared/schema/projects';
import { requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, HttpError, notFound } from '../lib/http';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { FIELD_HISTORY, isFieldHistory } from './field-history';

const projectId = z.string().min(1).max(255).refine(v => !v.includes('\0'));
const version = z.number().int().positive();
const fields = z.strictObject({
  service: z.string().trim().min(1).max(120),
  username: z.string().trim().max(320),
  signInNote: z.string().trim().max(500),
  password: z.string().max(1024).optional(), // preserve whitespace and punctuation exactly
});
const create = fields.extend({ username: fields.shape.username.default(''), signInNote: fields.shape.signInNote.default('') });
const edit = fields.extend({ version });
type Stored = typeof accounts.$inferSelect;
type Details = Pick<ProjectAccount, 'service' | 'username' | 'signInNote'>;

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw badRequest('Check the account fields and try again.');
  return result.data;
}

// Both envelopes carry their intended row and project. Listing does not open the password.
function open<T>(row: Stored, field: 'sealedDetails' | 'sealedPassword'): T {
  const data = unseal<{ id: string; projectId: string; field: string; value: T } | null>(row[field], null);
  if (!data || data.id !== row.id || data.projectId !== row.projectId || data.field !== field) {
    throw new HttpError(503, 'Unable to open this project account.');
  }
  return data.value;
}

function enabled() {
  if (!sealingConfigured()) throw new HttpError(503, 'Project account encryption is not configured.');
}

function describe(row: Stored): ProjectAccount {
  return { ...open<Details>(row, 'sealedDetails'), id: row.id, version: row.version, hasPassword: !!row.sealedPassword };
}

function log(db: Db, req: Request, row: Stored, action: string) {
  return audit(db, req, {
    module: 'projects', action: 'project_account.' + action, entity: 'project_account', entityId: row.id,
    after: { projectId: row.projectId, version: row.version },
  });
}

async function save(db: Db, req: Request, pid: string, accountId?: string) {
  enabled();
  const data = accountId ? check(edit, req.body) : { ...check(create, req.body), version: undefined };
  const { service, username, signInNote, password } = data;
  return db.transaction(async tx => {
    // Serialize creates and renames by project without storing a searchable login fingerprint.
    const [project] = await tx.select({ id: projects.id, historyOfId: projects.historyOfId }).from(projects).where(eq(projects.id, pid)).for('update');
    if (!project) throw notFound();
    if (project.historyOfId) throw conflict(FIELD_HISTORY);
    const rows = await tx.select().from(accounts).where(eq(accounts.projectId, pid));
    const old = rows.find(row => row.id === accountId);
    if (accountId && !old) throw notFound();
    if (old && old.version !== data.version) throw stale();
    const duplicate = rows.some(row => {
      const entry = describe(row);
      return row.id !== accountId && entry.service.toLowerCase() === service.toLowerCase()
        && entry.username.toLowerCase() === username.toLowerCase();
    });
    if (duplicate) throw conflict('This account is already saved. Edit the existing account instead.');
    const id = old?.id ?? randomUUID();
    const sealedDetails = seal({ projectId: pid, id, field: 'sealedDetails', value: { service, username, signInNote } });
    const sealedPassword = password === undefined ? old?.sealedPassword ?? null :
      password ? seal({ projectId: pid, id, field: 'sealedPassword', value: password }) : null;
    if (!username && !signInNote && !sealedPassword) throw badRequest('Add a username, password or sign-in note.');
    const [row] = old
      ? await tx.update(accounts).set({ sealedDetails, sealedPassword, version: old.version + 1 })
        .where(and(eq(accounts.id, old.id), eq(accounts.projectId, pid), eq(accounts.version, old.version))).returning()
      : await tx.insert(accounts).values({ id, projectId: pid, sealedDetails, sealedPassword }).returning();
    if (!row) throw stale();
    await log(tx, req, row, old ? 'updated' : 'created');
    return describe(row);
  });
}

const stale = () => conflict('This account changed. Reload the project and try again.');
const match = (pid: string, id: string) => and(eq(accounts.projectId, pid), eq(accounts.id, id));

registerTool({
  name: 'projects_account_status', module: 'projects', access: 'read', strictInput: true,
  permitted: p => p.isAdmin && p.via !== 'device',
  description: 'Administrators only. Check account encryption availability and saved account and password counts for one materials project. Excludes Wi-Fi. View and manage logins only in the signed-in project Passwords panel. Never pass credentials here.',
  input: { projectId },
  async handler({ projectId: pid }, { db }) {
    const [row] = await db.select({ total: count(accounts.id), withPassword: count(accounts.sealedPassword) })
      .from(projects).leftJoin(accounts, eq(accounts.projectId, projects.id))
      .where(eq(projects.id, pid)).groupBy(projects.id);
    if (!row) throw notFound();
    return { enabled: sealingConfigured(), ...row };
  },
});

export function projectAccountRoutes(db: Db) {
  const r = Router({ mergeParams: true });
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, requireAdmin, requireModule('projects'));
  const pid = (req: Request) => check(projectId, req.params.projectId);
  const aid = (req: Request) => check(z.string().uuid(), req.params.accountId);
  const write = requireModule('projects', 'edit');

  // @mcp projects_account_status
  r.get('/', async (req, res) => {
    const id = pid(req);
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!project) throw notFound();
    if (!sealingConfigured()) {
      res.json({ accounts: [], enabled: false });
      return;
    }
    const rows = await db.select().from(accounts).where(eq(accounts.projectId, id));
    res.json({ accounts: rows.map(describe).sort((a, b) => a.service.localeCompare(b.service) || a.username.localeCompare(b.username)), enabled: true });
  });

  // @mcp skip Passwords may only be revealed by an explicit signed-in administrator action.
  r.get('/:accountId/reveal', async (req, res) => {
    enabled();
    const [row] = await db.select().from(accounts).where(match(pid(req), aid(req)));
    if (!row) throw notFound();
    const password = row.sealedPassword ? open<string>(row, 'sealedPassword') : '';
    await log(db, req, row, 'revealed');
    res.json({ password, version: row.version });
  });

  // @mcp skip Credentials must never pass through tool inputs.
  r.post('/', write, async (req, res) => {
    res.status(201).json(await save(db, req, pid(req)));
  });

  // @mcp skip Credentials must never pass through tool inputs.
  r.patch('/:accountId', write, async (req, res) => {
    res.json(await save(db, req, pid(req), aid(req)));
  });

  // @mcp skip Destructive credential management requires the signed-in admin.
  r.delete('/:accountId', write, async (req, res) => {
    enabled();
    const input = check(z.strictObject({ version }), req.body);
    await db.transaction(async tx => {
      if (await isFieldHistory(tx, { projectId: pid(req) }, true)) throw conflict(FIELD_HISTORY);
      const [row] = await tx.delete(accounts).where(and(match(pid(req), aid(req)), eq(accounts.version, input.version))).returning();
      if (!row) throw stale();
      await log(tx, req, row, 'deleted');
    });
    res.json({ deleted: true });
  });
  return r;
}
