import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import type { FieldDay, FieldDayPage } from "@shared/timeclock/field-days";
import { apiRequest } from "../lib/queryClient";

const path = "/api/admin/field-days";
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "America/New_York" });
const activityNames = {
  drive: "Drive", job: "On site", supplier: "Supplier", warehouse: "Warehouse",
  other: "Other", management: "Management", service: "Service call", pickup: "Pickup",
};
const statuses = {
  pending: { label: "Pending", tone: "neutral" },
  reviewed: { label: "Reviewed", tone: "ok" },
  flagged: { label: "Flagged", tone: "warn" },
} as const;

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + "h", (minutes % 60 || !hours) && minutes % 60 + "m"].filter(Boolean).join(" ");
}

function comparison({ result, open }: FieldDay["comparison"]) {
  if (result === "missing") return "No Timeclock entries";
  if (open) return "Open Timeclock entry";
  return result === "match" ? "Time matches" : "Times differ";
}

function DayRow({ day }: { day: FieldDay }) {
  const client = useQueryClient();
  const review = useMutation({
    mutationFn: (status: "reviewed" | "flagged") => apiRequest("POST", path + "/" + day.id + "/review", { status }),
    onSuccess: () => client.invalidateQueries({ queryKey: [path] }),
  });
  const status = statuses[day.status];
  const time = (instant: string) => {
    const value = new Date(instant);
    return getPayrollDateKey(value) === day.date ? clock.format(value) : dateFormat.format(value) + " " + clock.format(value);
  };
  return (
    <details className="min-w-0" data-testid="field-day">
      <DisclosureSummary density="row" contentClassName="space-y-1">
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0 font-semibold">{day.workerName}</span>
          <StatusBadge tone={status.tone} density="compact">{status.label}</StatusBadge>
        </span>
        <span className="block text-small font-normal text-ink-muted">
          {dateFormat.format(new Date(day.start))} · {duration(day.comparison.minutes)} · {comparison(day.comparison)}
        </span>
      </DisclosureSummary>
      <div className="space-y-2 pb-3 text-small">
        <div className="text-ink-muted">
          <p>Phone · {time(day.start)} – {time(day.end)}</p>
          {day.comparison.entryCount > 0 && <p>
            Timeclock · {duration(day.comparison.recordedMinutes)}{day.comparison.open && " in closed entries"}
          </p>}
          {day.interruption && <p className="text-warn">Tracking was interrupted. Check the stops.</p>}
        </div>
        <ol className="space-y-1">
          {day.segments.map((segment, index) => {
            const activity = activityNames[segment.activity];
            const labels = [...new Set([activity, segment.label, segment.project].filter(Boolean))];
            const end = day.segments[index + 1]?.start ?? day.end;
            return (
              <li key={segment.start} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{labels.join(" · ")}</span>
                  <span className="block text-ink-muted">{time(segment.start)}{segment.automatic && " · Automatic"}</span>
                </span>
                <span className="shrink-0 tabular-nums">{duration(Math.round((Date.parse(end) - Date.parse(segment.start)) / 60000))}</span>
              </li>
            );
          })}
        </ol>
        <p className="text-ink-muted">{day.lunchStart ?
          "Paid lunch · " + time(day.lunchStart) + " · " + day.lunchMinutes + " min" : "No lunch reported"}</p>
        <div className="flex flex-wrap gap-2">
          {day.status !== "flagged" && <Button type="button" size="sm" variant="outline" disabled={review.isPending}
            onClick={() => review.mutate("flagged")}>Flag</Button>}
          {day.status !== "reviewed" && <Button type="button" size="sm" variant="secondary" disabled={review.isPending}
            onClick={() => review.mutate("reviewed")}>Mark reviewed</Button>}
        </div>
        {review.isError && <p role="alert" className="text-danger">Couldn’t save the review. Please try again.</p>}
      </div>
    </details>
  );
}

function Submissions() {
  const [offset, setOffset] = useState(0);
  const { data, isError, isPending, refetch } = useQuery<FieldDayPage>({
    queryKey: [path, offset],
    queryFn: async () => (await apiRequest("GET", path + "?offset=" + offset)).json(),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
  if (isPending) return <p role="status" className="text-small">Loading shared days…</p>;
  if (isError) return <p role="alert" className="text-small">Couldn’t load shared days.{" "}
    <Button type="button" variant="link" size="inline" onClick={() => void refetch()}>Try again</Button></p>;
  return (
    <div className="min-w-0 overflow-y-auto overscroll-contain">
      {!data.days.length && <p className="text-small text-ink-muted">Days appear here when a technician confirms and shares a timeline from their iPhone.</p>}
      <div className="divide-y divide-line">
        {data.days.map(day => <DayRow key={day.id} day={day} />)}
      </div>
      {(offset > 0 || data.nextOffset !== null) && <div className="flex gap-4 border-t border-line pt-2">
        {offset > 0 && <Button variant="link" size="inline" onClick={() => setOffset(Math.max(0, offset - 30))}>Newer</Button>}
        {data.nextOffset !== null && <Button variant="link" size="inline" onClick={() => setOffset(data.nextOffset!)}>Older</Button>}
      </div>}
    </div>
  );
}

export function FieldDayReview() {
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="link" size="inline" data-testid="field-days">Field days</Button></DialogTrigger>
      <DialogContent closeFirst inset="compact" viewport="dynamic" className="grid-rows-[auto_minmax(0,1fr)] gap-2">
        <DialogHeader>
          <DialogTitle>Field days</DialogTitle>
          <DialogDescription>All crew · Eastern time. Reviewing these iPhone test days leaves timesheets and pay unchanged.</DialogDescription>
        </DialogHeader>
        <Submissions />
      </DialogContent>
    </Dialog>
  );
}
