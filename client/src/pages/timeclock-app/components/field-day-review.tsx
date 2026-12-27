import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { easternDateTime, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import type { FieldDay, FieldDayPage } from "@shared/timeclock/field-days";
import { apiRequest } from "../lib/queryClient";
import { getLocationLabel } from "../lib/utils";

const path = "/api/admin/field-days";
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "America/New_York" });
const activityNames = {
  drive: "Drive", job: "On site", supplier: "Supplier", warehouse: "Warehouse",
  other: "Other", management: "Management", service: "Service call", pickup: "Pickup",
};
const statuses = {
  pending: { label: "Pending", tone: "neutral" },
  reviewed: { label: "Reviewed", tone: "neutral" },
  flagged: { label: "Flagged", tone: "warn" },
} as const;

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + "h", (minutes % 60 || !hours) && minutes % 60 + "m"].filter(Boolean).join(" ");
}

function comparison(day: FieldDay) {
  const { result, open, timesAligned, activitiesAligned } = day.comparison;
  if (result === "missing") return "No Timeclock entries";
  if (open) return "Open Timeclock entry";
  if (day.interruption) return "Tracking interrupted";
  if (!timesAligned) return "Check times";
  if (!activitiesAligned) return "Check activities";
  return "Hours align · Check jobs";
}

function DayRow({ day }: { day: FieldDay }) {
  const client = useQueryClient();
  const review = useMutation({
    mutationFn: (status: "reviewed" | "flagged") => apiRequest("POST", path + "/" + day.id + "/review", { status }),
    onSuccess: () => client.invalidateQueries({ queryKey: [path] }),
  });
  const status = statuses[day.status];
  const official = day.comparison.official ?? [];
  const { officialLunch, lunchDiffers, lunchNeedsReview } = day.comparison;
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
          {dateFormat.format(new Date(day.start))} · {duration(day.comparison.minutes)} · {comparison(day)}
        </span>
      </DisclosureSummary>
      <div className="space-y-2 pb-3 text-small">
        {day.interruption && <p className="text-warn">Tracking was interrupted. Check the stops.</p>}
        <div className={official.length ? "grid grid-cols-2 gap-x-3 gap-y-1" : undefined}>
          <div className="row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold">iPhone · {duration(day.comparison.minutes)}</p>
            <ol className="space-y-2">
              {day.segments.map((segment, index) => {
                const labels = [...new Set([activityNames[segment.activity], segment.label, segment.project].filter(Boolean))];
                const end = day.segments[index + 1]?.start ?? day.end;
                return (
                  <li key={segment.start}>
                    <p>{labels.join(" · ")}</p>
                    <p className="text-ink-muted tabular-nums">{time(segment.start)} – {time(end)}{segment.automatic && " · Automatic"}</p>
                  </li>
                );
              })}
            </ol>
          </div>
          {official.length > 0 && <div className="row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold">Timeclock · {duration(day.comparison.recordedMinutes)}{day.comparison.open && " closed"}</p>
            <ol className="space-y-2">
              {official.map((entry, index) => (
                <li key={index}>
                  <p>{getLocationLabel(entry.activity)}{entry.project && " · " + entry.project}</p>
                  <p className="text-ink-muted tabular-nums">{time(entry.start)} – {entry.end ? time(entry.end) : "Open"}</p>
                  {entry.unpaidMinutes > 0 && <p className="text-warn">Unpaid break · {duration(entry.unpaidMinutes)}</p>}
                </li>
              ))}
            </ol>
          </div>}
        </div>
        <div>
          <p className="font-semibold">
            Paid lunch
            {lunchDiffers && <span className="text-warn"> · Reports differ</span>}
            {lunchNeedsReview && <span className="text-warn"> · Check against shift times</span>}
          </p>
          <div className="grid grid-cols-2 gap-x-3 text-ink-muted tabular-nums">
            <p><span className={official.length ? "sr-only" : "block"}>iPhone </span>
              {day.lunchStart ? time(day.lunchStart) + " · " + day.lunchMinutes + " min" : "No lunch reported"}</p>
            <p><span className={official.length ? "sr-only" : "block"}>Timeclock </span>
              {!officialLunch ? "Not answered" : !officialLunch.start ? "No lunch" :
                clock.format(easternDateTime(day.date, officialLunch.start)) + " · " + officialLunch.minutes + " min"}</p>
          </div>
        </div>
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
          <DialogDescription>All crew · Eastern time. Review leaves timesheets unchanged. Jobs and pay stay unverified.</DialogDescription>
        </DialogHeader>
        <Submissions />
      </DialogContent>
    </Dialog>
  );
}
