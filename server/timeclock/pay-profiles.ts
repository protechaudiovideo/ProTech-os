import { createHash } from "node:crypto";
import { and, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { users, wiseRecipients } from "@shared/schema/timeclock";
import { payProfileSchema, payRates, type PayProfile, type WorkerPay } from "@shared/timeclock/pay-run";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { db } from "./db";
import { accountLink, linkedAccount, rosterActive } from "./worker-roster";
import { profiles, runs, type Tx } from "./pay-run-store";
import { payPeriod, shiftDate } from "./pay-run-calculation";
import { PayrollError } from "./payroll-calculation";
import { readRouting } from "./payroll-routing";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const todayET = () => getPayrollDateKey(new Date());
export const lockWorker = (tx: Tx, id: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"payroll:" + id}, 0))`);

export const rosterColumns = {
  id: users.id,
  displayName: users.displayName,
  firstName: users.firstName,
  lastName: users.lastName,
  driveTimeAllowance: users.driveTimeAllowance,
  isActive: users.isActive,
  employmentType: users.employmentType,
  hourlyRate: users.hourlyRate,
  role: users.role,
};
export type Person = { [K in keyof typeof rosterColumns]: (typeof users.$inferSelect)[K] };
export const nameOf = (u: Person) => u.displayName || (u.firstName + " " + u.lastName).trim();
export const eligible = (u: Person) => u.isActive && u.employmentType === "employee";

// Keep inactive people for ledger names. Only eligible rows enter pay settings and upcoming runs.
export function payRoster(tx: Tx, only?: string) {
  return tx.select({ ...rosterColumns, isActive: rosterActive }).from(users)
    .leftJoin(linkedAccount, accountLink).where(only ? eq(users.id, only) : undefined);
}

const profileInput = payProfileSchema.extend({
  overtimeRateCents: payProfileSchema.shape.overtimeRateCents.optional(),
});

// Numeric input from older clients only indicates eligibility. Old database
// revisions and approved snapshots remain untouched.
function derivedTerms(input: z.infer<typeof profileInput>): PayProfile {
  const rate = payRates(input.amountCents, input.unit).overtimeRateCents;
  return { ...input, overtimeRateCents: input.overtimeRateCents === null ? null : rate };
}

export function periodFor(profile: PayProfile, day: string) {
  return payPeriod(profile.frequency, profile.effective, day);
}

function salaryHints() {
  if (!process.env.TIMECLOCK_SALARY_HINTS) return;
  try {
    return z
      .object({ wise: z.array(z.string()), quickbooks: z.array(z.string()) })
      .parse(JSON.parse(process.env.TIMECLOCK_SALARY_HINTS));
  } catch {
    return;
  }
}

// A recipient link is only a setup hint. It never authorizes a payment or turns a
// legacy hourly equivalent into salary. The exact employee ID is saved on confirmation.
export async function readProfiles(tx: Tx, people: Person[], today: string) {
  const history = await tx.select().from(profiles).orderBy(desc(profiles.effective), desc(profiles.revision));
  const links = await tx.select({ id: wiseRecipients.userId }).from(wiseRecipients);
  const wise = new Set(links.map((x) => x.id));
  const routing = await readRouting(tx);
  if (routing) wise.add(routing.wiseWorkerId);
  // Private first-time form defaults, never provider IDs, rates or payment instructions.
  // Resolve a unique active match across the complete roster, even for single-worker saves.
  const hints = salaryHints();
  const salaries = new Set<string>();
  if (hints) {
    const active = (await payRoster(tx)).filter(eligible);
    for (const provider of ["wise", "quickbooks"] as const) {
      for (const hint of hints[provider]) {
        const matches = active.filter((person) =>
          [person.firstName, nameOf(person)].some(
            (name) => name && name.trim().toLowerCase() === hint.trim().toLowerCase(),
          ),
        );
        if (matches.length !== 1 || !hint.trim()) continue;
        const id = matches[0].id;
        salaries.add(id);
        if (provider === "wise" && !routing?.employees.some((e) => e.workerId === id)) wise.add(id);
      }
    }
  }
  const list = people.filter(eligible).map((person): WorkerPay => {
    const revisions = history.filter((row) => row.userId === person.id);
    const effective = new Map<string, PayProfile>();
    for (const row of revisions) if (!effective.has(row.effective)) effective.set(row.effective, derivedTerms(row.terms));
    const name = nameOf(person);
    const isWise = wise.has(person.id);
    const start = payPeriod("biweekly", isWise ? "2026-11-09" : null, today).start;
    const suggestion: Partial<PayProfile> = {
      frequency: "biweekly",
      effective: start,
      provider: isWise ? "wise" : "quickbooks",
      ...(isWise || salaries.has(person.id) ? { basis: "salary", unit: "biweekly" } : {}),
    };
    return {
      userId: person.id,
      name,
      hourlyRate: person.hourlyRate,
      suggestion,
      profiles: [...effective.values()],
      version: digest([person.id, name, revisions.map((r) => r.id), person.hourlyRate, suggestion]),
    };
  });
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export function paySettings() {
  return db.transaction(
    async (tx) => {
      const today = todayET();
      return { today, employees: await readProfiles(tx, await payRoster(tx), today) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

const updateSchema = z.object({ profile: profileInput.transform(derivedTerms), version: z.string().length(64) }).strict();
export async function saveProfile(id: string, body: unknown, actor: string) {
  const { profile, version } = updateSchema.parse(body);
  const { effective, frequency, provider, unit, basis } = profile;
  if (!payRates(profile.amountCents, unit).hourlyRateCents)
    throw new PayrollError("Enter a salary equivalent to at least $0.01 per hour.", 400);
  if ((basis === "hourly") !== (unit === "hour")) throw new PayrollError("Check the amount and pay unit.", 400);
  if (
    periodFor(profile, effective).start !== effective ||
    (frequency === "biweekly" &&
      provider === "quickbooks" &&
      payPeriod("biweekly", null, effective).start !== effective)
  )
    throw new PayrollError("Choose the first day of a full pay period.", 400);
  const today = todayET();
  const earliest = periodFor(profile, shiftDate(periodFor(profile, today).start, -1)).start;
  if (effective < earliest || effective > shiftDate(today, 366))
    throw new PayrollError(
      "Start with the previous or current pay period, or schedule a change within a year.",
      400,
    );
  await db.transaction(async (tx) => {
    await lockWorker(tx, id);
    const [person] = await tx.select(rosterColumns).from(users).where(eq(users.id, id)).for("share");
    if (!person || !eligible(person)) throw new PayrollError("Choose an active employee.");
    const [worker] = await readProfiles(tx, [person], today);
    if (worker.version !== version) throw new PayrollError("Pay settings changed. Refresh before saving.");
    const latest = worker.profiles[0];
    if (latest && (effective < latest.effective || periodFor(latest, effective).start !== effective))
      throw new PayrollError(
        "Use the start of a full period on the previous schedule, on or after the latest change.",
      );
    const [locked] = await tx
      .select({ end: runs.end })
      .from(runs)
      .where(and(eq(runs.userId, id), isNotNull(runs.approvedAt), gte(runs.end, effective)))
      .limit(1);
    if (locked) throw new PayrollError("A paycheck has already been approved. Choose a later period.");
    await tx.insert(profiles).values({ userId: id, effective, terms: profile, actor });
    // Only disposable drafts can be regenerated. Keep every version of the terms.
    await tx.delete(runs).where(and(eq(runs.userId, id), isNull(runs.approvedAt), gte(runs.start, effective)));
  });
  return { ok: true };
}
