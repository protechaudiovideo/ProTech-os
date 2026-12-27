import { type WorkType, withWorkType, workType } from "@shared/timeclock/work-type";
import crypto from "node:crypto";
import { runs } from "./pay-run-store";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { and, desc, eq, isNull, isNotNull, lte, gte } from "drizzle-orm";
import { createWorker, updateWorker } from "./worker-management";
import { signingSecret } from "./signing";
import { db } from "./db";
import { projectDirectory, saveManualProject, selectableProject } from "./project-directory";
import { storage } from "./storage";
import { managerClockInRequestError } from "./manager-clock-in";
import {
  mcpAuditEvents,
  mcpIdempotencyRecords,
  mcpServiceAccounts,
  timeEntries,
  clockInRequests,
  clockOutRequests,
  type InsertTimeEntry,
  type User,
  type Project,
  type TimeEntry,
  type McpServiceAccount,
} from "@shared/schema/timeclock";
import { computeDriveExclusionsForUser } from "@shared/timeclock/drive-time";
import { computeCurrentWeeklyBillableMinutes, getNewYorkWeekRange } from "@shared/timeclock/weekly-hours";
import {
  auditedCreateTimeEntry,
  auditedUpdateTimeEntry,
  auditedDeleteTimeEntry,
} from "./time-change-audit";

const GROKBOT_ACTOR = {
  id: "grokbot",
  username: "grokbot",
  displayName: "GrokBot",
  role: "admin",
};

export type SafeUser = Omit<User, "password">;
export const safeUser = ({ password: _password, ...user }: User): SafeUser => user;

export function hashMcpToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createMcpToken(): { token: string; prefix: string; hash: string } {
  const token = `ttmcp_${crypto.randomBytes(32).toString("base64url")}`;
  return { token, prefix: token.slice(0, 12), hash: hashMcpToken(token) };
}

export function redactForMcp(value: unknown): unknown {
  const blocked = new Set([
    "password", "initialPassword", "accessToken", "refreshToken", "tokenHash",
    "latitude", "longitude", "confirmationToken", "accountDetails",
  ]);
  // ProTech OS: dates stay dates (ISO strings) instead of turning into {} (audit A-TCK-04).
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map(redactForMcp);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !blocked.has(key))
      .map(([key, child]) => [key, redactForMcp(child)]));
  }
  return value;
}

export async function createMcpAccount(name: string, createdBy: string, expiresAt?: Date, scopes: string[] = ["admin:read", "admin:write"]) {
  const generated = createMcpToken();
  const [account] = await db.insert(mcpServiceAccounts).values({
    name, createdBy, tokenPrefix: generated.prefix, tokenHash: generated.hash, expiresAt: expiresAt || null, scopes,
  }).returning();
  return { account: redactForMcp(account) as Omit<McpServiceAccount, "tokenHash">, token: generated.token };
}

export async function listMcpAccounts(): Promise<Omit<McpServiceAccount, "tokenHash">[]> {
  const accounts = await db.select().from(mcpServiceAccounts).orderBy(desc(mcpServiceAccounts.createdAt));
  return accounts.map(({ tokenHash: _tokenHash, ...account }) => account);
}

export async function authenticateMcpToken(token: string): Promise<McpServiceAccount | null> {
  if (!token || token.length < 20) return null;
  const [account] = await db.select().from(mcpServiceAccounts).where(eq(mcpServiceAccounts.tokenHash, hashMcpToken(token)));
  if (!account || account.revokedAt || (account.expiresAt && account.expiresAt <= new Date())) return null;
  await db.update(mcpServiceAccounts).set({ lastUsedAt: new Date() }).where(eq(mcpServiceAccounts.id, account.id));
  return account;
}

export async function revokeMcpAccount(id: string): Promise<boolean> {
  const [account] = await db.update(mcpServiceAccounts).set({ revokedAt: new Date() })
    .where(and(eq(mcpServiceAccounts.id, id), isNull(mcpServiceAccounts.revokedAt))).returning();
  return !!account;
}

export async function recordMcpAudit(event: {
  serviceAccountId?: string; toolName: string; action: string; targetType?: string; targetId?: string;
  reason?: string; input?: unknown; beforeData?: unknown; afterData?: unknown; outcome: string; errorMessage?: string;
}) {
  const inputHash = event.input === undefined ? undefined : crypto.createHash("sha256")
    .update(JSON.stringify(event.input)).digest("hex");
  await db.insert(mcpAuditEvents).values({
    serviceAccountId: event.serviceAccountId || null, toolName: event.toolName, action: event.action,
    targetType: event.targetType || null, targetId: event.targetId || null, reason: event.reason || null,
    inputHash: inputHash || null,
    beforeData: redactForMcp(event.beforeData) as any,
    afterData: redactForMcp(event.afterData) as any,
    outcome: event.outcome, errorMessage: event.errorMessage || null,
  });
}

export async function listMcpAudits(limit = 100) {
  const events = await db.select().from(mcpAuditEvents).orderBy(desc(mcpAuditEvents.createdAt)).limit(Math.min(500, Math.max(1, limit)));
  return redactForMcp(events);
}

export async function getIdempotentResult(serviceAccountId: string, key: string, inputHash: string) {
  const [record] = await db.select().from(mcpIdempotencyRecords).where(and(
    eq(mcpIdempotencyRecords.serviceAccountId, serviceAccountId),
    eq(mcpIdempotencyRecords.idempotencyKey, key),
  ));
  if (!record) return null;
  if (record.inputHash !== inputHash) throw new Error("Idempotency key was already used with different input");
  return record.result;
}

export async function claimIdempotentOperation(serviceAccountId: string, key: string, inputHash: string) {
  const pending = { __mcpPending: true, startedAt: new Date().toISOString() };
  const inserted = await db.insert(mcpIdempotencyRecords).values({
    serviceAccountId, idempotencyKey: key, inputHash, result: pending,
  }).onConflictDoNothing().returning();
  if (inserted.length > 0) return { claimed: true as const };

  const existing = await getIdempotentResult(serviceAccountId, key, inputHash) as any;
  if (existing?.__mcpPending) {
    throw new Error("An operation with this idempotency key is already in progress");
  }
  return { claimed: false as const, result: existing };
}

export async function completeIdempotentOperation(serviceAccountId: string, key: string, inputHash: string, result: unknown) {
  await db.update(mcpIdempotencyRecords).set({ result: result as any }).where(and(
    eq(mcpIdempotencyRecords.serviceAccountId, serviceAccountId),
    eq(mcpIdempotencyRecords.idempotencyKey, key),
    eq(mcpIdempotencyRecords.inputHash, inputHash),
  ));
}

export async function releaseIdempotentOperation(serviceAccountId: string, key: string, inputHash: string) {
  await db.delete(mcpIdempotencyRecords).where(and(
    eq(mcpIdempotencyRecords.serviceAccountId, serviceAccountId),
    eq(mcpIdempotencyRecords.idempotencyKey, key),
    eq(mcpIdempotencyRecords.inputHash, inputHash),
  ));
}

export async function listUsers() { return (await storage.getAllUsers(true)).map(safeUser); }
export async function listActiveUsers() { return (await storage.getAllUsers(false)).map(safeUser); }
export async function getUserForAdmin(id: string) {
  const user = await storage.getUser(id);
  if (!user) throw new Error("User not found");
  return safeUser(user);
}
export async function createUserForAdmin(data: unknown) {
  return safeUser(await createWorker(data));
}
export async function updateUserForAdmin(id: string, data: unknown) {
  return safeUser(await updateWorker(id, data));
}
export async function listProjects() { return projectDirectory(true); }
export async function getProjectForAdmin(id: string) {
  const project = await storage.getProject(id);
  if (!project) throw new Error("Project not found");
  return project;
}
export async function getTimeEntryForAdmin(id: string) {
  const entry = await storage.getTimeEntry(id);
  if (!entry) throw new Error("Time entry not found");
  return entry;
}
export async function getApprovalSetting() {
  return { requireApproval: (await storage.getAppSetting("require_time_change_approval")) !== "false" };
}
export async function setUserActive(id: string, active: boolean) {
  const ok = active ? await storage.reactivateUser(id) : await storage.deleteUser(id);
  if (!ok) throw new Error("User not found");
  return { success: true };
}
export async function createProject(data: { name: string; clientName?: string | null; address?: string | null }) {
  return saveManualProject({ ...data, status: "active" });
}
export async function updateProject(id: string, data: { name?: string; clientName?: string | null; address?: string | null; status?: "active" | "archived" }) {
  const project = await saveManualProject(data, id);
  if (!project) throw new Error("Project not found");
  return project;
}
export async function setApprovalSetting(requireApproval: boolean) {
  await storage.setAppSetting("require_time_change_approval", String(requireApproval));
  return { requireApproval };
}
export async function listPaychecks() {
  return (await storage.getAllPaychecks()).map(({ user, createdByUser, ...paycheck }) => ({
    ...paycheck,
    user: user ? { id: user.id, displayName: user.displayName, username: user.username } : undefined,
    createdByUser: createdByUser ? { id: createdByUser.id, displayName: createdByUser.displayName } : undefined,
  }));
}

export async function listTimeEntries(start: Date, end: Date, userId?: string) {
  const entries = await storage.getAllTimeEntries(start, Math.ceil((end.getTime() - start.getTime()) / 86400000));
  return entries.filter((e) => (!userId || e.userId === userId) && new Date(e.clockInTime) >= start && new Date(e.clockInTime) < end)
    .map(({ latitude: _latitude, longitude: _longitude, user, ...entry }) => ({ ...entry, user: user ? safeUser(user) : undefined }));
}

export async function reviewWeek(weekStart?: Date) {
  const range = weekStart ? getNewYorkWeekRange(weekStart) : getNewYorkWeekRange();
  const entries = await listTimeEntries(range.start, range.end) as any[];
  const users = await storage.getAllUsers(true);
  const findings: Array<Record<string, unknown>> = [];
  const byUser = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byUser.get(entry.userId) || [];
    list.push(entry); byUser.set(entry.userId, list);
    const start = new Date(entry.clockInTime).getTime();
    const end = entry.clockOutTime ? new Date(entry.clockOutTime).getTime() : null;
    const duration = end === null ? null : Math.round((end - start) / 60000);
    if (!entry.clockOutTime) findings.push({ code: "open_shift", entryId: entry.id, userId: entry.userId });
    if (end !== null && end <= start) findings.push({ code: "invalid_time_range", entryId: entry.id, userId: entry.userId });
    if (duration !== null && ((entry.breakMinutes || 0) < 0 || (entry.breakMinutes || 0) > duration)) findings.push({ code: "invalid_break", entryId: entry.id, userId: entry.userId });
    if (["on-site", "service-call", "consultation"].includes(entry.locationType) && !entry.projectId)
      findings.push({ code: "missing_project", entryId: entry.id, userId: entry.userId });
    if (duration !== null && duration > 16 * 60) findings.push({ code: "unusual_duration", entryId: entry.id, userId: entry.userId, minutes: duration });
  }
  for (const [userId, userEntries] of Array.from(byUser.entries())) {
    const sorted = [...userEntries].sort((a, b) => new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime());
    for (let i = 0; i < sorted.length; i++) {
      const firstEnd = sorted[i].clockOutTime ? new Date(sorted[i].clockOutTime!).getTime() : Number.POSITIVE_INFINITY;
      for (let j = i + 1; j < sorted.length && new Date(sorted[j].clockInTime).getTime() < firstEnd; j++) {
        findings.push({ code: "overlap", entryId: sorted[j].id, relatedEntryId: sorted[i].id, userId });
      }
    }
    const user = users.find((u) => u.id === userId);
    const allowance = user?.driveTimeAllowance ?? 45;
    const closedEntries = userEntries.filter((entry) => entry.clockOutTime);
    const exclusions = computeDriveExclusionsForUser(closedEntries, allowance);
    const raw = closedEntries.reduce((sum: number, e) => sum + Math.max(0, Math.round((new Date(e.clockOutTime!).getTime() - new Date(e.clockInTime).getTime()) / 60000) - (e.breakMinutes || 0)), 0);
    const excluded = Array.from(exclusions.values()).reduce((sum: number, value: number) => sum + value, 0);
    const billable = computeCurrentWeeklyBillableMinutes(closedEntries, allowance, range.end);
    findings.push({ code: "weekly_summary", userId, rawMinutes: raw, driveExcludedMinutes: excluded, billableMinutes: billable });
  }
  return { timezone: "America/New_York", weekKey: range.weekKey, start: range.start, end: range.end, findings };
}

function validateEntryData(data: Partial<InsertTimeEntry>) {
  if (data.clockInTime && Number.isNaN(new Date(data.clockInTime).getTime())) throw new Error("Invalid clockInTime");
  if (data.clockOutTime && Number.isNaN(new Date(data.clockOutTime).getTime())) throw new Error("Invalid clockOutTime");
  if (data.clockInTime && data.clockOutTime && new Date(data.clockOutTime) <= new Date(data.clockInTime)) throw new Error("clockOutTime must be after clockInTime");
  if (data.breakMinutes !== undefined && data.breakMinutes !== null && (data.breakMinutes < 0 || data.breakMinutes > 1440)) throw new Error("breakMinutes must be between 0 and 1440");
  if (data.clockInTime && data.clockOutTime && data.breakMinutes && data.breakMinutes > (new Date(data.clockOutTime).getTime() - new Date(data.clockInTime).getTime()) / 60000) throw new Error("breakMinutes cannot exceed the entry duration");
  if (data.locationType && ["on-site", "service-call", "consultation"].includes(data.locationType) && !data.projectId) throw new Error("Project is required for this location type");
}

function validateNoOverlap(entries: TimeEntry[], data: { userId: string; clockInTime: Date; clockOutTime?: Date | null }, ignoreId?: string) {
  const start = new Date(data.clockInTime).getTime();
  const end = data.clockOutTime ? new Date(data.clockOutTime).getTime() : Number.POSITIVE_INFINITY;
  const overlap = entries.find((entry) => {
    if (entry.id === ignoreId) return false;
    const otherStart = new Date(entry.clockInTime).getTime();
    const otherEnd = entry.clockOutTime ? new Date(entry.clockOutTime).getTime() : Number.POSITIVE_INFINITY;
    return start < otherEnd && otherStart < end;
  });
  if (overlap) throw new Error(`Time entry overlaps existing entry ${overlap.id}`);
}

async function ensureOutsideFinalizedPayroll(userId: string, clockInTime: Date) {
  const paychecks = await storage.getPaychecksForUser(userId);
  const finalized = paychecks.find((paycheck) =>
    clockInTime >= new Date(paycheck.periodStart) && clockInTime <= new Date(paycheck.periodEnd));
  const date = getPayrollDateKey(clockInTime);
  const [approved] = await db.select({id:runs.id}).from(runs).where(and(eq(runs.userId,userId),
    isNotNull(runs.approvedAt), lte(runs.start,date), gte(runs.end,date))).limit(1);
  if (approved || finalized) throw new Error("This time entry falls within a finalized payroll period and cannot be changed through MCP");
}

export async function createTimeEntry(data: InsertTimeEntry, source = "mcp") {
  const user = await storage.getUser(data.userId); if (!user) throw new Error("User not found");
  if (!user.isActive) throw new Error("Worker is archived. Reactivate before adding time.");
  const project = data.projectId ? await selectableProject(data.projectId) : undefined;
  if (data.projectId && !project) throw new Error("Project not found");
  validateEntryData(data);
  await ensureOutsideFinalizedPayroll(data.userId, new Date(data.clockInTime));
  const existing = await db.select().from(timeEntries).where(eq(timeEntries.userId, data.userId));
  validateNoOverlap(existing, {
    userId: data.userId,
    clockInTime: new Date(data.clockInTime),
    clockOutTime: data.clockOutTime ? new Date(data.clockOutTime) : null,
  });
  return auditedCreateTimeEntry(GROKBOT_ACTOR, { ...data, isManual: true }, source);
}

export async function updateTimeEntry(id: string, data: Partial<InsertTimeEntry>, expectedSnapshot?: string, source = "mcp", type?: WorkType | null) {
  const current = await storage.getTimeEntry(id); if (!current) throw new Error("Time entry not found");
  const snapshot = JSON.stringify({ clockInTime: current.clockInTime, clockOutTime: current.clockOutTime, breakMinutes: current.breakMinutes, breakStartTime: current.breakStartTime, locationType: current.locationType, projectId: current.projectId, notes: current.notes, address: current.address });
  if (expectedSnapshot && expectedSnapshot !== snapshot) throw new Error("Time entry changed since it was read; refresh and retry");
  const patch = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as Partial<InsertTimeEntry>;
  if (type !== undefined) patch.notes = withWorkType(data.notes === undefined ? current.notes : data.notes, type) || null;
  else if (data.notes && !workType(data.notes) && workType(current.notes))
    patch.notes = withWorkType(data.notes, workType(current.notes));
  const merged = { ...current, ...patch };
  validateEntryData(merged);
  await ensureOutsideFinalizedPayroll(current.userId, new Date(current.clockInTime));
  await ensureOutsideFinalizedPayroll(current.userId, new Date(merged.clockInTime));
  if (merged.projectId && (merged.projectId !== current.projectId || merged.locationType !== current.locationType) && !await selectableProject(merged.projectId)) throw new Error("Project not found");
  const existing = await db.select().from(timeEntries).where(eq(timeEntries.userId, current.userId));
  validateNoOverlap(existing, {
    userId: current.userId,
    clockInTime: new Date(merged.clockInTime),
    clockOutTime: merged.clockOutTime ? new Date(merged.clockOutTime) : null,
  }, id);
  return auditedUpdateTimeEntry(GROKBOT_ACTOR, id, patch, source);
}

export async function getEntrySnapshot(id: string) {
  const entry = await storage.getTimeEntry(id); if (!entry) return null;
  return JSON.stringify({ clockInTime: entry.clockInTime, clockOutTime: entry.clockOutTime, breakMinutes: entry.breakMinutes, breakStartTime: entry.breakStartTime, locationType: entry.locationType, projectId: entry.projectId, notes: entry.notes, address: entry.address });
}

// ProTech OS: signed with Timeclock's own key (signing.ts) instead of SESSION_SECRET.
const confirmationSecret = () => signingSecret();

export async function previewDeleteTimeEntry(id: string) {
  const entry = await getTimeEntryForAdmin(id);
  const snapshot = await getEntrySnapshot(id);
  const payload = Buffer.from(JSON.stringify({
    action: "delete_time_entry",
    id,
    snapshot,
    expiresAt: Date.now() + 10 * 60_000,
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", await confirmationSecret()).update(payload).digest("base64url");
  return { entry, confirmationToken: `${payload}.${signature}`, expiresInSeconds: 600 };
}

export async function deleteTimeEntryConfirmed(id: string, confirmationToken: string) {
  const [payload, signature] = confirmationToken.split(".");
  if (!payload || !signature) throw new Error("Invalid confirmation token");
  const expected = crypto.createHmac("sha256", await confirmationSecret()).update(payload).digest("base64url");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) throw new Error("Invalid confirmation token");
  const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (decoded.action !== "delete_time_entry" || decoded.id !== id || decoded.expiresAt < Date.now()) throw new Error("Confirmation token is invalid or expired");
  const before = await getTimeEntryForAdmin(id);
  await ensureOutsideFinalizedPayroll(before.userId, new Date(before.clockInTime));
  if (await getEntrySnapshot(id) !== decoded.snapshot) {
    throw new Error("Time entry changed after preview; preview the deletion again");
  }
  const deleted = await auditedDeleteTimeEntry(GROKBOT_ACTOR, id, "mcp");
  if (!deleted) throw new Error("Time entry changed after preview; preview the deletion again");
  return { deleted: true, entry: before };
}

export async function getPendingRequests() {
  return { clockIn: await storage.getPendingClockInRequests(), clockOut: await storage.getPendingClockOutRequests() };
}

export async function processRequest(type: "clockIn" | "clockOut", id: string, approved: boolean, reason: string) {
  if (type === "clockIn") {
    const request = await storage.getClockInRequest(id); if (!request || request.status !== "pending") throw new Error("Pending clock-in request not found");
    if (!approved) {
      const [rejected] = await db.update(clockInRequests).set({ status: "rejected", rejectionReason: reason, reviewedAt: new Date(), reviewedBy: "grokbot" })
        .where(and(eq(clockInRequests.id, id), eq(clockInRequests.status, "pending"))).returning();
      if (!rejected) throw new Error("Request was already processed");
      return rejected;
    }
    const managerError = await managerClockInRequestError(
      request,
      userId => storage.getUser(userId),
      entryId => storage.getTimeEntry(entryId),
    );
    if (managerError) throw new Error(managerError);
    const [claimed] = await db.update(clockInRequests).set({ status: "processing" })
      .where(and(eq(clockInRequests.id, id), eq(clockInRequests.status, "pending"))).returning();
    if (!claimed) throw new Error("Request was already processed");
    try {
      const entry = request.timeEntryId
        ? await updateTimeEntry(request.timeEntryId, { clockInTime: request.requestedClockInTime }, await getEntrySnapshot(request.timeEntryId) || undefined, "mcp_approved_clock_in_request")
        : await createTimeEntry({ userId: request.userId, clockInTime: request.requestedClockInTime, clockOutTime: request.requestedClockOutTime, breakMinutes: request.breakMinutes || 0, locationType: request.locationType, projectId: request.projectId, notes: request.notes, address: request.address, latitude: request.latitude, longitude: request.longitude, isManual: true }, "mcp_approved_clock_in_request");
      await db.update(clockInRequests).set({ status: "approved", reviewedAt: new Date(), reviewedBy: "grokbot" })
        .where(and(eq(clockInRequests.id, id), eq(clockInRequests.status, "processing")));
      return { request, entry };
    } catch (error) {
      await db.update(clockInRequests).set({ status: "pending" })
        .where(and(eq(clockInRequests.id, id), eq(clockInRequests.status, "processing")));
      throw error;
    }
  }
  const request = await storage.getClockOutRequest(id); if (!request || request.status !== "pending") throw new Error("Pending clock-out request not found");
  if (!approved) {
    const [rejected] = await db.update(clockOutRequests).set({ status: "rejected", rejectionReason: reason, reviewedAt: new Date(), reviewedBy: "grokbot" })
      .where(and(eq(clockOutRequests.id, id), eq(clockOutRequests.status, "pending"))).returning();
    if (!rejected) throw new Error("Request was already processed");
    return rejected;
  }
  const [claimed] = await db.update(clockOutRequests).set({ status: "processing" })
    .where(and(eq(clockOutRequests.id, id), eq(clockOutRequests.status, "pending"))).returning();
  if (!claimed) throw new Error("Request was already processed");
  try {
    const entry = await updateTimeEntry(request.timeEntryId, { clockOutTime: request.requestedClockOutTime, address: request.address || undefined }, await getEntrySnapshot(request.timeEntryId) || undefined, "mcp_approved_clock_out_request");
    await db.update(clockOutRequests).set({ status: "approved", reviewedAt: new Date(), reviewedBy: "grokbot" })
      .where(and(eq(clockOutRequests.id, id), eq(clockOutRequests.status, "processing")));
    return { request, entry };
  } catch (error) {
    await db.update(clockOutRequests).set({ status: "pending" })
      .where(and(eq(clockOutRequests.id, id), eq(clockOutRequests.status, "processing")));
    throw error;
  }
}