import crypto from "node:crypto";
import { z } from "zod";
import { storage } from "./storage";
import { userRoleSchema } from "@shared/schema/timeclock";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";

const optionalText = z.string().trim().max(200).nullable().optional();
const rate = z.number().finite().min(0).max(10000).nullable().optional();
const endDate = z.string().refine(value => {
  try { return /^\d{4}-\d{2}-\d{2}$/.test(value) && getPayrollDateKey(value) === value; } catch { return false; }
}, "Invalid end date").nullable().optional();
export const workerCreateFields = {
  employmentType: z.enum(["employee", "subcontractor"]).default("employee"),
  loginEnabled: z.boolean().optional(),
  username: z.string().trim().min(1).optional(),
  email: z.string().trim().email().nullable().optional(),
  displayName: z.string().trim().min(1).max(200),
  role: userRoleSchema.nullable().optional(),
  initialPassword: z.string().min(6).max(200).optional(),
  password: z.string().min(6).max(200).optional(),
  vendorCompany: optionalText, hourlyRate: rate, endDate,
};
export const workerUpdateFields = {
  employmentType: z.enum(["employee", "subcontractor"]).optional(),
  loginEnabled: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().email().nullable().optional(),
  role: userRoleSchema.nullable().optional(),
  hourlyRate: rate, vendorCompany: optionalText, endDate,
  initialPassword: z.string().min(6).max(200).optional(),
  password: z.string().min(6).max(200).optional(),
  driveTimeAllowance: z.number().int().min(0).max(240).optional(),
  remindersMutedUntil: z.coerce.date().nullable().optional(),
  followUpReminders: z.boolean().optional().describe("Opt an employee into at most one clock-in and one clock-out reminder per weekday, subject to notification settings."),
};

/**
 * The bots' create_user / update_user fields (audit A-TCK-17): no password, initialPassword or role, so a bot
 * token cannot make an admin or reset a password. People and passwords are ProTech OS's (D-07).
 */
const { password: _cp, initialPassword: _ci, role: _cr, ...mcpCreate } = workerCreateFields;
const { password: _up, initialPassword: _ui, role: _ur, ...mcpUpdate } = workerUpdateFields;
export const mcpWorkerCreateFields = mcpCreate;
// JSON Schema has no Date: bots send an ISO time, which updateWorker turns into a date.
export const mcpWorkerUpdateFields = { ...mcpUpdate, remindersMutedUntil: z.string().datetime({ offset: true }).nullable().optional() };

export async function createWorker(input: unknown) {
  const data = z.object(workerCreateFields).parse(input);
  const subcontractor = data.employmentType === "subcontractor";
  if (subcontractor && (data.loginEnabled === true || data.role || data.password || data.initialPassword)) {
    throw new Error("Subcontractors are tracking-only: no login, permission role, or password");
  }
  const email = data.email?.toLowerCase() || (subcontractor ? null :
    data.username?.includes("@") ? data.username.toLowerCase() : data.username ? `${data.username.toLowerCase()}@protechaudiovideo.com` : null);
  if (email && await storage.getUserByEmail(email)) throw new Error("Email already exists");
  const username = subcontractor ? `worker-${crypto.randomUUID()}` : email?.split("@")[0];
  if (!username) throw new Error("Employee email or username is required");
  if (await storage.getUserByUsername(username)) throw new Error("Username already exists");
  // ProTech OS: employees sign in with ProTech OS (the row links to that person by email, protech-auth.ts),
  // so no password is set or stored here (D-07).
  if (data.initialPassword || data.password) throw new Error("Passwords are managed in ProTech OS (Admin \u2192 Users).");
  const [firstName, ...rest] = data.displayName.split(/\s+/);
  return storage.createUser({
    username, email, firstName, lastName: rest.join(" ") || firstName,
    displayName: data.displayName, role: subcontractor ? null : data.role || "technician",
    employmentType: data.employmentType, loginEnabled: subcontractor ? false : data.loginEnabled ?? true,
    password: null,
    vendorCompany: data.vendorCompany || null, endDate: data.endDate || null, hourlyRate: data.hourlyRate ?? null,
    driveTimeAllowance: subcontractor ? 0 : 45,
    followUpReminders: false,
    ...(subcontractor ? { notifyReminders: false, notifyCalendarDigest: false } : {}),
  });
}

export async function updateWorker(id: string, input: unknown) {
  const data = z.object(workerUpdateFields).parse(input);
  const current = await storage.getUser(id);
  if (!current) throw new Error("User not found");
  if (data.employmentType && data.employmentType !== current.employmentType) {
    throw new Error("Employment type cannot be changed on an existing worker. Create a separate worker to preserve payroll history.");
  }
  if (current.employmentType === "subcontractor" &&
      (data.loginEnabled === true || data.role || data.password || data.initialPassword || data.followUpReminders)) {
    throw new Error("Subcontractors cannot have login credentials, permission roles, or employee reminders");
  }
  if (current.employmentType === "employee" && data.role === null) throw new Error("Employees require a permission role");
  if (current.employmentType === "employee" && data.email === null) throw new Error("Employees require an email");
  if (data.email) {
    data.email = data.email.toLowerCase();
    const existing = await storage.getUserByEmail(data.email);
    if (existing && existing.id !== id) throw new Error("Email already exists");
  }
  const { initialPassword, password, ...updates } = data;
  if (initialPassword || password) throw new Error("Passwords are managed in ProTech OS (Admin \u2192 Users).");
  return (await storage.updateUser(id, updates))!;
}
