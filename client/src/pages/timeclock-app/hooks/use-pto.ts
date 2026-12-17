import { useMutation, useQuery } from "@tanstack/react-query";
import { LEAVE_DAY_HOURS, LEAVE_DAY_MINUTES } from "@shared/timeclock/leave";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";

export type LeaveType = "pto" | "sick";
export const leaveLabel = (type?: LeaveType) => type === "sick" ? "Sick leave" : "PTO";

export interface PtoBalance {
  userId: string;
  displayName: string;
  allowedMinutes: number;
  approvedMinutes: number;
  pendingMinutes: number;
  remainingMinutes: number;
}

export interface PtoRequest {
  id: string;
  userId: string;
  date: string;
  minutes: number;
  notes: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  reviewNote: string | null;
  createdAt: string;
  leaveType: LeaveType;
  sourceEventId?: string | null;
}

export interface PtoData {
  year: number;
  balances: PtoBalance[];
  sickBalances: PtoBalance[];
  requests: PtoRequest[];
}

export const easternToday = () => getPayrollDateKey(new Date());

export const ptoHours = (minutes: number) => (minutes / 60).toLocaleString("en-US", { maximumFractionDigits: 2 });
// Retain precision for historical partial days.
export const ptoDays = (minutes: number, maximumFractionDigits = 2) => (minutes / LEAVE_DAY_MINUTES).toLocaleString("en-US", { maximumFractionDigits });
export const ptoDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric",
});

async function ptoApi(method: string, url: string, data?: unknown) {
  try {
    return await apiRequest(method, url, data);
  } catch (error) {
    if (error instanceof Error) {
      const jsonStart = error.message.indexOf("{");
      if (jsonStart >= 0) {
        try {
          const body = JSON.parse(error.message.slice(jsonStart));
          if (typeof body.message === "string") throw new Error(body.message);
        } catch (parsedError) {
          if (parsedError instanceof Error && !(parsedError instanceof SyntaxError)) throw parsedError;
        }
      }
    }
    throw error;
  }
}

export function usePto(year: number, enabled = true) {
  return useQuery<PtoData>({
    queryKey: ["/api/pto", year],
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => (await ptoApi("GET", `/api/pto?year=${year}`)).json(),
  });
}

async function refreshPto() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["/api/pto"] }),
    queryClient.invalidateQueries({ queryKey: ["/api/calendar/leave"] }),
    queryClient.invalidateQueries({ queryKey: ["/api/admin/paychecks"] }),
    queryClient.invalidateQueries({ queryKey: ["/api/admin/paychecks/calculate"] }),
  ]);
}

export function useRecordLeave() {
  return useMutation({
    mutationFn: (data: { userId: string; leaveType: LeaveType; date: string; hours: number; notes?: string }) => ptoApi("POST", "/api/leave", data),
    onSuccess: refreshPto,
  });
}

type LeaveSubmission = { leaveType: "pto"; dates: string[]; notes?: string } | { leaveType: "sick"; date: string };
export function useRequestLeave() {
  return useMutation({
    mutationFn: (data: LeaveSubmission) =>
      ptoApi("POST", "/api/leave/requests", { ...data, hours: LEAVE_DAY_HOURS }),
    onSuccess: refreshPto,
  });
}

export function useReviewPto() {
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string; status: "approved" | "rejected" | "cancelled"; reviewNote?: string }) =>
      ptoApi("PATCH", `/api/pto/${encodeURIComponent(id)}`, data),
    onSuccess: refreshPto,
  });
}

export function usePtoAllowance() {
  return useMutation({
    mutationFn: (data: { userId: string; year: number; hours: number; leaveType: LeaveType; alsoSetNextYear?: boolean }) => ptoApi("PUT", "/api/pto/allowances", data),
    onSuccess: refreshPto,
  });
}
