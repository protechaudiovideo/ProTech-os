// ProTech OS sign-in replaces the Replit app's own login and user table (D-07). These keep the names the
// route files use. `isAuthenticated` turns the ProTech OS principal into the user object the app expects,
// with its role taken from the person's Projects level: manage → admin, edit → manager, view → user (and the
// bridge in ./index.ts lets view-only people read but not write).
import type { NextFunction, Request, Response } from "express4";
import type { Principal } from "../../access/permissions";
import { desc } from "drizzle-orm";
import { adminAuditLogs } from "@shared/schema/projects";

type InsertAdminAuditLog = typeof adminAuditLogs.$inferInsert;
import { db } from "../db";

export type ProjectsRole = "admin" | "manager" | "user";

export function roleFor(level: string | undefined): ProjectsRole {
  return level === "manage" ? "admin" : level === "edit" ? "manager" : "user";
}

export function projectsUser(req: Request) {
  const p = (req as unknown as { principal?: Principal }).principal;
  if (!p) return null;
  const [firstName, ...rest] = p.name.split(" ");
  return {
    id: p.userId,
    email: p.email,
    firstName: firstName ?? p.name,
    lastName: rest.join(" "),
    role: roleFor(p.access.projects),
    status: "active" as const,
  };
}

export const isAuthenticated = (req: Request, res: Response, next: NextFunction) => {
  const user = projectsUser(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  (req as any).user = user;
  next();
};

export const requireRole = (roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
  const role = ((req as any).user?.role as string | undefined)?.toLowerCase();
  if (!role || !roles.map((r) => r.toLowerCase()).includes(role)) return res.status(403).json({ message: "Access denied" });
  next();
};

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  if (((req as any).user?.role as string | undefined)?.toLowerCase() !== "admin") {
    return res.status(403).json({ message: "Access denied. Admin privileges required." });
  }
  next();
};

const managedByProTechOS = () => {
  throw new Error("Users are managed in ProTech OS (Admin → Users).");
};

/** The audit-log part of the app's auth storage. Users themselves live in ProTech OS. */
export const authStorage = {
  async createAuditLog(log: InsertAdminAuditLog) {
    const [row] = await db.insert(adminAuditLogs).values(log).returning();
    return row;
  },
  async getAuditLogs(limit = 100, offset = 0) {
    return db.select().from(adminAuditLogs).orderBy(desc(adminAuditLogs.createdAt)).limit(limit).offset(offset);
  },
  getUser: managedByProTechOS,
  getAllUsers: managedByProTechOS,
  getActiveAdminCount: managedByProTechOS,
  updateUserRole: managedByProTechOS,
  updateUserStatus: managedByProTechOS,
  deleteUser: managedByProTechOS,
};
