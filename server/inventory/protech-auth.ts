// ProTech OS sign-in for the Inventory app (D-07). The app's code reads a user object with an id, name,
// email and role; here that is the ProTech OS person, with the role taken from their Inventory level:
// manage → admin, edit → technician, view → viewer (the app's three roles).
import type { Request } from "express4";
import { asc, eq } from "drizzle-orm";
import { users as coreUsers } from "@shared/schema";
import type { User } from "@shared/schema/inventory";
import type { Principal } from "../access/permissions";
import { loadPrincipal } from "../access/permissions";
import { getDb } from "../db";

export type InventoryRole = "admin" | "technician" | "viewer";

export function roleFor(level: string | undefined): InventoryRole {
  return level === "manage" ? "admin" : level === "edit" ? "technician" : "viewer";
}

function asUser(p: Pick<Principal, "userId" | "name" | "email" | "access">, isDisabled = false): User {
  return {
    id: p.userId,
    name: p.name,
    email: p.email,
    role: roleFor(p.access.inventory),
    isDisabled,
    passwordHash: "",
    createdAt: new Date(0),
    lastLoginAt: null,
    resetToken: null,
    resetTokenExpiry: null,
  } as User;
}

export function inventoryUser(req: Request): User | null {
  const p = (req as unknown as { principal?: Principal }).principal;
  return p ? asUser(p) : null;
}

/** A ProTech OS user as the app sees them (for names on the activity log and SMS lookups). */
export async function protechUser(id: string): Promise<User | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const p = await loadPrincipal(getDb(), id);
  return p ? asUser(p) : undefined;
}

export async function protechUsers(): Promise<User[]> {
  const db = getDb();
  const rows = await db.select({ id: coreUsers.id, isActive: coreUsers.isActive }).from(coreUsers).orderBy(asc(coreUsers.name));
  const out: User[] = [];
  for (const r of rows) {
    const p = await loadPrincipal(db, r.id);
    if (p) out.push(asUser(p, !r.isActive));
  }
  return out;
}

export async function protechUserByEmail(email: string): Promise<User | undefined> {
  const [row] = await getDb().select({ id: coreUsers.id }).from(coreUsers).where(eq(coreUsers.email, email.toLowerCase()));
  return row ? protechUser(row.id) : undefined;
}
