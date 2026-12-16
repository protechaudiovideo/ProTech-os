// Account Balances notifications (D-16, D-33): the Replit app's Slack posts become ProTech OS notifications for the
// people with Balances manage. Same triggers and wording: a balance change (BAL-044) and the 3-day summary
// (BAL-045). Plus one D-33 asks for: a site that needs Ben (verification code, refused login), at most once a day.
// Nothing else goes out.
import { eq } from 'drizzle-orm';
import { balanceHistory, balanceSites, balanceState, users } from '@shared/schema';
import { formatCents } from '@shared/balances/money';
import { SITE_IDS, SITE_NAMES, type SiteData, type SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { loadPrincipal } from '../access/permissions';
import { notify } from '../platform/notifications';
import { localDay } from './config';

/** Test hook: every notification handed to notify(), in order. */
export const sentForTests: Array<{ kind: string; title: string; body: string; userIds: string[] }> = [];

export async function balanceManagerIds(db: Db): Promise<string[]> {
  const people = await db.select({ id: users.id }).from(users).where(eq(users.isActive, true));
  const ids: string[] = [];
  for (const person of people) {
    const p = await loadPrincipal(db, person.id);
    if (p?.access.balances === 'manage') ids.push(p.userId);
  }
  return ids;
}

async function send(db: Db, kind: string, title: string, body: string, dedupeKey?: string) {
  try {
    const userIds = await balanceManagerIds(db);
    if (process.env.NODE_ENV === 'test') sentForTests.push({ kind, title, body, userIds });
    if (!userIds.length) return;
    await notify(db, { userIds, module: 'balances', kind, title, body, url: '/balances', dedupeKey });
  } catch (err) {
    console.error('[balances] notification failed:', err instanceof Error ? err.message : 'error');
  }
}

function delta(prev: number, curr: number): string {
  const d = curr - prev;
  return `${d >= 0 ? '▲' : '▼'} ${d >= 0 ? '+' : '-'}${formatCents(Math.abs(d))}`;
}

/** BAL-044: compares the new balance with the last one seen; the first value is recorded silently. */
export async function notifyBalanceChange(db: Db, site: SiteId, data: SiteData, reason: 'scheduled' | 'manual') {
  const key = `portal:${site}`;
  const [prev] = await db.select().from(balanceHistory).where(eq(balanceHistory.key, key));
  const curr = data.balanceDueCents;
  await db
    .insert(balanceHistory)
    .values({ key, displayName: SITE_NAMES[site], valueCents: curr, observedAt: new Date() })
    .onConflictDoUpdate({ target: balanceHistory.key, set: { valueCents: curr, observedAt: new Date() } });
  if (!prev || prev.valueCents === curr) return;
  const before = prev.valueCents === null ? '—' : formatCents(prev.valueCents);
  const after = curr === null ? '—' : formatCents(curr);
  const line = prev.valueCents !== null && curr !== null ? `${SITE_NAMES[site]}: ${before} → ${after}  ${delta(prev.valueCents, curr)}` : `${SITE_NAMES[site]}: ${before} → ${after}`;
  const header = reason === 'scheduled' ? 'Scheduled refresh detected balance changes:' : 'Manual refresh detected balance changes:';
  await send(db, 'balance_change', `${SITE_NAMES[site]} balance changed`, `${header}\n${line}`);
}

/** A site needs a person (verification code, refused login): tell Ben once a day per site and reason. */
export async function notifyNeedsAttention(db: Db, site: SiteId, reason: 'verification_needed' | 'login_refused', message: string) {
  const title = reason === 'verification_needed' ? `${SITE_NAMES[site]} needs a verification code` : `${SITE_NAMES[site]} refused the login`;
  await send(db, reason, title, `${message} Automatic refreshes of ${SITE_NAMES[site]} are paused until someone presses Run now on Account Balances.`, `balances:${site}:${reason}:${localDay()}`);
}

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const SUMMARY_KEY = 'summary_last_sent';

/** BAL-045's text, with the last good numbers kept for a site whose latest refresh failed (A-BAL-09). */
export function buildSummary(sites: Array<{ id: SiteId; ok: boolean; data: SiteData | null; fetchedAt: Date | null }>, now = new Date()): { title: string; body: string } | null {
  const withData = sites.filter((s) => s.data && s.data.balanceDueCents !== null);
  if (!withData.length) return null;
  const total = withData.reduce((sum, s) => sum + (s.data!.balanceDueCents ?? 0), 0);
  const allFresh = sites.every((s) => s.ok && s.data);
  const fmtDate = (d: Date) => d.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
  const lines = sites.map((s) => {
    const name = SITE_NAMES[s.id];
    if (s.ok && s.data && s.data.balanceDueCents !== null) return `• ${name}: ${formatCents(s.data.balanceDueCents)} due`;
    if (s.data && s.data.balanceDueCents !== null && s.fetchedAt) return `• ${name}: unavailable — refresh failed (last good ${formatCents(s.data.balanceDueCents)}, ${fmtDate(s.fetchedAt)} ET)`;
    return `• ${name}: unavailable — refresh failed`;
  });
  return {
    title: 'ProTech 3-day balance update',
    body: [`Total vendor balance due: ${formatCents(total)}${allFresh ? '' : ' (partial total)'}`, ...lines, `Updated ${fmtDate(now)} ET`].join('\n'),
  };
}

/** BAL-045: sends the summary when 3 days have passed (or it was never sent) and at least one site has numbers. */
export async function sendSummaryIfDue(db: Db, now = new Date()): Promise<string> {
  const [state] = await db.select().from(balanceState).where(eq(balanceState.key, SUMMARY_KEY));
  const last = state?.value ? Date.parse(String(state.value)) : NaN;
  if (Number.isFinite(last) && now.getTime() - last < THREE_DAYS_MS) return 'Not due yet.';
  const rows = await db.select().from(balanceSites);
  const summary = buildSummary(
    SITE_IDS.map((id) => {
      const r = rows.find((x) => x.id === id);
      return { id, ok: r?.lastStatus === 'ok', data: (r?.data as SiteData | null) ?? null, fetchedAt: r?.fetchedAt ?? null };
    }),
    now,
  );
  if (!summary) return 'Skipped: no balances to report yet (will try again tomorrow).';
  await send(db, 'summary', summary.title, summary.body);
  await db
    .insert(balanceState)
    .values({ key: SUMMARY_KEY, value: now.toISOString(), updatedAt: now })
    .onConflictDoUpdate({ target: balanceState.key, set: { value: now.toISOString(), updatedAt: now } });
  return 'Summary sent.';
}
