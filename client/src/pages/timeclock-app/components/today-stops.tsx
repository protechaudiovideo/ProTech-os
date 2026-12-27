import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import type { DispatchPlan, DispatchStop } from "@shared/timeclock/dispatch";

function arrival(stop: DispatchStop) {
  const [hour, minutes] = stop.arrival.split(":");
  return (Number(hour) % 12 || 12) + ":" + minutes + (Number(hour) < 12 ? " AM" : " PM");
}

export function TodayStops({ workerId }: { workerId: string }) {
  const plan = useQuery<DispatchPlan>({
    queryKey: ["/api/dispatch", "today", workerId, getPayrollDateKey(new Date())],
    queryFn: async () => (await apiRequest("GET", "/api/dispatch?mine=true")).json(),
    refetchInterval: 30_000,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  if (plan.isError) return (
    <div className="flex items-center justify-between gap-2 text-sm text-ink-muted" role="status">
      Couldn’t refresh today’s stops.
      <Button size="sm" variant="ghost" tone="brand" onClick={() => void plan.refetch()}>Retry</Button>
    </div>
  );
  if (!plan.data?.stops?.length || plan.data.today !== getPayrollDateKey(new Date())) return null;
  const visits = plan.data.stops.filter(stop => stop.status === "scheduled");
  const cancelled = plan.data.stops.filter(stop => stop.status === "cancelled");
  const [first, ...rest] = visits;
  return (
    <section aria-label="Today’s stops" aria-live="polite" className="space-y-1" data-testid="today-stops">
      {first && (
        <div className="flex items-center gap-2.5">
          <CalendarDays className="size-4 shrink-0 text-brand" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-xs leading-4 text-ink-muted">First stop{first.revision > 1 ? " · Updated" : ""}</p>
            <p className="break-words text-base font-semibold leading-5 text-ink">{first.projectName}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-xs leading-4 text-ink-muted">Arrive by · ET</p>
            <p className="text-base font-semibold leading-5 tabular-nums text-ink">{arrival(first)}</p>
          </div>
        </div>
      )}
      {rest.length > 0 && (
        <details className="group text-sm">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 py-1 text-brand">
            {rest.length} more {rest.length === 1 ? "stop" : "stops"} today
            <ChevronDown className="size-3.5 group-open:rotate-180" aria-hidden />
          </summary>
          {rest.map(stop => <p key={stop.id} className="flex justify-between gap-2 py-1 text-ink">
            <span className="min-w-0 break-words">{stop.projectName}{stop.revision > 1 ? " · Updated" : ""}</span>
            <span className="shrink-0 tabular-nums">{arrival(stop)} ET</span>
          </p>)}
        </details>
      )}
      {cancelled.map(stop => <p key={stop.id} className="break-words text-sm text-ink-muted">
        Cancelled · {stop.projectName} · {arrival(stop)} ET
      </p>)}
    </section>
  );
}
