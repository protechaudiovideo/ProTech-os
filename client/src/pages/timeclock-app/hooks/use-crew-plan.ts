import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, get } from "@/lib/api";
import { getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { timeclockFetch } from "../lib/queryClient";
import type { DispatchAcknowledgement, DispatchPlan } from "@shared/timeclock/dispatch";

const channel = "protech-timeclock-plan";

// No schedule contents cross tabs. The receiver rechecks access on its own request.
export function announceCrewChange() {
  if (typeof BroadcastChannel === "undefined") return;
  const update = new BroadcastChannel(channel);
  update.postMessage("changed");
  update.close();
}

export function useCrewPlan(identity?: string, range?: { from: string; to: string }, crewHint?: { value: string }) {
  const [today, setToday] = useState(() => getPayrollDateKey(new Date()));
  const [disconnected, setDisconnected] = useState(() => !navigator.onLine);
  const params = range ? `from=${range.from}&to=${range.to}&mine=false` : "mine=true";
  const startedWith = useRef<typeof crewHint>(undefined);
  const plan = useQuery<DispatchPlan>({
    queryKey: ["/api/dispatch", identity, range ? params : today],
    queryFn: () => {
      startedWith.current = crewHint;
      return get<DispatchPlan>("/api/timeclock/dispatch?" + params);
    },
    enabled: !!identity, staleTime: 0, gcTime: 0, retry: false,
    refetchOnWindowFocus: "always", refetchOnReconnect: false,
  });
  const { refetch } = plan;
  const denied = plan.error instanceof ApiError && plan.error.status < 500;
  // Only the dashboard supplies a hint, once per successful shift read.
  // Compare against the start of the plan read so an in-flight older answer
  // cannot swallow a change. Retry transient failures on the next shift read.
  useEffect(() => {
    if (!identity || !crewHint || plan.isFetching || !navigator.onLine || startedWith.current === crewHint) return;
    if (startedWith.current?.value !== crewHint.value || (!denied && (plan.isError || plan.data?.today !== today))) {
      void refetch({ cancelRefetch: false });
    }
  }, [crewHint, identity, denied, plan.isFetching, plan.isError, plan.data?.today, today, refetch]);

  useEffect(() => {
    if (!identity) return;
    // Identity can resolve after the phone has already regained a connection.
    setDisconnected(!navigator.onLine);
    const refresh = (replacePending = false) => {
      const day = getPayrollDateKey(new Date());
      if (day !== today) setToday(day);
      if ((range || day === today) && navigator.onLine) void refetch({ cancelRefetch: replacePending });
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
    const boundary = window.setTimeout(refresh, payrollDateRange(today, today).end.getTime() + 1 - Date.now());
    window.addEventListener("offline", offline);
    window.addEventListener("online", reconnect);
    window.addEventListener("focus", focus);
    window.addEventListener("protech:crew-refresh", changed);
    return () => {
      window.clearTimeout(boundary);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("focus", focus);
      window.removeEventListener("protech:crew-refresh", changed);
      update?.close();
    };
  }, [identity, !!range, refetch, today]);

  const receipt = useMutation({
    // Acknowledgement must come from a deliberate tap, never an automatic retry or offline queue.
    networkMode: "always", retry: false,
    mutationFn: async ({ id, revision }: DispatchAcknowledgement) => {
      if (!navigator.onLine) throw new Error("Reconnect to acknowledge this stop.");
      const result = await timeclockFetch("/api/dispatch/acknowledge", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, revision }),
      }).catch(() => null);
      announceCrewChange();
      if (!navigator.onLine) throw new Error("Reconnect to check your response.");
      // Even a lost response can mean the server saved it. Trust only a fresh read of this revision.
      const latest = await refetch();
      const stop = latest.data?.stops.find(item => item.id === id);
      if (latest.isSuccess && stop?.revision === revision && stop.acknowledgedAt) return;
      if (result?.status === 409 || (latest.isSuccess && stop?.revision !== revision)) {
        throw new Error("This stop changed. Check the latest plan.");
      }
      throw new Error("Couldn’t verify your response. Check the plan and try again.");
    },
  });

  // Retain a clearly marked last plan during a transient network failure only.
  const data = !identity || denied || (!range && plan.data?.today !== today) ? undefined : plan.data;
  const offline = !!identity && !denied && (disconnected || plan.isPaused);
  return {
    data, denied, offline, receipt, isError: offline || (plan.isError && !denied),
    isSuccess: plan.isSuccess && !offline, isLoading: plan.isLoading && !offline, refetch,
  };
}
