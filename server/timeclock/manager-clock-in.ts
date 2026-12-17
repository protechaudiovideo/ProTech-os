import type { ClockInRequest, TimeEntry, User } from "@shared/schema/timeclock";

export const MANAGER_REMOTE_CLOCK_IN_MESSAGE = "Managers can only clock in to remote work";

export function managerClockInError(role: string | null, locationType: string): string | null {
  return role === "manager" && locationType !== "remote"
    ? MANAGER_REMOTE_CLOCK_IN_MESSAGE
    : null;
}

// Check the effective entry as well as the request: edits to an existing entry
// change its clock-in time, not its location, so a remote payload alone is insufficient.
export async function managerClockInRequestError(
  request: Pick<ClockInRequest, "userId" | "locationType" | "timeEntryId">,
  getUser: (id: string) => Promise<User | undefined>,
  getTimeEntry: (id: string) => Promise<TimeEntry | undefined>,
): Promise<string | null> {
  const requester = await getUser(request.userId);
  // A pending Record a Day request can outlive an archive. Only new entries
  // require an active worker. Corrections to an existing timesheet still work.
  if (!request.timeEntryId && !requester?.isActive) return "Reactivate the archived worker before adding time.";
  if (!requester || requester.role !== "manager") return null;

  const error = managerClockInError(requester.role, request.locationType);
  if (error) return error;
  if (!request.timeEntryId) return null;

  const entry = await getTimeEntry(request.timeEntryId);
  if (!entry || entry.userId !== requester.id) {
    return "Managers can only request changes to their own time entries";
  }
  return managerClockInError(requester.role, entry.locationType);
}