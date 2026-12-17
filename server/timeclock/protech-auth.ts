// ProTech OS sign-in for Timeclock (D-07). The app keeps its own `users` table of workers (employees and
// tracking-only subcontractors: rates, reminders, drive allowance, leave). An employee row is linked to the
// ProTech OS person who signs in (users.core_user_id); the link is made on first use, by matching the
// ProTech OS email to an existing worker (rows copied from the Replit app), or by adding a new worker.
//
// Roles (Q12, default for Ben): the app's permission role on each request comes from the ProTech OS
// Timeclock level, so ProTech OS roles decide who can do what:
//   - manage → admin: everyone's time, approvals, projects, workers, settings, payroll and Wise.
//   - edit / view → the worker's own Timeclock role: technician (own time and requests), or, when an admin
//     set it on the Timeclock Users page, manager (remote-only clock-in, TCK-012) or project_manager
//     (Reports and adjusting anyone's time, TCK-004). A stored "admin" without manage acts as a technician.
//   - view only reads: the bridge (index.ts) lets only GET requests through for view.
import { and, eq, isNull, sql } from "drizzle-orm";
import { roles as coreRoles, users as coreUsers } from "@shared/schema";
import { users, type User } from "@shared/schema/timeclock";
import type { Principal } from "../access/permissions";
import { loadPrincipal } from "../access/permissions";
import { db } from "./db";

export type TimeclockRole = "admin" | "technician" | "manager" | "project_manager";

export function effectiveRole(stored: string | null | undefined, level: string | undefined): TimeclockRole {
  if (level === "manage") return "admin";
  return stored === "manager" || stored === "project_manager" ? stored : "technician";
}

function splitName(name: string) {
  const [firstName, ...rest] = name.trim().split(/\s+/);
  return { firstName: firstName || name, lastName: rest.join(" ") || firstName || name };
}

async function uniqueUsername(base: string): Promise<string> {
  const clean = base.toLowerCase().replace(/[^a-z0-9._-]/g, "") || "worker";
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? clean : `${clean}${i + 1}`;
    const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.username, candidate));
    if (!taken) return candidate;
  }
}

/**
 * A new worker's Timeclock role: admin with manage; "project_manager" for the built-in Project Manager role (Timeclock
 * edit since D-34: Reports and anyone's time, no payroll, as in the app); otherwise technician.
 */
async function newWorkerRole(p: Pick<Principal, "access" | "roleId">): Promise<TimeclockRole> {
  if (p.access.timeclock === "manage") return "admin";
  const [role] = await db.select({ key: coreRoles.key, builtIn: coreRoles.isBuiltIn }).from(coreRoles).where(eq(coreRoles.id, p.roleId));
  return role?.key === "project_manager" && role.builtIn ? "project_manager" : "technician";
}

/** Read-only so even MCP report calls can check an existing worker without creating or linking one. */
export async function existingWorkerForPrincipal(p: Pick<Principal, "userId" | "email">): Promise<User | undefined> {
  const [linked] = await db.select().from(users).where(eq(users.coreUserId, p.userId));
  if (linked) return linked;
  const email = p.email.toLowerCase();
  const [byEmail] = await db.select().from(users).where(and(
    sql`lower(${users.email}) = ${email}`, eq(users.employmentType, "employee"), isNull(users.coreUserId),
  ));
  return byEmail;
}

/** The worker row for a ProTech OS person: linked, then matched by email, then created. */
export async function workerForPrincipal(p: Pick<Principal, "userId" | "name" | "email" | "access" | "roleId">): Promise<User> {
  const existing = await existingWorkerForPrincipal(p);
  if (existing?.coreUserId) return existing;
  const email = p.email.toLowerCase();
  if (existing) {
    const [updated] = await db.update(users).set({ coreUserId: p.userId, email }).where(and(eq(users.id, existing.id), isNull(users.coreUserId))).returning();
    if (updated) return updated;
  }
  const { firstName, lastName } = splitName(p.name);
  const [created] = await db.insert(users).values({
    username: await uniqueUsername(email.split("@")[0] ?? "worker"),
    email, firstName, lastName, displayName: p.name,
    role: await newWorkerRole(p),
    employmentType: "employee", loginEnabled: true, password: null, coreUserId: p.userId,
  }).onConflictDoNothing().returning();
  if (created) return created;
  const [again] = await db.select().from(users).where(eq(users.coreUserId, p.userId));
  if (!again) throw new Error("Could not set up the Timeclock worker for this person");
  return again;
}

/** The worker as the app's code sees the signed-in person: the role comes from the ProTech OS level. */
export function asSignedInUser(worker: User, p: Pick<Principal, "access">): User {
  return { ...worker, role: effectiveRole(worker.role, p.access.timeclock) };
}

/** Workers for every active ProTech OS person who can use Timeclock (edit or manage), so admins can set rates. */
export async function ensureWorkersForProtechUsers(): Promise<void> {
  const people = await db.select({ id: coreUsers.id }).from(coreUsers).where(eq(coreUsers.isActive, true));
  for (const person of people) {
    const p = await loadPrincipal(db, person.id);
    if (!p || (p.access.timeclock !== "edit" && p.access.timeclock !== "manage")) continue;
    await workerForPrincipal(p);
  }
}

/** ProTech OS people with Timeclock manage: the app's admins, who got its Slack channel posts (D-16). */
export async function timeclockManagerIds(): Promise<string[]> {
  const people = await db.select({ id: coreUsers.id }).from(coreUsers).where(eq(coreUsers.isActive, true));
  const ids: string[] = [];
  for (const person of people) {
    const p = await loadPrincipal(db, person.id);
    if (p?.access.timeclock === "manage") ids.push(p.userId);
  }
  return ids;
}

/** The ProTech OS person linked to a worker, if any (subcontractors have none). */
export async function coreUserIdForWorker(workerId: string): Promise<string | null> {
  const [row] = await db.select({ coreUserId: users.coreUserId }).from(users).where(eq(users.id, workerId));
  return row?.coreUserId ?? null;
}
