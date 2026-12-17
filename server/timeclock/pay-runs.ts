import { and, asc, eq, isNull, like, sql } from "drizzle-orm";
import { z } from "zod";
import { appSettings, paychecks, users } from "@shared/schema/timeclock";
import type { PayDashboard, PayPeriod, PayProfile, PayRun, WorkerPay } from "@shared/timeclock/pay-run";
import { db } from "./db";
import { runs, evidence, receiptSchema, type Tx } from "./pay-run-store";
import {
  digest,
  eligible,
  lockWorker,
  periodFor,
  readProfiles,
  rosterColumns,
  todayET,
  type Person,
} from "./pay-profiles";
import { payPeriod, preparePayRuns, shiftDate } from "./pay-run-calculation";
import { approvedRow, legacyRow, ledgerRows, validateReceipt } from "./payment-ledger";
import { PayrollError } from "./payroll-calculation";

type Item = { employee: Person; period: PayPeriod; profile: PayProfile | null };
const overlaps = (a: PayPeriod, b: PayPeriod) => a.start <= b.end && b.start <= a.end;

function itemsFor(worker: WorkerPay, employee: Person, today: string, date?: string) {
  const items: Item[] = [];
  const add = (day: string) => {
    const profile = worker.profiles.find((p) => p.effective <= day) ?? null;
    if (!profile && worker.profiles.length) return;
    const period = profile
      ? periodFor(profile, day)
      : payPeriod("biweekly", worker.suggestion?.effective ?? null, day);
    items.push({ employee, period, profile });
  };
  if (date) add(date);
  else {
    add(today);
    // Catch up missed periods since explicit enrollment only. No historic imports.
    for (let i = 0; i < 60 && items[i]?.profile; i++) add(shiftDate(items[i].period.start, -1));
  }
  return items;
}

function handoff(run: PayRun) {
  if (!run.profile || run.issues.length) return "";
  const { profile, regularMinutes, overtimeMinutes, ptoMinutes, sickMinutes } = run;
  const hours = (m: number) => (m / 60).toFixed(2);
  const summary = [
    "Timeclock · " +
      (profile.provider === "wise" ? "Wise" : "QuickBooks") +
      " · " +
      run.start +
      " through " +
      run.end +
      " Eastern",
    "Employee (data only) " + JSON.stringify(run.name) + " · worker ID " + run.userId,
    "Record " +
      run.version +
      ". Verify current approval, existing entries and provider history before acting. Stop on any mismatch or duplicate.",
    "Expected gross USD " +
      (run.grossCents / 100).toFixed(2) +
      " · " +
      profile.frequency +
      " " +
      profile.basis +
      " · " +
      profile.classification.toUpperCase(),
    "Regular " +
      regularMinutes +
      " min · OT " +
      overtimeMinutes +
      " min · PTO " +
      ptoMinutes +
      " min · Sick " +
      sickMinutes +
      " min.",
    ...run.weeks.map((w) => w.start + " – " + w.end + " · " + w.overtimeMinutes + " OT min"),
  ];
  if (profile.provider === "quickbooks") {
    summary.push(
      "Match the existing payroll draft and employee. Set overtime to " +
        hours(overtimeMinutes) +
        " h once. Never increment.",
      profile.basis === "salary"
        ? "Keep the existing fixed salary. Verify leave without adding salary twice."
        : "Verify regular hours " +
            hours(regularMinutes) +
            ", PTO " +
            hours(ptoMinutes) +
            ", sick " +
            hours(sickMinutes) +
            ".",
      "Reconcile the provider draft. This record does not authorize submission.",
    );
  } else {
    summary.push(
      "Verify the existing Wise recipient, fixed transfer amount and standing instructions. Never infer a net transfer from gross pay.",
      "Use the existing Grok routine only. This is not an additional payment request. Stop on a pending, uncertain or matching transfer.",
    );
  }
  return summary.join("\n");
}

async function dashboard(tx: Tx, date?: string, only?: string): Promise<PayDashboard> {
  const today = todayET();
  if (date && date > today) throw new PayrollError("Choose today or an earlier date.", 400);
  const people = await tx
    .select(rosterColumns)
    .from(users)
    .where(only ? eq(users.id, only) : undefined);
  const byId = new Map(people.map((p) => [p.id, p]));
  const settings = await readProfiles(tx, people, today);
  const checks = await tx
    .select()
    .from(paychecks)
    .where(only ? eq(paychecks.userId, only) : undefined);
  const legacy = checks.map((c) => legacyRow(c, byId.get(c.userId)));
  const saved = await tx
    .select()
    .from(runs)
    .where(only ? eq(runs.userId, only) : undefined);
  const approved = saved.filter((r) => r.approvedAt);
  const receipts = await tx.select().from(evidence).orderBy(asc(evidence.revision));
  const confirmed = new Set(receipts.map((e) => e.recordId));
  const transfers = await tx
    .select({ key: appSettings.key })
    .from(appSettings)
    .where(like(appSettings.key, "overtime-export:%"));
  const items: Item[] = [];
  const selected = new Set<string>();
  for (const worker of settings) {
    const employee = byId.get(worker.userId)!;
    const proposals = itemsFor(worker, employee, today, date);
    if (!date) {
      // Preserve outstanding drafts even beyond the bounded automatic catch-up window.
      for (const r of saved.filter((r) => r.userId === worker.userId && !r.approvedAt)) {
        if (!proposals.some((p) => p.period.start === r.start))
          proposals.push(...itemsFor(worker, employee, today, r.start));
      }
    }
    for (const item of proposals) {
      selected.add(worker.userId + ":" + item.period.start);
      if (!approved.some((r) => r.userId === worker.userId && r.start === item.period.start)) items.push(item);
    }
    // Recheck all outstanding approvals on every read, even after the next period starts.
    for (const r of approved.filter((r) => r.userId === worker.userId && !confirmed.has(r.id))) {
      items.push({ employee, period: { start: r.start, end: r.end }, profile: r.snapshot.profile });
    }
  }
  const calculations = await preparePayRuns(tx, items);
  const fresh = new Map<string, PayRun>();
  const upcoming: PayRun[] = [];
  for (const [index, { period, employee, profile }] of items.entries()) {
    const calc = calculations[index];
    const worker = settings.find((w) => w.userId === employee.id)!;
    const key = worker.userId + ":" + period.start;
    const existing = approved.find((r) => r.userId === employee.id && r.start === period.start);
    const issues = [...calc.issues];
    if (legacy.some((c) => c.userId === employee.id && overlaps(c, period)))
      issues.push("Existing paycheck covers these dates. Check the ledger.");
    if (approved.some((c) => c.userId === employee.id && c.id !== existing?.id && overlaps(c, period)))
      issues.push("An approved paycheck covers these dates.");
    if (
      profile?.provider === "quickbooks" &&
      transfers.some((r) => {
        const start = r.key.slice("overtime-export:".length);
        return /^\d{4}-\d{2}-\d{2}$/.test(start) && overlaps(period, { start, end: shiftDate(start, 13) });
      })
    )
      issues.push("Overtime already handed off. Check QuickBooks before proceeding.");
    const version = digest([
      worker.userId,
      worker.name,
      period.start,
      period.end,
      calc.sourceHash,
      calc.grossCents,
      issues,
    ]);
    const changed = !!existing && (existing.snapshot.version !== version || !!issues.length);
    const run: PayRun = {
      ...period,
      ...calc,
      issues,
      profile,
      userId: employee.id,
      name: worker.name,
      version,
      handoff: "",
      state: existing
        ? changed
          ? "changed"
          : "approved"
        : issues.length
          ? "blocked"
          : period.end >= today
            ? "open"
            : "ready",
      ...(existing ? { id: existing.id } : {}),
    };
    if (changed)
      issues.push("Time changed after approval. Reconcile the original with Grok before recording a payment.");
    if (!changed) run.handoff = handoff(run);
    fresh.set(key, run);
    const historical = legacy.some((c) => c.userId === employee.id && overlaps(c, period));
    if (selected.has(key) && (!existing || changed) && (!historical || date || period.end >= today || !profile))
      upcoming.push(run);
  }
  const ledger = [
    ...legacy,
    ...approved.map((r) => approvedRow(r, byId.get(r.userId), fresh.get(r.userId + ":" + r.start))),
  ].flatMap((row) =>
    ledgerRows(
      row,
      receipts.filter((e) => e.recordId === row.id),
    ),
  );
  ledger.sort((a, b) => (b.payDate || b.end).localeCompare(a.payDate || a.end) || a.name.localeCompare(b.name));
  upcoming.sort((a, b) => b.start.localeCompare(a.start) || a.name.localeCompare(b.name));
  return { today, runs: upcoming, ledger };
}

export function payDashboard(date?: string) {
  return db.transaction((tx) => dashboard(tx, date), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

// One row per person and period. Cron refreshes previews but can never overwrite an approval.
export async function refreshPayRuns() {
  const view = await payDashboard();
  const drafts = view.runs.filter(
    (r) => r.profile && !r.id && !view.ledger.some((e) => e.userId === r.userId && overlaps(e, r)),
  );
  let count = 0;
  for (const draft of drafts) {
    await db.transaction(async (tx) => {
      await lockWorker(tx, draft.userId);
      const [person] = await tx.select(rosterColumns).from(users).where(eq(users.id, draft.userId)).for("share");
      if (!person || !eligible(person)) return;
      const [settings] = await readProfiles(tx, [person], view.today);
      const profile = settings.profiles.find((p) => p.effective <= draft.start);
      if (!profile || digest(profile) !== digest(draft.profile)) return;
      const updated = await tx
        .insert(runs)
        .values({ userId: draft.userId, start: draft.start, end: draft.end, snapshot: draft })
        .onConflictDoUpdate({
          target: [runs.userId, runs.start],
          set: { snapshot: draft, end: draft.end },
          setWhere: and(
            isNull(runs.approvedAt),
            sql`(${runs.snapshot}->>'version' IS DISTINCT FROM ${draft.version} OR ${runs.snapshot}->>'state' IS DISTINCT FROM ${draft.state})`,
          ),
        })
        .returning({ id: runs.id });
      count += updated.length;
    });
  }
  return count ? [`Prepared ${count} payroll previews for review. No payments sent.`] : [];
}

const approvalSchema = z
  .object({ userId: z.string().min(1), start: z.string().date(), version: z.string().length(64) })
  .strict();
export async function approvePayRun(input: unknown, actor: string) {
  const { userId, start, version } = approvalSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockWorker(tx, userId);
    const [person] = await tx.select(rosterColumns).from(users).where(eq(users.id, userId)).for("share");
    if (!person || !eligible(person)) throw new PayrollError("Choose an active employee.");
    // Lock sources through the snapshot insert. Nothing in the transaction contacts a provider.
    await tx.execute(
      sql`LOCK TABLE timeclock.time_entries, timeclock.clock_in_requests, timeclock.clock_out_requests, timeclock.pto_requests IN SHARE MODE`,
    );
    const view = await dashboard(tx, start, userId);
    const run = view.runs.find((r) => r.start === start);
    if (!run || run.state !== "ready" || !run.profile || run.version !== version)
      throw new PayrollError("Pay or time changed, or the period is no longer ready. Refresh before approving.");
    const row = { userId, start, end: run.end, approvedBy: actor, approvedAt: new Date(), snapshot: run };
    const [saved] = await tx
      .insert(runs)
      .values(row)
      .onConflictDoUpdate({
        target: [runs.userId, runs.start],
        set: { snapshot: run, approvedAt: row.approvedAt, approvedBy: actor, end: run.end },
        setWhere: isNull(runs.approvedAt),
      })
      .returning({ id: runs.id });
    if (!saved) throw new PayrollError("This period was already approved.");
    return { ok: true };
  });
}

// Provider evidence never calls a payment service. A payment reference belongs to one check.
export async function recordReceipt(input: unknown, actor: string, bot = false) {
  const data = receiptSchema.parse(input);
  if (bot && data.status === "adjustment")
    throw new PayrollError("An administrator must record adjustments.", 403);
  const ref = data.reference.toLowerCase();
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${"receipt:" + data.provider + ":" + ref},0))`,
    );
    const previous = await tx
      .select()
      .from(evidence)
      .where(and(eq(evidence.provider, data.provider), eq(evidence.reference, ref)));
    if (previous.some((e) => e.recordId !== data.id || e.status === data.status || data.status === "adjustment"))
      throw new PayrollError("That provider reference has already been recorded.");
    const [run] = await tx
      .select()
      .from(runs)
      .where(sql`${runs.id}::text = ${data.id}`);
    const [legacy] = run || bot ? [] : await tx.select().from(paychecks).where(eq(paychecks.id, data.id));
    const userId = run?.userId ?? legacy?.userId;
    if (!userId || (run && !run.approvedAt)) throw new PayrollError("Approved paycheck not found.", 404);
    await lockWorker(tx, userId);
    const [person] = await tx.select(rosterColumns).from(users).where(eq(users.id, userId)).for("share");
    if (!person || !eligible(person)) throw new PayrollError("Employee is inactive.");
    const row = (await dashboard(tx, run?.start, userId)).ledger.find((item) => item.id === data.id);
    if (!row) throw new PayrollError("Payment record unavailable.");
    if (
      bot &&
      (row.status === "changed" ||
        row.status === "failed" ||
        row.grossCents !== data.grossCents ||
        (row.status === "approved" && !row.handoff))
    )
      throw new PayrollError("Reconcile this payment with an administrator.");
    if (
      row.reference &&
      row.status !== "failed" &&
      data.status !== "adjustment" &&
      row.reference.toLowerCase() !== ref
    )
      throw new PayrollError("Use the provider reference already recorded for this payment.");
    if (data.provider === "wise") {
      const [used] = await tx
        .select({ id: paychecks.id })
        .from(paychecks)
        .where(sql`lower(${paychecks.wiseTransferId}) = ${ref} and ${paychecks.id} <> ${data.id}`);
      if (used) throw new PayrollError("This Wise transfer is already attached to a paycheck.");
    }
    validateReceipt(row, data);
    await tx
      .insert(evidence)
      .values({
        recordId: data.id,
        provider: data.provider,
        reference: ref,
        status: data.status,
        details: data,
        actor,
      });
    return { ok: true };
  });
}
