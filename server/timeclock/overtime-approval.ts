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
import { assertWebhookConfigured, postToWebhook } from '../missioncontrol/webhook';
import { buildGrokCommand } from './grokbot-overtime';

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
type GrokView = {mode:'copy'|'webhook'|'blocked'; message:string; command?:string};
type GrokStamp = {mode:'copy'|'webhook'; digest:string};
type Plan = {
  target: Mapping | null;
  blockers: string[];
  grok?: GrokView;
  stamp?: GrokStamp;
  payload?: NonNullable<ReturnType<typeof buildGrokCommand>>;
};
type Status = 'pending'|'review'|'sent'|'off'|'ready';
type Approval = {
  version: string; approvedAt: string; approvedBy: string; status: Status;
  period: Period; target: Mapping | null; receipts: string[]; grok?: GrokStamp;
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

function grokBlock(message:string):Plan {
  return {target:null, blockers:[], grok:{mode:'blocked', message}};
}
function deliveryHold() {
  const e = env();
  if (!e.GROK_WEBHOOK_URL || !e.GROK_WEBHOOK_KEY?.trim()) return 'Grokbot webhook is not connected.';
  try { assertWebhookConfigured(); } catch { return 'Check the Grokbot webhook settings.'; }
  if (e.GROK_OVERTIME_ENABLED !== 'true') return 'Grokbot payroll delivery is disabled.';
  if (e.OUTBOUND_ENABLED !== 'true') return 'Outbound delivery is disabled.';
  return null;
}
function lastClosedStart() {
  return getPayrollDateKey(getAnchoredPayrollPeriod(new Date(+getAnchoredPayrollPeriod().start - 1)).start);
}
function grokPlan(period:Period, routing:Routing):Plan {
  const e=env();
  if (e.QBO_OVERTIME_ENABLED==='true' || e.QBO_OVERTIME_MAP)
    return grokBlock('Resolve competing overtime routes before approving.');
  const reason = deliveryHold();
  if (!period.closed) return grokBlock('Both weeks go to Grokbot together after manager approval. ' +
    (reason ? reason + ' Copy the command after approval.' : 'Delivery is ready.'));
  if (period.start!==lastClosedStart()) return grokBlock('Only the latest closed pay period can go to Grokbot.');
  if (period.employees.some(x=>x.issues.length)) return grokBlock('Resolve time issues before preparing the Grokbot command.');
  try {
    const payload=buildGrokCommand(period,routing);
    if (!payload) return hold('No overtime to send to Grokbot.');
    const mode=reason?'copy':'webhook';
    // Bind consent to the exact payload and destination. A saved copy can never turn into a webhook.
    const digest=createHash('sha256').update(JSON.stringify([payload,reason?null:e.GROK_WEBHOOK_URL])).digest('hex');
    return { target:null, blockers:[], payload, stamp:{mode,digest}, grok:{mode,
      message:reason ? reason+' Approval prepares a private command to copy.'
        : 'Approval sends one command for both weeks to Grokbot for draft entry only.'} };
  } catch (error) {
    if (error instanceof PayrollError) return grokBlock(error.message);
    throw error;
  }
}

async function transferPlan(period: Period, routing: Routing | null): Promise<Plan> {
  const e = env();
  if (routing && period.start>=routing.firstPeriod &&
      (e.QBO_OVERTIME_ENABLED!=='true' || e.GROK_OVERTIME_ENABLED==='true')) return grokPlan(period,routing);
  if (e.GROK_OVERTIME_ENABLED==='true') return grokBlock('Verify payroll routing and the first eligible period.');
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
function versionOf(period: Period, target: Mapping | null, grok?:GrokStamp) {
  return createHash('sha256').update(JSON.stringify({period,target,grok})).digest('hex');
}
async function snapshot(start:string) {
  const {period, routing} = await routedPeriod(start);
  const plan = await transferPlan(period, routing);
  const version = versionOf(period, plan.target, plan.stamp);
  const local = 'overtime-approval:' + start + ':' + version;
  const sent = await stored(key(start));
  const record = sent ?? await stored(local);
  const changed = !!sent && versionOf(period, sent.target, sent.grok) !== sent.version;
  const stale = record?.status === 'pending' && Date.now() - Date.parse(record.approvedAt) > 120_000;
  const blockers = changed ? ['Hours changed after approval. Reconcile the original transfer in QuickBooks.']
    : sent?.grok ? []
    : sent ? ['QuickBooks confirmed ' + sent.receipts.length + ' of ' + sent.period.employees.reduce((n,x)=>n+x.days.length,0) + ' daily entries.']
    : plan.blockers;
  const syncStatus: Status = changed || stale ? 'review' : record?.status ?? (plan.target || plan.stamp?.mode==='webhook' ? 'ready' : 'off');
  let grok: GrokView | undefined = sent ? undefined : plan.grok;
  if (sent?.grok) {
    if (syncStatus==='review') grok={mode:'blocked',message:'Check Grokbot and the payroll draft before making any changes. No automatic retry.'};
    else if (sent.grok.mode==='copy') {
      // Copy remains manual even if delivery was enabled later. Never expose a changed or historic command.
      const digest=plan.payload && createHash('sha256').update(JSON.stringify([plan.payload,null])).digest('hex');
      grok=digest===sent.grok.digest && plan.payload
        ? {mode:'copy',message:'Approved for manual handoff only. No webhook was sent.',command:plan.payload.text}
        : {mode:'blocked',message:'Manual approval recorded. This command is no longer available.'};
    } else grok={mode:'webhook',message:syncStatus==='sent'
      ? 'Grokbot webhook accepted the command. Verify the draft in Run payroll before submitting.'
      : 'Waiting for Grokbot delivery confirmation. Do not send again.'};
  }
  const view = { ...period, version, approved: !!record && !changed, approvedAt: record?.approvedAt ?? null, syncStatus, blockers, grok };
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
  if (plan.grok?.mode==='blocked') throw new PayrollError(plan.grok.message);
  const target = plan.target;
  const saved: Approval = { version, approvedAt:new Date().toISOString(), approvedBy, period, target,
    status:target || plan.stamp?.mode==='webhook' ? 'pending':'off', receipts:[], grok:plan.stamp };
  // Local approvals are immutable and never picked up when a connection is enabled later.
  // A single unique period claim protects against two managers, reloads and partial/uncertain writes.
  const k = target || plan.stamp ? key(start) : local;
  const claim = await db.insert(appSettings).values({key:k,value:JSON.stringify(saved)}).onConflictDoNothing().returning({key:appSettings.key});
  if (!claim.length || saved.status==='off') return overtimeView(start);
  async function persist() {
    await db.update(appSettings).set({value:JSON.stringify(saved),updatedAt:new Date()}).where(eq(appSettings.key,k));
  }
  if (plan.stamp?.mode==='webhook') {
    // The same permanent claim protects Grokbot, manual copies and the direct API from each other.
    try {
      const fresh=await routedPeriod(start);
      const next=await transferPlan(fresh.period,fresh.routing);
      if (!next.payload || next.stamp?.mode!=='webhook' ||
          versionOf(fresh.period,null,next.stamp)!==version) throw new Error('Review changed');
      saved.status=await postToWebhook(next.payload,{}, {attempts:1}) ? 'sent' : 'review';
    } catch { saved.status='review'; }
    await persist();
    return overtimeView(start);
  }
  if (!target) throw new PayrollError('No overtime destination.');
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
