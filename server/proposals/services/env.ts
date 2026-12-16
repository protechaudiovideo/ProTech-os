import { canonicalJson } from '@shared/proposals/document';
import { LIMITS } from '@shared/proposals/constants';
import { todayIn } from '@shared/proposals/dates';
import type { AppContext, Principal } from '../context';
import { tx } from '../db';
import { conflict, revisionConflict } from '../http/errors';
import { sha256Hex } from '../ids';
import { getTenant } from './repo';

/**
 * A write "environment" for one atomic workspace mutation.
 *
 * Concurrency model: tenants.revision is a workspace-wide counter. Every
 * mutation increments it, and every aggregate row records the revision at
 * which it last changed (rev). A caller submits the workspace revision it
 * last read; a mutation that touches an aggregate whose rev is newer than
 * that revision is rejected with 409 revision_conflict. Unrelated changes
 * elsewhere in the workspace therefore do not block an edit, while a change
 * to the same quote/project/etc. by another tab or an agent always does.
 */
export interface WriteEnv {
  ctx: AppContext;
  principal: Principal;
  tenantId: string;
  /** Revision the caller last read (null for operations that do their own checks). */
  baseRevision: number | null;
  /** Revision the workspace had when this transaction began. */
  currentRevision: number;
  /** Revision this mutation will commit. */
  newRevision: number;
  now: string;
  today: string;
  /** Throws 409 when the aggregate changed after the caller's revision. */
  assertFresh(rowRev: number, label?: string): void;
  activity(kind: string, text: string, refType?: string, refId?: string): Promise<void>;
}

export interface MutationOutcome {
  selectedId: string | null;
  revision: number;
  replayed: boolean;
}

export function operationFingerprint(operation: string, args: unknown): string {
  return sha256Hex(canonicalJson({ operation, args }));
}

/**
 * Runs `fn` in a single IMMEDIATE transaction with revision bookkeeping and
 * optional durable idempotency (requestId). A replayed requestId with the
 * same logical operation returns the original selectedId and the current
 * revision without re-executing; a different operation under the same
 * requestId is a 409 conflict. The idempotency record commits atomically
 * with the mutation.
 */
export async function runMutation(
  ctx: AppContext,
  principal: Principal,
  opts: { revision: number | null; requestId?: string; operation: string; args: unknown },
  fn: (env: WriteEnv) => Promise<string | null> | string | null,
): Promise<MutationOutcome> {
  return tx(ctx.db, async () => {
    const tenant = await getTenant(ctx.db, principal.tenantId);
    const fingerprint = opts.requestId ? operationFingerprint(opts.operation, opts.args) : '';
    if (opts.requestId) {
      const prior = await ctx.db
        .prepare('SELECT operation, fingerprint, selected_id FROM idempotency WHERE tenant_id = ? AND request_id = ?')
        .get(principal.tenantId, opts.requestId) as { operation: string; fingerprint: string; selected_id: string | null } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw conflict(
            'This requestId was already used for a different operation. Use a new requestId for a new logical operation.',
            'idempotency_conflict',
            { currentRevision: tenant.revision },
          );
        }
        return { selectedId: prior.selected_id, revision: tenant.revision, replayed: true };
      }
    }
    if (opts.revision !== null && opts.revision > tenant.revision) {
      throw revisionConflict(tenant.revision, 'The workspace');
    }
    const now = ctx.clock.now();
    const env: WriteEnv = {
      ctx,
      principal,
      tenantId: principal.tenantId,
      baseRevision: opts.revision,
      currentRevision: tenant.revision,
      newRevision: tenant.revision + 1,
      now: now.toISOString(),
      today: todayIn(ctx.config.timeZone, now),
      assertFresh(rowRev, label) {
        if (opts.revision !== null && rowRev > opts.revision) throw revisionConflict(tenant.revision, label);
      },
      async activity(kind, text, refType = '', refId = '') {
        await ctx.db
          .prepare('INSERT INTO activity (tenant_id, at, kind, text, ref_type, ref_id) VALUES (?,?,?,?,?,?)')
          .run(principal.tenantId, now.toISOString(), kind, text.slice(0, 300), refType, refId);
        await ctx.db
          .prepare(
            'DELETE FROM activity WHERE tenant_id = ? AND id NOT IN (SELECT id FROM activity WHERE tenant_id = ? ORDER BY id DESC LIMIT ?)',
          )
          .run(principal.tenantId, principal.tenantId, LIMITS.activity);
      },
    };
    const selectedId = await fn(env);
    await ctx.db.prepare('UPDATE tenants SET revision = ?, updated_at = ? WHERE id = ?').run(env.newRevision, env.now, principal.tenantId);
    if (opts.requestId) {
      await ctx.db
        .prepare('INSERT INTO idempotency (tenant_id, request_id, operation, fingerprint, selected_id, created_at) VALUES (?,?,?,?,?,?)')
        .run(principal.tenantId, opts.requestId, opts.operation, fingerprint, selectedId, env.now);
    }
    return { selectedId, revision: env.newRevision, replayed: false };
  });
}
