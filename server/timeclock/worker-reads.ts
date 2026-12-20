import { storage } from "./storage";

/** Same review window and per-kind cap for the Requests page and the caller's MCP tools. */
export async function recentDecisions(userId: string) {
  const since = Date.now() - 30 * 86_400_000;
  const decided = (r: { status: string; reviewedAt: Date | null }) =>
    (r.status === "approved" || r.status === "rejected") && !!r.reviewedAt && new Date(r.reviewedAt).getTime() >= since;
  const clockIn = (await storage.getClockInRequestsForUser(userId)).filter(decided).slice(0, 20);
  const clockOut = (await storage.getClockOutRequestsForUser(userId)).filter(decided).slice(0, 20);
  return { clockIn, clockOut };
}
