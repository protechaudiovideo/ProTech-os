// Comparison only. Incumbent payroll remains authoritative during the pilot.
// A routine date, time export, approval or provider ledger entry never authorizes a transfer.
import { and, asc, eq, gte, inArray, isNotNull, like, lte } from "drizzle-orm";
import { z } from "zod";
import { appSettings, paychecks, ptoRequests, timeEntries } from "@shared/schema/timeclock";
import { LEAVE_DAY_MINUTES } from "@shared/timeclock/leave";
import { payRates, type PayCalculation, type PayPeriod } from "@shared/timeclock/pay-run";
import { getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { badRequest, forbidden, HttpError, notFound } from "../lib/http";
import { registerTool } from "../platform/mcp";
import { db } from "./db";
import { eligible, payRoster, periodFor, readProfiles, todayET, type Person } from "./pay-profiles";
import { calculatePayRun, payPeriod, shiftDate } from "./pay-run-calculation";
import { evidence, receiptSchema, runs, type Tx } from "./pay-run-store";
import { approvedRow, ledgerRows, legacyRow, validateReceipt } from "./payment-ledger";
import { PayrollError } from "./payroll-calculation";
import { readRouting } from "./payroll-routing";
import { existingWorkerForPrincipal } from "./protech-auth";

const day = z.string().date().regex(/^20\d\d-/);
const minutes = z.number().int().min(0).max(31 * (1440 + LEAVE_DAY_MINUTES));
const input = z.object({
  workerId: z.string().trim().min(1).max(128),
  start: day, end: day,
  routineDate: day.optional(),
  officialPaidMinutes: minutes.optional(),
  officialOvertimeMinutes: minutes.optional(),
}).strict();
type Comparison = z.infer<typeof input>;

function difference(calculated: number, supplied?: number) {
  return supplied === undefined ? null : { supplied, osMinusSupplied: calculated - supplied };
}

// These are the two existing Monday reminders, independent of the covered dates.
// Neither is a cutoff, a holiday calendar or a way to determine whether pay is due.
const routineAnchors = { quickbooks: "2026-10-26", wise: "2026-11-23" };
function routineCheck(provider: keyof typeof routineAnchors, date: string) {
  const anchor = routineAnchors[provider];
  return { date, anchor, onCadence: date >= anchor && payPeriod("biweekly", anchor, date).start === date };
}

async function leaveChecks(tx: Tx, workerId: string, period: PayPeriod, issues: Set<string>) {
  const leave = await tx.select({ date: ptoRequests.date, minutes: ptoRequests.minutes })
    .from(ptoRequests).where(and(eq(ptoRequests.userId, workerId), eq(ptoRequests.status, "approved"),
      gte(ptoRequests.date, period.start), lte(ptoRequests.date, period.end)));
  if (!leave.length) return;
  if (leave.some(row => row.minutes !== LEAVE_DAY_MINUTES)) issues.add("Review nonstandard leave. Each paid day is eight hours.");
  const range = payrollDateRange(period.start, period.end);
  const shifts = await tx.select({ start: timeEntries.clockInTime }).from(timeEntries).where(and(
    eq(timeEntries.userId, workerId), gte(timeEntries.clockInTime, range.start), lte(timeEntries.clockInTime, range.end),
  ));
  const worked = new Set(shifts.map(row => getPayrollDateKey(row.start)));
  if (leave.some(row => worked.has(row.date))) issues.add("Review work and leave on the same day. Both records are preserved.");
}

async function recordsFor(tx: Tx, employee: Person, args: Comparison, current: PayCalculation, issues: Set<string>) {
  const { workerId, start, end } = args;
  const range = payrollDateRange(start, end);
  const saved = await tx.select().from(runs).where(and(eq(runs.userId, workerId), isNotNull(runs.approvedAt),
    lte(runs.start, end), gte(runs.end, start))).orderBy(runs.start);
  const legacy = await tx.select().from(paychecks).where(and(eq(paychecks.userId, workerId),
    lte(paychecks.periodStart, range.end), gte(paychecks.periodEnd, range.start))).orderBy(paychecks.periodStart);
  const rows = [...saved.map(row => approvedRow(row, employee)), ...legacy.map(row => legacyRow(row, employee))];
  if (rows.length > 1) issues.add("Multiple records cover these dates. Check for duplicate payment.");
  if (legacy.length) issues.add("An older paycheck covers these dates. Check the original evidence.");
  if (!rows.length) issues.add("No local approval or paycheck. Check incumbent records before any action.");
  const receipts = rows.length ? await tx.select().from(evidence)
    .where(inArray(evidence.recordId, rows.map(row => row.id))).orderBy(asc(evidence.revision)) : [];
  return rows.map(row => {
    const exact = row.start === start && row.end === end;
    if (!exact) issues.add("Existing coverage differs from the requested period.");
    const snapshot = saved.find(run => run.id === row.id)?.snapshot;
    const changed = exact && snapshot ? snapshot.sourceHash !== current.sourceHash ||
      snapshot.grossCents !== current.grossCents : null;
    if (changed) issues.add("Time or pay changed after approval. Review the original and any adjustment.");
    // Replay only consistent local evidence. A malformed confirmation must never
    // turn a submitted or unverified check into a reported payment.
    let entry = row;
    let adjustmentCount = 0;
    let valid = true;
    for (const event of receipts.filter(r => r.recordId === row.id)) {
      const receipt = receiptSchema.safeParse(event.details);
      if (!receipt.success || receipt.data.id !== row.id || receipt.data.status !== event.status ||
          receipt.data.provider !== event.provider || receipt.data.reference.toLowerCase() !== event.reference) {
        valid = false;
        break;
      }
      try {
        validateReceipt(entry, receipt.data);
      } catch (error) {
        if (!(error instanceof PayrollError)) throw error;
        valid = false;
        break;
      }
      if (event.status === "adjustment") adjustmentCount++;
      else [entry] = ledgerRows(entry, [event]);
    }
    if (!valid) issues.add("Incomplete or conflicting payment evidence. Verify the original receipt.");
    if (entry.status !== "paid") issues.add("No confirmed paid status for this record. Check provider history before retrying.");
    if (adjustmentCount || entry.grossCents !== row.grossCents) issues.add("Review the recorded amount and any adjustments.");
    return {
      id: row.id, start: row.start, end: row.end, legacy: row.legacy, approvedAt: row.approvedAt,
      changedSinceApproval: changed, provider: entry.provider,
      recordedStatus: !valid || entry.status === "approved" ? "unverified" : entry.status,
      recordedPayDate: valid ? entry.payDate : null, adjustments: adjustmentCount,
    };
  });
}

async function compare(tx: Tx, args: Comparison) {
  const { workerId, start, end, routineDate, officialOvertimeMinutes, officialPaidMinutes } = args;
  if (end < start || end > shiftDate(start, 30)) throw badRequest("Choose a single pay period of up to 31 days.");
  if (officialOvertimeMinutes !== undefined && officialPaidMinutes !== undefined && officialOvertimeMinutes > officialPaidMinutes)
    throw badRequest("The supplied total must include overtime.");
  const today = todayET();
  const [employee] = await payRoster(tx, workerId);
  if (!employee || !eligible(employee)) throw notFound("Choose an active employee.");
  const [worker] = await readProfiles(tx, [employee], today);
  // Never infer terms or a recipient from names, setup suggestions, or a legacy hourly equivalent.
  const profile = worker.profiles.find(p => p.effective <= start) ?? null;
  const expected = profile ? periodFor(profile, start) : null;
  const period = { start, end };
  const calc = await calculatePayRun(tx, employee, period, profile);
  const issues = new Set(calc.issues);
  if (end >= today) issues.add("The Eastern pay period has not closed.");
  const fullPeriod = expected?.start === start && expected.end === end &&
    !worker.profiles.some(p => p.effective > start && p.effective <= end);
  if (!fullPeriod) issues.add("Check full period coverage against the saved pay schedule.");
  const routing = await readRouting(tx);
  const mapped = routing && routing.firstPeriod <= start
    ? routing.wiseWorkerId === workerId ? "wise" : routing.employees.some(e => e.workerId === workerId) ? "quickbooks" : null
    : null;
  if (!mapped || mapped !== profile?.provider) issues.add("Verify the worker’s provider mapping for these dates.");
  const provider = profile?.provider ?? null;
  const routine = provider && routineDate ? routineCheck(provider, routineDate) : null;
  if (routine && !routine.onCadence) issues.add("The supplied date is outside the biweekly Monday cadence.");
  const wise = provider === "wise" || mapped === "wise";
  if (wise) {
    if (profile?.frequency !== "biweekly" || profile.basis !== "salary")
      issues.add("Check the fixed biweekly Wise arrangement against saved terms.");
    issues.add("Verify the designated Wise recipient, fixed net amount and covered dates separately. Never derive a transfer from gross or hours.");
  } else if (provider === "quickbooks") {
    const marker = await tx.select({ key: appSettings.key }).from(appSettings)
      .where(like(appSettings.key, "overtime-export:%"));
    if (marker.some(({key}) => {
      const date = key.slice("overtime-export:".length);
      return day.safeParse(date).success && date <= end && shiftDate(date, 13) >= start;
    })) issues.add("QuickBooks overtime handoff already recorded for an overlapping period. Verify the draft before any retry.");
    if (officialOvertimeMinutes === undefined) issues.add("Compare the incumbent paycheck overtime figure.");
  }
  await leaveChecks(tx, workerId, period, issues);
  const records = await recordsFor(tx, employee, args, calc, issues);
  if (records.some(row => row.provider !== provider)) issues.add("Reconcile the recorded provider with the pay profile.");
  const { regularMinutes, overtimeMinutes, ptoMinutes, sickMinutes, excludedDriveMinutes, weeks } = calc;
  const paidMinutes = regularMinutes + overtimeMinutes + ptoMinutes + sickMinutes;
  const paid = difference(paidMinutes, officialPaidMinutes);
  const overtime = difference(overtimeMinutes, officialOvertimeMinutes);
  if (paid?.osMinusSupplied || overtime?.osMinusSupplied) issues.add("The supplied incumbent minutes differ. Review the source and any correction.");
  return {
    mode: "comparison_only", authority: "incumbent_timeclock", paymentAuthorized: false, providerChecked: false,
    workerId, start, end, today, provider, expected, routine,
    os: {
      regularMinutes, overtimeMinutes, paidMinutes, ptoMinutes, sickMinutes, excludedDriveMinutes, weeks,
      earnings: profile && fullPeriod ? {
        basis: profile.basis, frequency: profile.frequency,
        hourlyEquivalentCents: payRates(profile.amountCents, profile.unit).hourlyRateCents,
        overtimeRateCents: profile.overtimeRateCents, grossCents: calc.grossCents,
        baseCents: calc.baseCents, overtimeCents: calc.overtimeCents, leaveCents: calc.leaveCents,
      } : null,
    },
    incumbent: { source: "caller_supplied_unverified", paid, overtime },
    records, issues: [...issues],
  };
}

registerTool({
  name: "timeclock_compare_payroll", module: "timeclock", access: "read", strictInput: true, input: input.shape,
  permitted: p => p.isAdmin && p.access.timeclock === "manage",
  description: "Admin-only comparison. Use one active Timeclock workerId and exact inclusive Eastern start/end YYYY-MM-DD. Optional routineDate checks Monday cadence only. Optional officialPaidMinutes (regular + OT + paid leave) and officialOvertimeMinutes come from the caller’s incumbent paycheck, never verified here. OS gross in USD cents is a simulation. Ledger statuses are local. Never infer Wise net, approval, cutoff, settlement or permission to retry. No provider access or writes.",
  async handler(args, { principal }) {
    const actor = await existingWorkerForPrincipal(principal);
    if (actor && !canWorkerLogin(actor)) throw forbidden();
    try {
      return await db.transaction(tx => compare(tx, args), { isolationLevel: "repeatable read", accessMode: "read only" });
    } catch (error) {
      if (error instanceof PayrollError) throw new HttpError(error.status, error.message);
      throw error;
    }
  },
});
