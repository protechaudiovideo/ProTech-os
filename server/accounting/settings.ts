// Accounting settings and status (ACC-001..ACC-005): the "Send to QuickBooks" switch (default off), the mapping
// and whether anything can be written right now. Writing needs all three: QuickBooks connected, the switch on and
// OUTBOUND_ENABLED=true. Until then every record waits in the queue as "Waiting to send".
import { eq, sql } from 'drizzle-orm';
import { accountingSettings } from '@shared/schema';
import { accountingConfigSchema, type AccountingConfig } from '@shared/accounting';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { qboStatus } from '../money/qbo';

const ID = 'default';

export async function getAccountingSettings(db: Db) {
  const [row] = await db.select().from(accountingSettings).where(eq(accountingSettings.id, ID));
  const config: AccountingConfig = accountingConfigSchema.parse(row?.config ?? {});
  return {
    sendEnabled: row?.sendEnabled ?? false, config, tokenAlertAt: row?.tokenAlertAt ?? null, tokenAlertDetail: row?.tokenAlertDetail ?? null,
    inboundCursor: row?.inboundCursor ?? null, lastRunAt: row?.lastRunAt ?? null, lastRunDetail: row?.lastRunDetail ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}
export type AccountingSettings = Awaited<ReturnType<typeof getAccountingSettings>>;

export async function saveAccountingSettings(
  db: Db,
  patch: { sendEnabled?: boolean; config?: Partial<AccountingConfig>; tokenAlertAt?: Date | null; tokenAlertDetail?: string | null; inboundCursor?: Date | null; lastRunAt?: Date; lastRunDetail?: string },
  userId: string | null = null,
) {
  const cur = await getAccountingSettings(db);
  const config = patch.config ? accountingConfigSchema.parse({ ...cur.config, ...patch.config, items: { ...cur.config.items, ...(patch.config.items ?? {}) } }) : cur.config;
  const values = {
    sendEnabled: patch.sendEnabled ?? cur.sendEnabled, config,
    tokenAlertAt: patch.tokenAlertAt !== undefined ? patch.tokenAlertAt : cur.tokenAlertAt,
    tokenAlertDetail: patch.tokenAlertDetail !== undefined ? patch.tokenAlertDetail : cur.tokenAlertDetail,
    inboundCursor: patch.inboundCursor !== undefined ? patch.inboundCursor : cur.inboundCursor,
    lastRunAt: patch.lastRunAt ?? cur.lastRunAt, lastRunDetail: patch.lastRunDetail ?? cur.lastRunDetail,
    updatedById: patch.sendEnabled !== undefined || patch.config ? userId : undefined, updatedAt: new Date(),
  };
  await db.insert(accountingSettings).values({ id: ID, ...values }).onConflictDoUpdate({ target: accountingSettings.id, set: values });
  return getAccountingSettings(db);
}

/** Why nothing is being written, in plain words; null when writing is allowed. */
export function sendBlocker(s: { sendEnabled: boolean }, connected: boolean): string | null {
  if (!connected) return 'QuickBooks is not connected.';
  if (!s.sendEnabled) return '“Send to QuickBooks” is off.';
  if (!outboundEnabled()) return 'Sending is switched off for ProTech OS (OUTBOUND_ENABLED).';
  return null;
}

export async function accountingStatus(db: Db) {
  const s = await getAccountingSettings(db);
  const qbo = await qboStatus(db);
  const connected = qbo.state === 'connected';
  // A token problem is over once an admin connects again.
  const tokenProblem = s.tokenAlertAt && !(qbo.connectedAt && qbo.connectedAt > s.tokenAlertAt) ? s.tokenAlertDetail ?? 'QuickBooks needs to be connected again.' : null;
  const blocker = tokenProblem ? `QuickBooks needs to be connected again: ${tokenProblem}` : sendBlocker(s, connected);
  const counts = (await db.execute(sql`select status, count(*)::int as n from core.accounting_records group by status`)).rows as Array<{ status: string; n: number }>;
  const n = (st: string[]) => counts.filter((c) => st.includes(c.status)).reduce((t, c) => t + Number(c.n), 0);
  return {
    qbo, connected, sendEnabled: s.sendEnabled, outboundEnabled: outboundEnabled(), writing: !blocker, blocker, tokenProblem,
    sendingLabel: !blocker ? 'On — ProTech OS writes to QuickBooks' : s.sendEnabled ? `On, but held: ${blocker}` : 'Off — everything waits here and nothing is written to QuickBooks',
    counts: { waiting: n(['waiting', 'pending']), review: n(['review']), sent: n(['sent']), failed: n(['failed']), skipped: n(['skipped']) },
    config: s.config, lastRunAt: s.lastRunAt, lastRunDetail: s.lastRunDetail,
  };
}
