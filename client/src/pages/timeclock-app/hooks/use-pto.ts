import { useMutation, useQuery } from "@tanstack/react-query";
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

export function easternToday() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (name: string) => parts.find(p => p.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export const ptoHours = (minutes: number) => (minutes / 60).toLocaleString("en-US", { maximumFractionDigits: 2 });
/** Display equivalent only; leave is always recorded with explicit hours. */
export const ptoDays = (minutes: number, maximumFractionDigits = 2) => (minutes / 480).toLocaleString("en-US", { maximumFractionDigits });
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

export function usePto(year: number) {
  return useQuery<PtoData>({
    queryKey: ["/api/pto", year],
    queryFn: async () => (await ptoApi("GET", `/api/pto?year=${year}`)).json(),
  });
}

async function refreshPto() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["/api/pto"] }),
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

/** Self-scoped leave; the server always creates a pending request. */
export function useRequestLeave() {
  return useMutation({
    mutationFn: (data: { leaveType: LeaveType; date: string; hours: number; notes?: string }) =>
      ptoApi("POST", "/api/leave/requests", data),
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
    mutationFn: (data: { userId: string; year: number; hours: number; leaveType: LeaveType }) => ptoApi("PUT", "/api/pto/allowances", data),
    onSuccess: refreshPto,
  });
}
