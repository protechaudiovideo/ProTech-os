import { CalendarDays, Check } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { useCrewPlan } from "../hooks/use-crew-plan";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import type { DispatchStop } from "@shared/timeclock/dispatch";

export function arrivalLabel(value: string) {
  const [hour, minutes] = value.split(":");
  return (Number(hour) % 12 || 12) + ":" + minutes + (Number(hour) < 12 ? " AM" : " PM");
}

const time = (stop: DispatchStop) => arrivalLabel(stop.arrival) + (stop.end ? " – " + arrivalLabel(stop.end) : "") + " ET";

export function TodayStops({ workerId, crewHint }: { workerId: string; crewHint?: { value: string } }) {
  return <CrewStops plan={useCrewPlan(workerId, undefined, crewHint)} />;
}

export function CrewStops({ plan, compact = false, more }: {
  plan: ReturnType<typeof useCrewPlan>;
  compact?: boolean;
  more?: { open: boolean; onChange: (open: boolean) => void };
}) {
  const visits = (plan.data?.stops ?? []).filter(stop => stop.date === plan.data?.today);
  if (!plan.isError && !visits.length) return null;
  const [first, ...later] = visits.filter(stop => stop.status === "scheduled");
  // A changed later visit remains directly actionable without opening the day.
  const changed = later.filter(stop => stop.revision > 1 && stop.canAcknowledge && !plan.isError);
  const rest = later.filter(stop => !changed.includes(stop));
  const cancelled = visits.filter(stop => stop.status === "cancelled");
  const updated = !plan.isError && first && first.revision > 1 ? " · Updated" : "";
  const compactStop = compact && first && (
    <>
      {!plan.offline && <>Crew<span className="hidden md:inline"> plan</span>{updated} · </>}{first.projectName}{" "}
      <span className="inline-block">by {arrivalLabel(first.arrival)} ET</span>
      {first.end && <span className="ml-1 inline-block">· Finish {arrivalLabel(first.end)} ET</span>}
      {rest.length > 0 && <span className="ml-1 inline-block">· {rest.length} more</span>}
    </>
  );
  return (
    <section aria-label="Today’s crew plan" aria-live="polite" className="min-w-0" data-testid="today-stops">
      <LayoutStack space="tight">
        <ReceiptNotice plan={plan} />
        {plan.offline && <p role="status" className="text-small text-warn" data-testid="crew-offline">
          {visits.length ? "Offline · Last crew plan" : "Offline · Stops unavailable"}
        </p>}
        {plan.isError && !plan.offline && <LayoutRow wrap={false} className="justify-between text-small text-warn" role="status">
          {visits.length ? "Last saved plan · Refresh failed" : "Couldn’t refresh today’s stops."}
          <Button size="inline" variant="link" onClick={() => void plan.refetch()}>Retry</Button>
        </LayoutRow>}
        {compactStop && !plan.offline && (
          <LayoutRow wrap={false} space="tight" className="text-small md:gap-2">
            <Link href="/timeclock/calendar" className="flex min-w-0 items-center text-brand [overflow-wrap:anywhere] hover:underline max-md:text-label">
              <span>{compactStop}</span>
            </Link>
            <StopReceipt plan={plan} stop={first} />
          </LayoutRow>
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
            <StopReceipt plan={plan} stop={first} />
          </LayoutRow>
        )}
        {changed.map(stop => <LayoutRow key={stop.id} className="justify-between text-small">
          <span className="min-w-0 [overflow-wrap:anywhere]">Updated · {stop.projectName} · {time(stop)}</span>
          <StopReceipt plan={plan} stop={stop} />
        </LayoutRow>)}
        {(!compact || plan.offline) && rest.length > 0 && (
          <details className="text-small" open={more?.open} onToggle={event => more?.onChange(event.currentTarget.open)}>
            <DisclosureSummary density="inline" className="w-fit text-brand">
              {compactStop || <>{rest.length} more {rest.length === 1 ? "stop" : "stops"} today</>}
            </DisclosureSummary>
            {rest.map(stop => <LayoutRow key={stop.id} className="py-1 text-ink">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{stop.projectName}{!plan.isError && stop.revision > 1 ? " · Updated" : ""}</span>
              <span className="tabular-nums">{time(stop)}</span>
              <StopReceipt plan={plan} stop={stop} />
            </LayoutRow>)}
          </details>
        )}
        {cancelled.map(stop => <LayoutRow key={stop.id} className="justify-between text-small">
          <span className="min-w-0 text-warn [overflow-wrap:anywhere]">Cancelled · {stop.projectName} · {time(stop)}</span>
          <StopReceipt plan={plan} stop={stop} />
        </LayoutRow>)}
      </LayoutStack>
    </section>
  );
}

type Plan = ReturnType<typeof useCrewPlan>;

export function ReceiptNotice({ plan }: { plan: Plan }) {
  const { receipt } = plan;
  if (!receipt.isError || !plan.isSuccess) return null;
  const current = plan.data?.stops.find(stop => stop.id === receipt.variables.id);
  if (current?.acknowledgedAt) return null;
  return <p role="status" className="text-small text-warn">{receipt.error.message}</p>;
}

export function StopReceipt({ stop, plan, team = false }: {
  stop: DispatchStop; plan: Plan; team?: boolean;
}) {
  if (stop.acknowledgedAt) {
    const at = new Date(stop.acknowledgedAt).toLocaleString("en-US", {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
    }) + " ET";
    return (
      <span data-testid="stop-acknowledged" className="inline-flex items-center gap-1 text-small text-ink-muted" title={"Acknowledged " + at}>
        <Check aria-hidden className="size-icon shrink-0 text-ok" />
        {team ? "Acknowledged " + at : <span className="sr-only">Acknowledged {at}</span>}
      </span>
    );
  }
  const { receipt } = plan;
  if (stop.canAcknowledge && plan.isSuccess && stop.date >= getPayrollDateKey(new Date())) {
    const pending = receipt.isPending && receipt.variables.id === stop.id;
    return (
      <Button type="button" variant="link" size="inline" className="shrink-0" disabled={receipt.isPending}
        data-testid="acknowledge-stop" aria-label={`Got it · ${stop.projectName} · ${stop.arrival} ET${stop.status === "cancelled" ? " · cancelled" : ""}`}
        onClick={() => receipt.mutate({ id: stop.id, revision: stop.revision })}>
        {pending ? "Saving…" : "Got it"}
      </Button>
    );
  }
  return team && plan.isSuccess && stop.acknowledgedAt === null
    ? <span className="text-small text-ink-muted">Not acknowledged</span> : null;
}
