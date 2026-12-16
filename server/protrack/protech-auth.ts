// ProTech OS sign-in for ProTrack (D-07). The app keeps its own `users` rows because they carry the email-scan
// settings and the Gmail connection, and packages, labels, photos and audit rows point at them. A row is linked
// to the ProTech OS person who signs in (users.core_user_id): on first use by matching the ProTech OS email to a
// row copied from the Replit app, or by adding a new row.
//
// Roles: the app's role on each request comes from the ProTech OS ProTrack level, so ProTech OS roles decide:
//   - manage → admin (Gmail, scan schedule, notification and photo settings, audit log)
//   - edit   → technician (add, edit, photograph, process, label, delete packages and sync)
//   - view   → technician who can only look: the bridge (index.ts) lets only GET requests through.
import { eq, isNull, and, sql } from "drizzle-orm";
import { users as coreUsers } from "@shared/schema";
import { users, type User } from "@shared/schema/protrack";
import type { Principal } from "../access/permissions";
import { loadPrincipal } from "../access/permissions";
import { db } from "./db";

export type ProtrackRole = "admin" | "technician";

export function roleFor(level: string | undefined): ProtrackRole {
  return level === "manage" ? "admin" : "technician";
}

function splitName(name: string) {
  const [firstName, ...rest] = name.trim().split(/\s+/);
  return { firstName: firstName || name, lastName: rest.join(" ") || null };
}

/** The ProTrack user row for a ProTech OS person: linked, then matched by email, then created. */
export async function protrackUserFor(p: Pick<Principal, "userId" | "name" | "email" | "access">): Promise<User> {
  const role = roleFor(p.access.protrack);
  const [linked] = await db.select().from(users).where(eq(users.coreUserId, p.userId));
  if (linked) {
    if (linked.role !== role) {
      const [updated] = await db.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, linked.id)).returning();
      return updated ?? linked;
    }
    return linked;
  }
  const email = p.email.toLowerCase();
  const [byEmail] = await db.select().from(users).where(and(sql`lower(${users.email}) = ${email}`, isNull(users.coreUserId)));
  if (byEmail) {
    const [updated] = await db.update(users).set({ coreUserId: p.userId, role, updatedAt: new Date() })
      .where(and(eq(users.id, byEmail.id), isNull(users.coreUserId))).returning();
    if (updated) return updated;
  }
  const { firstName, lastName } = splitName(p.name);
  const [created] = await db.insert(users).values({ coreUserId: p.userId, email, firstName, lastName, role })
    .onConflictDoNothing().returning();
  if (created) return created;
  const [again] = await db.select().from(users).where(eq(users.coreUserId, p.userId));
  if (!again) throw new Error("Could not set up the ProTrack user for this person");
  return again;
}

/** ProTech OS people who get ProTrack notifications: everyone active with any ProTrack access (the app's Slack
 *  channels were team channels, D-16). */
export async function protrackRecipientIds(): Promise<string[]> {
  const people = await db.select({ id: coreUsers.id }).from(coreUsers).where(eq(coreUsers.isActive, true));
  const ids: string[] = [];
  for (const person of people) {
    const p = await loadPrincipal(db, person.id);
    if (p && (p.access.protrack ?? "none") !== "none") ids.push(p.userId);
  }
  return ids;
}

/** Whether the ProTech OS person behind a ProTrack user row still has ProTrack manage (the app's admin). */
export async function isProtrackAdmin(protrackUserId: string): Promise<boolean> {
  const [row] = await db.select({ coreUserId: users.coreUserId }).from(users).where(eq(users.id, protrackUserId));
  if (!row?.coreUserId) return false;
  const p = await loadPrincipal(db, row.coreUserId);
  return p?.access.protrack === "manage";
}
