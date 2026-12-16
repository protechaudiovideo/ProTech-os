import { createHash } from 'node:crypto';
import { getAnchoredPayrollPeriod, getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { appSettings } from '@shared/schema/timeclock';
import { db } from './db';
import { env } from '../env';
import { qboClient } from '../accounting/client';
import { getAccountingSettings, sendBlocker } from '../accounting/settings';
import { hasPayrollConnection } from '../money/qbo';
import { PayrollError } from './payroll-calculation';
import { loadOvertimeReview } from './overtime-review';
import { sendOvertime } from './quickbooks-time';

import { readRouting, quickBooksPeriod, type Routing } from './payroll-routing';

type Period = Awaited<ReturnType<typeof loadOvertimeReview>> & {wiseName?:string};
async function routedPeriod(start:string) {
  const routing = await readRouting();
  const all = await loadOvertimeReview(start);
  const employees = quickBooksPeriod(all.employees, start, routing);
  const separate = employees !== all.employees && all.employees.find(x=>x.id===routing?.wiseWorkerId);
  const period: Period = separate ? {...all, employees, wiseName:separate.name} : all;
  return {period, routing};
}
const code = z.string().min(1).max(160).regex(/^\S+$/);
const destination = z.object({
  realmId: code, environment: z.enum(['sandbox','production']),
  // First permitted period. Only the most recently closed period can send, never a backlog.
  firstPeriod: z.string().regex(/^\d{4}-\d\d-\d\d$/),
  employees: z.array(z.object({ workerId: code, employeeId: code, payrollItemId: code })).min(1),
});
type Mapping = z.infer<typeof destination>;
type Plan = { target: Mapping | null; blockers: string[] };
type Status = 'pending'|'review'|'sent'|'off'|'ready';
type Approval = {
  version: string; approvedAt: string; approvedBy: string; status: Status;
  period: Period; target: Mapping | null; receipts: string[];
};
function hold(reason: string): Plan { return {target:null, blockers:[reason]}; }
export function checkMapping(raw: string, period: Period, environment: string, live: boolean): Plan {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = null; }
  const parsed = destination.safeParse(value);
  if (!parsed.success) return hold('Verify the company, employee IDs and overtime pay types before syncing.');
  const target = parsed.data;
  if (environment !== target.environment || (environment === 'production' && !live))
    return hold('This environment cannot send time to that QuickBooks company.');
  try {
    const first = payrollDateRange(target.firstPeriod, target.firstPeriod);
    if (+getAnchoredPayrollPeriod(first.start).start !== +first.start) return hold('Check the first payroll period.');
  } catch { return hold('Check the first payroll period.'); }
  const lastClosed = getAnchoredPayrollPeriod(new Date(+getAnchoredPayrollPeriod().start - 1));
  if (target.firstPeriod > period.start || getPayrollDateKey(lastClosed.start) !== period.start) return hold('This pay period is outside the authorized transfer window.');
  const ids = target.employees;
  if (new Set(ids.map(x=>x.workerId)).size !== ids.length || new Set(ids.map(x=>x.employeeId)).size !== ids.length)
    return hold('Multiple employee records point to the same person. Check the mapping.');
  if (period.employees.some(e => e.overtimeMinutes && !ids.some(m=>m.workerId===e.id)))
    return hold('An employee with overtime is missing a QuickBooks match.');
  return { target, blockers:[] };
}

async function transferPlan(period: Period, routing: Routing | null): Promise<Plan> {
  const e = env();
  if (!period.employees.some(x=>x.overtimeMinutes)) return hold('No overtime to transfer.');
  if (e.QBO_OVERTIME_ENABLED !== 'true' || e.QBO_PAYROLL_SCOPE !== 'true')
    return hold('QuickBooks overtime requires a payroll connection and verified employee pay types.');
  if (routing && e.QBO_OVERTIME_MAP) return hold('Resolve duplicate payroll configuration before sending.');
  const plan = checkMapping(routing ? JSON.stringify(routing) : e.QBO_OVERTIME_MAP ?? '', period, e.QBO_ENVIRONMENT, e.VERCEL_ENV === 'production');
  if (!plan.target) return plan;
  if (!await hasPayrollConnection(db, plan.target.realmId)) return hold('Reconnect the correct company with payroll compensation access.');
  const reason = sendBlocker(await getAccountingSettings(db), true);
  return reason ? hold(reason) : plan;
}

const key = (start:string) => 'overtime-export:' + start;
async function stored(k: string): Promise<Approval | null> {
  const [row] = await db.select({ value:appSettings.value }).from(appSettings).where(eq(appSettings.key,k));
  return row ? JSON.parse(row.value) : null;
}
function versionOf(period: Period, target: Mapping | null) {
  return createHash('sha256').update(JSON.stringify({period,target})).digest('hex');
}
async function snapshot(start:string) {
  const {period, routing} = await routedPeriod(start);
  const plan = await transferPlan(period, routing);
  const version = versionOf(period, plan.target);
  const local = 'overtime-approval:' + start + ':' + version;
  const sent = await stored(key(start));
  const record = sent ?? await stored(local);
  const changed = !!sent && versionOf(period, sent.target) !== sent.version;
  const stale = record?.status === 'pending' && Date.now() - Date.parse(record.approvedAt) > 120_000;
  const blockers = changed ? ['Hours changed after approval. Reconcile the original transfer in QuickBooks.']
    : sent ? ['QuickBooks confirmed ' + sent.receipts.length + ' of ' + sent.period.employees.reduce((n,x)=>n+x.days.length,0) + ' daily entries.']
    : plan.blockers;
  const syncStatus: Status = changed || stale ? 'review' : record?.status ?? (plan.target ? 'ready' : 'off');
  const view = { ...period, version, approved: !!record && !changed, approvedAt: record?.approvedAt ?? null, syncStatus, blockers };
  return { period, plan, record, local, view };
}
export async function overtimeView(start: string) { return (await snapshot(start)).view; }

export async function approveOvertime(start:string, version:string, approvedBy:string) {
  const {period, plan, record, local, view} = await snapshot(start);
  if (view.version !== version) throw new PayrollError('Hours or transfer settings changed. Refresh and review again.');
  if (record) {
    if (!view.approved) throw new PayrollError('Reconcile the previous transfer before making corrections.');
    return view;
  }
  if (!period.closed || !period.employees.length || period.employees.some(e=>e.issues.length))
    throw new PayrollError('Only closed periods without outstanding time issues can be approved.');
  const target = plan.target;
  const saved: Approval = { version, approvedAt:new Date().toISOString(), approvedBy, period, target,
    status:target?'pending':'off', receipts:[] };
  // Local approvals are immutable and never picked up when a connection is enabled later.
  // A single unique period claim protects against two managers, reloads and partial/uncertain writes.
  const k = target ? key(start) : local;
  const claim = await db.insert(appSettings).values({key:k,value:JSON.stringify(saved)}).onConflictDoNothing().returning({key:appSettings.key});
  if (!claim.length || !target) return overtimeView(start);
  async function persist() {
    await db.update(appSettings).set({value:JSON.stringify(saved),updatedAt:new Date()}).where(eq(appSettings.key,k));
  }
  try {
    const client = await qboClient(db);
    if (!client || client.realmId !== target.realmId) throw new Error('Connection changed');
    for (const worker of period.employees) {
      const map = target.employees.find(m=>m.workerId===worker.id);
      for (const day of worker.days) {
        const {period:fresh, routing} = await routedPeriod(start);
        if (!map || versionOf(fresh,(await transferPlan(fresh, routing)).target)!==version) throw new Error('Review changed');
        const receipt = await sendOvertime(client,{employeeId:map.employeeId,payrollItemId:map.payrollItemId,
          date:day.date,minutes:day.overtimeMinutes});
        saved.receipts.push(receipt.id);
        await persist();
      }
    }
    saved.status = 'sent';
  } catch {
    // Never automatically replay a timed out, refused or partially accepted payroll-related request.
    saved.status = 'review';
  }
  await persist();
  return overtimeView(start);
}
