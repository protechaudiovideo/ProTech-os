import { CalendarDays } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { useCrewPlan } from "../hooks/use-crew-plan";
import type { DispatchStop } from "@shared/timeclock/dispatch";

export function arrivalLabel(value: string) {
  const [hour, minutes] = value.split(":");
  return (Number(hour) % 12 || 12) + ":" + minutes + (Number(hour) < 12 ? " AM" : " PM");
}

const time = (stop: DispatchStop) => arrivalLabel(stop.arrival) + (stop.end ? " – " + arrivalLabel(stop.end) : "") + " ET";

export function TodayStops({ workerId }: { workerId: string }) {
  return <CrewStops plan={useCrewPlan(workerId)} />;
}

export function CrewStops({ plan, compact = false }: { plan: ReturnType<typeof useCrewPlan>; compact?: boolean }) {
  const visits = (plan.data?.stops ?? []).filter(stop => stop.date === plan.data?.today);
  if (!plan.isError && !visits.length) return null;
  const [first, ...rest] = visits.filter(stop => stop.status === "scheduled");
  const cancelled = visits.filter(stop => stop.status === "cancelled");
  const updated = !plan.isError && first && first.revision > 1 ? " · Updated" : "";
  const compactStop = compact && first && (
    <>
      {!plan.offline && <>Crew plan{updated} · </>}{first.projectName}{" "}
      <span className="inline-block">by {arrivalLabel(first.arrival)} ET</span>
      {first.end && <span className="ml-1 inline-block">· Finish {arrivalLabel(first.end)} ET</span>}
      {rest.length > 0 && <span className="ml-1 inline-block">· {rest.length} more</span>}
    </>
  );
  return (
    <section aria-label="Today’s crew plan" aria-live="polite" className="min-w-0" data-testid="today-stops">
      <LayoutStack space="tight">
        {plan.offline && <p role="status" className="text-small text-warn" data-testid="crew-offline">
          {visits.length ? "Offline · Last crew plan" : "Offline · Stops unavailable"}
        </p>}
        {plan.isError && !plan.offline && <LayoutRow wrap={false} className="justify-between text-small text-warn" role="status">
          {visits.length ? "Last saved plan · Refresh failed" : "Couldn’t refresh today’s stops."}
          <Button size="inline" variant="link" onClick={() => void plan.refetch()}>Retry</Button>
        </LayoutRow>}
        {compactStop && !plan.offline && (
          <Link href="/timeclock/calendar" className="block text-small text-brand [overflow-wrap:anywhere] hover:underline">
            {compactStop}
          </Link>
        )}
        {compactStop && plan.offline && !rest.length && <p className="text-small [overflow-wrap:anywhere]">{compactStop}</p>}
        {first && !compact && (
          <LayoutRow wrap={false}>
            <CalendarDays className="size-icon shrink-0 text-brand" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-label text-ink-muted">{plan.offline ? "First stop" : "Crew plan · First stop" + updated}</p>
              <p className="text-heading font-semibold text-ink [overflow-wrap:anywhere]">{first.projectName}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-label text-ink-muted">Arrive by · ET</p>
              <p className="text-heading font-semibold tabular-nums text-ink">{arrivalLabel(first.arrival)}</p>
            </div>
          </LayoutRow>
        )}
        {(!compact || plan.offline) && rest.length > 0 && (
          <details className="text-small">
            <DisclosureSummary density="inline" className="w-fit text-brand">
              {compactStop || <>{rest.length} more {rest.length === 1 ? "stop" : "stops"} today</>}
            </DisclosureSummary>
            {rest.map(stop => <p key={stop.id} className="flex flex-wrap justify-between gap-1 py-1 text-ink">
              <span className="min-w-0 [overflow-wrap:anywhere]">{stop.projectName}{!plan.isError && stop.revision > 1 ? " · Updated" : ""}</span>
              <span className="tabular-nums">{time(stop)}</span>
            </p>)}
          </details>
        )}
        {cancelled.map(stop => <p key={stop.id} className="text-small text-warn [overflow-wrap:anywhere]">
          Cancelled · {stop.projectName} · {time(stop)}
        </p>)}
      </LayoutStack>
    </section>
  );
}
