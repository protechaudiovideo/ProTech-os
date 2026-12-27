import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, get } from "@/lib/api";
import { getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import type { DispatchPlan } from "@shared/timeclock/dispatch";

const channel = "protech-timeclock-plan";

// No schedule contents cross tabs. The receiver rechecks access on its own request.
export function announceCrewChange() {
  if (typeof BroadcastChannel === "undefined") return;
  const update = new BroadcastChannel(channel);
  update.postMessage("changed");
  update.close();
}

export function useCrewPlan(identity?: string, range?: { from: string; to: string }) {
  const [today, setToday] = useState(() => getPayrollDateKey(new Date()));
  const [disconnected, setDisconnected] = useState(() => !navigator.onLine);
  const params = range ? `from=${range.from}&to=${range.to}&mine=false` : "mine=true";
  const plan = useQuery<DispatchPlan>({
    queryKey: ["/api/dispatch", identity, range ? params : today],
    queryFn: () => get<DispatchPlan>("/api/timeclock/dispatch?" + params),
    enabled: !!identity, staleTime: 0, gcTime: 0, retry: false,
    refetchOnWindowFocus: "always", refetchOnReconnect: false,
  });
  const { refetch } = plan;
  useEffect(() => {
    if (!identity) return;
    // Identity can resolve after the phone has already regained a connection.
    setDisconnected(!navigator.onLine);
    const refresh = (replacePending = false) => {
      const day = getPayrollDateKey(new Date());
      if (!range && day !== today) setToday(day);
      else if (navigator.onLine) void refetch({ cancelRefetch: replacePending });
    };
    const focus = () => refresh();
    // Events are hints only. Always load a fresh, permission-scoped plan.
    const changed = () => refresh(true);
    const offline = () => setDisconnected(true);
    const reconnect = () => {
      // Don't clear the warning or re-enable corrections until this read completes.
      void refetch({ cancelRefetch: true }).then(() => setDisconnected(!navigator.onLine));
    };
    const update = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(channel);
    if (update) update.onmessage = event => { if (event.data === "changed") changed(); };
    const boundary = !range && window.setTimeout(refresh, payrollDateRange(today, today).end.getTime() + 1 - Date.now());
    window.addEventListener("offline", offline);
    window.addEventListener("online", reconnect);
    window.addEventListener("focus", focus);
    window.addEventListener("protech:crew-refresh", changed);
    return () => {
      if (boundary !== false) window.clearTimeout(boundary);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("focus", focus);
      window.removeEventListener("protech:crew-refresh", changed);
      update?.close();
    };
  }, [identity, !!range, refetch, today]);

  // Retain a clearly marked last plan during a transient network failure only.
  const denied = plan.error instanceof ApiError && plan.error.status < 500;
  const data = !identity || denied || (!range && plan.data?.today !== today) ? undefined : plan.data;
  const offline = !!identity && !denied && (disconnected || plan.isPaused);
  return {
    data, denied, offline, isError: offline || (plan.isError && !denied),
    isSuccess: plan.isSuccess && !offline, isLoading: plan.isLoading && !offline, refetch,
  };
}
