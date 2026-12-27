import { useState } from "react";
import { format, parseISO } from "date-fns";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { DispatchStop, ManualDispatch, DispatchOptions } from "@shared/timeclock/dispatch";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { Button } from "@/components/ui/button";
import { ChoiceField } from "@/components/ui/choice-field";
import { Input } from "@/components/ui/input";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { Label } from "@/components/ui/label";
import { FieldStack } from "@/components/ui/field-stack";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { timeclockFetch, queryClient } from "../lib/queryClient";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, ChevronDown } from "lucide-react";
import { announceCrewChange } from "../hooks/use-crew-plan";
import { arrivalLabel } from "./today-stops";

export const cancellationLabels = {
  crew_cancelled: "Crew cancelled", rescheduled: "Rescheduled", reassigned: "Reassigned", site_unavailable: "Site unavailable",
};
type Update = { stop: DispatchStop; previewToken?: string; replayed: boolean };

type Props = { canSubmit: boolean; plannerId: string; day: string; stop?: DispatchStop; close: () => void; saved: (stop: DispatchStop) => void };

export function DispatchEditor({ canSubmit, plannerId, day, stop, close, saved }: Props) {
  const [draft, setDraft] = useState<ManualDispatch>(() => ({
    workerId: stop?.workerId ?? "", projectId: stop?.projectId ?? "", date: day,
    arrival: stop?.arrival ?? "", action: "schedule", preview: true,
    end: stop?.end ?? undefined, travelMinutes: stop?.travelMinutes ?? undefined,
    stopKey: stop?.stopKey ?? crypto.randomUUID(), expectedRevision: stop?.revision ?? 0,
  }));
  const [preview, setPreview] = useState<Update>();
  const [projectOpen, setProjectOpen] = useState(false);
  const options = useQuery<DispatchOptions>({
    queryKey: ["/api/dispatch/options", plannerId],
    queryFn: async () => {
      const response = await timeclockFetch("/api/dispatch/options");
      if (!response.ok) throw new Error("Couldn’t load eligible workers and jobs.");
      return response.json();
    },
    gcTime: 0, staleTime: 0, refetchOnWindowFocus: true,
  });
  const choices = options.isSuccess ? options.data.workers : [];
  const projects = options.isSuccess ? options.data.projects : [];
  const selected = projects.find(p => p.projectId === draft.projectId);
  const submit = useMutation({
    // Never queue a correction to run later against an outdated plan.
    networkMode: "always",
    mutationFn: async (input: ManualDispatch): Promise<Update> => {
      if (!navigator.onLine) throw new Error("Reconnect to update this stop.");
      const res = await timeclockFetch("/api/dispatch", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      }).catch(() => { throw new Error("Connection lost. Check the plan before trying again."); });
      const data = await res.json().catch(() => null);
      if (res.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ["/api/dispatch"] });
        throw new Error(data?.message || data?.error || "Close and check the latest plan before trying again.");
      }
      if (!res.ok || !data?.stop) throw new Error(data?.message || data?.error || "Couldn’t update the plan. Check your connection and retry.");
      return data;
    },
    onSuccess: (result, input) => {
      if (input.preview && !result.replayed) {
        setDraft(input);
        setPreview(result);
      } else {
        void queryClient.invalidateQueries({ queryKey: ["/api/dispatch"] });
        announceCrewChange();
        saved(result.stop);
      }
    },
  });
  const busy = submit.isPending;
  const cancel = draft.action === "cancel";
  const valid = choices.some(w => w.workerId === draft.workerId) && selected && draft.date && draft.arrival;
  const checked = preview?.stop;
  const change = (patch: Partial<ManualDispatch>) => {
    submit.reset();
    setDraft({ ...draft, ...patch });
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent inset="compact" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{preview ? (cancel ? "Cancel this stop?" : "Confirm arrival") : stop ? (stop.status === "cancelled" ? "Reschedule stop" : "Edit stop") : "Add stop"}</DialogTitle>
          <DialogDescription>Crew plan only. Client appointments and recorded hours stay the same.</DialogDescription>
        </DialogHeader>
        {checked ? (
          <div className="space-y-1 text-control [overflow-wrap:anywhere]">
            {stop && !cancel && <p className="text-small text-ink-muted">
              Previous · {stop.projectName} · {format(parseISO(stop.date), "MMM d")} · {arrivalLabel(stop.arrival)} ET
            </p>}
            <p className="font-semibold">{checked.workerName} · {checked.projectName}</p>
            <p>{format(parseISO(checked.date), "EEE, MMM d, yyyy")} · {arrivalLabel(checked.arrival)} ET</p>
            {checked.end && <p>Finish by {arrivalLabel(checked.end)} ET</p>}
            {checked.travelMinutes != null && <p>Travel from previous stop · {checked.travelMinutes} min</p>}
          </div>
        ) : (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            {stop ? <p className="text-control font-semibold [overflow-wrap:anywhere]">{stop.workerName}</p> : (
              <FieldStack>
                <Label htmlFor="stop-worker">Worker</Label>
                <ChoiceField id="stop-worker" value={draft.workerId} onChange={event => change({workerId: event.target.value})}>
                  <option disabled value="">{options.isLoading ? "Loading workers…" : "Choose worker"}</option>
                  {choices.map(worker => <option key={worker.workerId} value={worker.workerId}>{worker.workerName}</option>)}
                </ChoiceField>
              </FieldStack>
            )}
            <FieldStack>
              <Label htmlFor="stop-job">Job site</Label>
              <Popover open={projectOpen} onOpenChange={setProjectOpen}>
                <PopoverTrigger asChild>
                  <Button id="stop-job" data-testid="stop-project-trigger" variant="outline" className="min-w-0 justify-between" disabled={!options.isSuccess}>
                    <span className="truncate">{selected?.projectName ?? (options.isLoading ? "Loading jobs…" : "Choose a job site")}</span>
                    <ChevronDown aria-hidden />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-(--radix-popover-trigger-width)">
                  <Command>
                    <CommandInput aria-label="Search jobs" placeholder="Search jobs" />
                    <CommandList>
                      <CommandEmpty>No matching jobs</CommandEmpty>
                      {projects.map(job => (
                        <CommandItem key={job.projectId} value={job.projectId} keywords={[job.projectName, job.jobName]}
                          onSelect={() => { change({ projectId: job.projectId }); setProjectOpen(false); }}>
                          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {job.projectName}
                            {job.jobName !== job.projectName && <span className="block text-small text-ink-muted">{job.jobName}</span>}
                          </span>
                          {draft.projectId === job.projectId && <Check aria-hidden />}
                        </CommandItem>
                      ))}
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </FieldStack>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldStack>
                <Label htmlFor="stop-day">Date</Label>
                <Input id="stop-day" type="date" value={draft.date} min={getPayrollDateKey(new Date())} onChange={event => change({date: event.target.value})} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="stop-arrival">Arrive by (ET)</Label>
                <Input id="stop-arrival" type="time" value={draft.arrival} onChange={event => change({arrival: event.target.value})} />
              </FieldStack>
            </div>
            <details open={!!draft.end || draft.travelMinutes != null} className="text-small">
              <DisclosureSummary density="inline" className="w-fit text-brand">Finish time and travel (optional)</DisclosureSummary>
              <div className="my-2 grid grid-cols-2 gap-3">
                <FieldStack>
                  <Label htmlFor="stop-end">Finish (ET){!draft.end && " · Unset"}</Label>
                  <Input id="stop-end" type="time" value={draft.end ?? ""} onChange={event => change({ end: event.target.value || null })} />
                </FieldStack>
                <FieldStack>
                  <Label htmlFor="stop-travel">Travel (min)</Label>
                  <Input id="stop-travel" type="number" min={0} max={1440} step={1} value={draft.travelMinutes ?? ""}
                    onChange={event => change({ travelMinutes: event.target.value === "" ? null : Number(event.target.value) })} />
                </FieldStack>
              </div>
              <p className="text-small text-ink-muted">Leave finish time and travel from the previous stop blank if unknown.</p>
            </details>
            {options.isError && <p role="alert" className="text-small text-danger">
              Couldn’t load choices. <Button size="inline" variant="link" onClick={() => void options.refetch()}>Retry</Button>
            </p>}
            {stop?.status === "scheduled" && (
              <Button variant="link" size="inline" tone="destructive" disabled={!canSubmit} onClick={() => submit.mutate({
                ...draft, action: "cancel", date: stop.date, projectId: stop.projectId, arrival: stop.arrival,
                end: stop.end ?? undefined, travelMinutes: stop.travelMinutes ?? undefined,
              })}>Cancel stop</Button>
            )}
          </fieldset>
        )}
        {!canSubmit && <p role="status" className="text-small text-warn">Refresh the crew plan before saving.</p>}
        {submit.isError && <p role="alert" className="text-small text-danger">{submit.error.message}</p>}
        <DialogFooter layout="compact">
          <Button variant="outline" disabled={busy} onClick={() => {
            if (!preview) return close();
            change({ action: "schedule" });
            setPreview(undefined);
          }}>{preview ? "Back" : "Close"}</Button>
          <Button variant={preview && cancel ? "destructive" : "default"} disabled={!canSubmit || busy || (!preview && !valid)}
            onClick={() => submit.mutate({ ...draft, preview: !preview, previewToken: preview?.previewToken })} data-testid="stop-submit">
            {busy ? "Working…" : preview ? (cancel ? "Confirm cancellation" : "Save stop") : "Review stop"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
