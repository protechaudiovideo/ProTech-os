import type { Express, Request, Response } from "express4";
import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import {
  appSettings,
  timeEntries,
  users,
  type User,
} from "@shared/schema/timeclock";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import {
  easternDateTime,
  easternParts,
  getPayrollDateKey,
  payrollDateRange,
} from "@shared/timeclock/payroll-period";
import { db } from "./db";
import { storage } from "./storage";
import { projectDirectory } from "./project-directory";
import {
  enqueueTimeChange,
  triggerTimeChangeAuditDelivery,
} from "./time-change-audit";

export class ReportError extends Error {}
const id = z.string().trim().min(1).max(128);
const date = z.string().refine((value) => {
  try {
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      getPayrollDateKey(value) <= getPayrollDateKey(new Date())
    );
  } catch {
    return false;
  }
}, "Use a valid work date through today.");
const line = z.object({
  date,
  minutes: z.number().int().positive().max(1439),
  project: z.string().max(300).optional(),
});
const preview = z.object({ userId: id, rows: z.array(line).min(1).max(62) });
// The MCP preview accepts only the evidence needed to suggest a project and start.
export const previewFields = { userId: id, rows: z.array(line.strict()).min(1).max(62) };
const pref = (user: User) => "report-workers:" + user.id;
export async function reportWorkerIds(user: User): Promise<unknown> {
  return JSON.parse((await storage.getAppSetting(pref(user))) ?? "null");
}
const invoice = preview.extend({
  reference: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n]+$/),
  rows: z
    .array(
      line.extend({
        projectId: id,
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        source: z.enum(["invoice", "crew", "adjusted"]),
      }),
    )
    .min(1)
    .max(62),
});

function range(rows: { date: string }[]) {
  const days = rows.map((r) => r.date).sort();
  if (Date.parse(days[days.length - 1]) - Date.parse(days[0]) > 62 * 86400000)
    throw new ReportError("Import up to two months at a time.");
  return payrollDateRange(days[0], days[days.length - 1]);
}
const inactive = "Choose an active tracking-only subcontractor.";
const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
function minuteOfDay(time: Date) {
  const { hour, minute } = easternParts(time);
  return hour * 60 + minute;
}

export async function suggest({ userId, rows }: z.infer<typeof preview>) {
  const people = await storage.getAllUsers();
  if (
    !people.some((p) => p.id === userId && p.employmentType === "subcontractor")
  )
    throw new ReportError(inactive);
  const crew = new Map(
    people
      .filter(
        (p) =>
          p.employmentType === "employee" &&
          /^(julian|jules|mike|michael)\b/i.test(p.displayName || p.username),
      )
      .map((p) => [p.id, p.displayName || p.username]),
  );
  const jobs = await projectDirectory(false);
  const { start, end } = range(rows);
  const entries = await db
    .select({
      worker: timeEntries.userId,
      project: timeEntries.projectId,
      time: timeEntries.clockInTime,
      out: timeEntries.clockOutTime,
    })
    .from(timeEntries)
    .where(
      and(
        gte(timeEntries.clockInTime, start),
        lte(timeEntries.clockInTime, end),
      ),
    )
    .orderBy(timeEntries.clockInTime);
  return rows.map((row) => {
    const day = entries.filter((e) => getPayrollDateKey(e.time) === row.date);
    const shifts = day.filter(
      (e) => crew.has(e.worker) && e.out && e.out > e.time && e.project,
    );
    const named = row.project?.trim().toLowerCase();
    const matches = named
      ? jobs.filter((p) =>
          [p.name, p.clientName, p.address].some(
            (n) => n?.trim().toLowerCase() === named,
          ),
        )
      : [];
    const sites = [...new Set(shifts.map((e) => e.project))];
    const projectId = named
      ? matches.length === 1
        ? matches[0].id
        : null
      : sites.length === 1 && jobs.some((p) => p.id === sites[0])
        ? sites[0]
        : null;
    const first = new Map<string, number>();
    for (const e of shifts) {
      if (projectId && projectId !== e.project) continue;
      if (!first.has(e.worker)) first.set(e.worker, minuteOfDay(e.time));
    }
    const starts = [...first.values()].sort((a, b) => a - b);
    const mid = Math.floor(starts.length / 2);
    const estimate = starts.length
      ? Math.round(
          (starts[mid] + starts[Math.floor((starts.length - 1) / 2)]) / 2,
        )
      : null;
    return {
      projectId,
      start: estimate == null ? null : clock(estimate),
      basis: [...first]
        .map(([worker, m]) => crew.get(worker) + " " + clock(m))
        .join(" · "),
      conflict: day.some((e) => e.worker === userId),
    };
  });
}

async function record(actor: User, input: z.infer<typeof invoice>) {
  const { userId, reference, rows } = input;
  const { start, end } = range(rows);
  const jobs = new Map((await projectDirectory(false)).map((p) => [p.id, p]));
  const values = rows
    .map((row) => {
      const project = jobs.get(row.projectId);
      if (!project?.coreProjectId)
        throw new ReportError("Choose a linked, active project on each line.");
      const clockInTime = easternDateTime(row.date, row.start);
      const clockOutTime = new Date(+clockInTime + row.minutes * 60000);
      const wall = minuteOfDay(clockInTime);
      if (
        clock(wall) !== row.start ||
        getPayrollDateKey(clockOutTime) !== row.date ||
        minuteOfDay(clockOutTime) !== wall + row.minutes ||
        +clockOutTime > Date.now()
      )
        throw new ReportError(
          "Check the start and duration on " +
            row.date +
            ". Use completed, same-day shifts in Eastern time.",
        );
      const label =
        row.source === "invoice"
          ? "Times on invoice"
          : row.source === "crew"
            ? "Estimated from crew"
            : "Estimated by admin";
      return {
        userId,
        projectId: project.id,
        locationType: "on-site",
        clockInTime,
        clockOutTime,
        breakMinutes: 0,
        isManual: true,
        address: project.address,
        notes: `[Invoice · ${label}] ${reference} · ${row.minutes} invoiced minutes`,
      };
    })
    .sort((a, b) => +a.clockInTime - +b.clockInTime);
  for (let i = 1; i < values.length; i++)
    if (values[i].clockInTime < values[i - 1].clockOutTime)
      throw new ReportError(
        "Two invoice lines overlap. Adjust their start times or remove the duplicate.",
      );
  await db.transaction(async (tx) => {
    const [worker] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (
      !worker?.isActive ||
      worker.employmentType !== "subcontractor" ||
      worker.loginEnabled ||
      worker.coreUserId
    )
      throw new ReportError(inactive);
    const key =
      "subcontractor-invoice:" +
      JSON.stringify([userId, reference.toLowerCase().replace(/\s+/g, " ")]);
    const claim = await tx
      .insert(appSettings)
      .values({
        key,
        value: JSON.stringify({ actor: actor.id, reference, rows }),
      })
      .onConflictDoNothing()
      .returning({ key: appSettings.key });
    if (!claim.length)
      throw new ReportError(
        "This invoice has already been imported for this subcontractor.",
      );
    const existing = await tx
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.userId, userId),
          lte(timeEntries.clockInTime, end),
          or(
            isNull(timeEntries.clockOutTime),
            gte(timeEntries.clockOutTime, start),
          ),
        ),
      );
    for (const value of values) {
      const day = getPayrollDateKey(value.clockInTime);
      if (
        existing.some(
          (e) =>
            getPayrollDateKey(e.clockInTime) === day ||
            (e.clockInTime < value.clockOutTime &&
              (!e.clockOutTime || e.clockOutTime > value.clockInTime)),
        )
      )
        throw new ReportError(
          "Time already recorded for " +
            day +
            ". Check that day before importing. Nothing was saved.",
        );
    }
    const created = await tx.insert(timeEntries).values(values).returning();
    for (const entry of created)
      await enqueueTimeChange(
        tx,
        actor,
        "created",
        null,
        entry,
        "subcontractor_invoice",
      );
  });
  triggerTimeChangeAuditDelivery();
  return { count: values.length };
}

export function registerReportTools(
  app: Express,
  getUser: (req: Request) => Promise<User | null | undefined>,
) {
  const handle =
    (admin: boolean, action: (body: unknown, user: User) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        const user = await getUser(req);
        if (
          !user ||
          (admin ? user.role !== "admin" : !canAdjustTimes(user.role))
        )
          return res.status(403).json({ message: "Report access required." });
        return res.json(await action(req.body, user));
      } catch (error) {
        if (error instanceof z.ZodError)
          return res.status(400).json({ message: error.issues[0].message });
        if (error instanceof ReportError)
          return res.status(409).json({ message: error.message });
        return res
          .status(500)
          .json({
            message: "Unable to process this report request. Please try again.",
          });
      }
    };
  // @mcp timeclock_my_report_workers
  app.get(
    "/api/report-workers",
    handle(false, async (_, user) => ({
      ids: await reportWorkerIds(user),
    })),
  );
  app.put(
    "/api/report-workers",
    handle(false, async (body, user) => {
      const { ids } = z.object({ ids: z.array(id).max(200) }).parse(body);
      const active = new Set((await storage.getAllUsers()).map((w) => w.id));
      if (ids.some((worker) => !active.has(worker)))
        throw new ReportError("Choose active workers only.");
      await storage.setAppSetting(
        pref(user),
        JSON.stringify([...new Set(ids)]),
      );
      return { ids };
    }),
  );
  // @mcp timeclock_preview_invoice_hours
  app.post(
    "/api/admin/invoice-hours/preview",
    handle(true, async (body) => suggest(preview.parse(body))),
  );
  app.post(
    "/api/admin/invoice-hours",
    handle(true, async (body, user) => record(user, invoice.parse(body))),
  );
}
