import { type Paycheck } from "@shared/schema/timeclock";
import type { LedgerEntry, PayRun } from "@shared/timeclock/pay-run";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";

import { evidence, type RunRecord, type Receipt } from "./pay-run-store";
import { eligible, nameOf, todayET, type Person } from "./pay-profiles";
import { PayrollError } from "./payroll-calculation";

export function legacyRow(check: Paycheck, worker?: Person): LedgerEntry {
  const wise = !!check.wiseTransferId || !!check.wiseStatus;
  return {
    id: check.id,
    userId: check.userId,
    name: worker ? nameOf(worker) : "Former employee",
    archived: !worker?.isActive,
    legacy: true,
    start: getPayrollDateKey(check.periodStart),
    end: getPayrollDateKey(check.periodEnd),
    regularMinutes: check.totalMinutes,
    overtimeMinutes: check.overtimeMinutes,
    ptoMinutes: check.ptoMinutes,
    sickMinutes: null,
    grossCents: Math.round(check.totalPay * 100),
    provider: wise ? "wise" : "unknown",
    status: "unverified",
    payDate: null,
    netCents: null,
    deductionsCents: null,
    reference: check.wiseTransferId,
    approvedAt: null,
    note:
      [check.notes, check.wiseStatus && "Original Wise status · " + check.wiseStatus]
        .filter(Boolean)
        .join(" · ") || null,
  };
}

export function approvedRow(record: RunRecord, worker?: Person, fresh?: PayRun): LedgerEntry {
  const run = record.snapshot;
  const changed = fresh && (fresh.version !== run.version || fresh.issues.length > 0);
  return {
    id: record.id,
    userId: record.userId,
    name: run.name,
    archived: !worker?.isActive,
    legacy: false,
    start: run.start,
    end: run.end,
    regularMinutes: run.regularMinutes,
    overtimeMinutes: run.overtimeMinutes,
    ptoMinutes: run.ptoMinutes,
    sickMinutes: run.sickMinutes,
    grossCents: run.grossCents,
    provider: run.profile!.provider,
    status: changed ? "changed" : "approved",
    payDate: null,
    netCents: null,
    deductionsCents: null,
    reference: null,
    note: changed ? "Source data changed after approval. Reconcile with Grok before proceeding." : null,
    approvedAt: record.approvedAt!.toISOString(),
    ...(fresh && !changed && worker && eligible(worker) ? { handoff: run.handoff } : {}),
  };
}

// Merge the most recent provider status at read time only. Corrections have their own row.
export function ledgerRows(row: LedgerEntry, events: (typeof evidence.$inferSelect)[]) {
  const result = [row];
  for (const event of events) {
    const { id: _, note, ...receipt } = event.details;
    if (receipt.status === "adjustment") {
      result.push({
        ...row,
        ...receipt,
        id: event.id,
        parentId: row.id,
        note: note || null,
        regularMinutes: 0,
        overtimeMinutes: 0,
        ptoMinutes: 0,
        sickMinutes: 0,
        handoff: undefined,
      });
    } else {
      result[0] = {
        ...row,
        ...receipt,
        handoff: undefined,
        note: [row.note, note].filter(Boolean).join(" · ") || null,
      };
    }
  }
  return result;
}

export function validateReceipt(row: LedgerEntry, data: Receipt) {
  const adjustment = data.status === "adjustment";
  if (row.archived) throw new PayrollError("Archived employees have read-only history.");
  if (row.provider !== "unknown" && data.provider !== row.provider)
    throw new PayrollError("Provider does not match the original payment.");
  if ((row.status === "paid") !== adjustment)
    throw new PayrollError("Only a separate adjustment can follow a confirmed payment.");
  if (data.status === row.status) throw new PayrollError("This status is already recorded.");
  if (data.payDate > todayET() && data.status !== "submitted")
    throw new PayrollError("Check the actual payment date.", 400);
  if (data.payDate < row.start) throw new PayrollError("Payment date precedes the pay period.", 400);
  if ((adjustment || data.grossCents !== row.grossCents || row.status === "changed") && !data.note)
    throw new PayrollError("Explain the adjustment or difference from the original record.", 400);
  if (!adjustment && Math.min(data.grossCents, data.deductionsCents, data.netCents) < 0)
    throw new PayrollError("Only an adjustment can have a negative amount.", 400);
  if (data.grossCents !== data.netCents + data.deductionsCents)
    throw new PayrollError("Gross must equal net plus deductions.", 400);
  if ((adjustment || data.status === "paid") && !data.netCents && !data.grossCents)
    throw new PayrollError("Enter the amount on the payment confirmation.", 400);
}
