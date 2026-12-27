import { useState } from "react";
import { format, parseISO } from "date-fns";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { DispatchStop, ManualDispatch } from "@shared/timeclock/dispatch";
import type { Project, User } from "@shared/schema/timeclock";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { Button } from "@/components/ui/button";
import { ChoiceField } from "@/components/ui/choice-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldStack } from "@/components/ui/field-stack";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { timeclockFetch, queryClient } from "../lib/queryClient";
import { workerLabel } from "../lib/workers";
import { ProjectSelector, selectedJob } from "./project-selector";

export const arrivalLabel = (arrival: string) => format(parseISO("2000-01-01T" + arrival), "h:mm a");

type Props = { day: string; stop?: DispatchStop; close: () => void; saved: (stop: DispatchStop) => void };

export function DispatchEditor({ day, stop, close, saved }: Props) {
  const [draft, setDraft] = useState<ManualDispatch>(() => ({
    workerId: stop?.workerId ?? "", projectId: stop?.projectId ?? "", date: day,
    arrival: stop?.arrival ?? "", action: "schedule", preview: true,
    stopKey: stop?.stopKey ?? crypto.randomUUID(), expectedRevision: stop?.revision ?? 0,
  }));
  const [preview, setPreview] = useState<DispatchStop>();
  const workers = useQuery<Pick<User, "id" | "username" | "displayName" | "isActive" | "employmentType">[]>({ queryKey: ["/api/time-adjustment/users"], enabled: !stop });
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const choices = (workers.data ?? []).filter(w => w.isActive).sort((a,b) => workerLabel(a).localeCompare(workerLabel(b)));
  const submit = useMutation({
    mutationFn: async (input: ManualDispatch): Promise<DispatchStop> => {
      const res = await timeclockFetch("/api/dispatch", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      }).catch(() => { throw new Error("Connection lost. Check the plan before trying again."); });
      const data = await res.json().catch(() => null);
      if (res.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ["/api/dispatch"] });
        throw new Error("The plan changed or this time is taken. Close and check the latest schedule.");
      }
      if (!res.ok || !data?.stop) throw new Error(data?.message || "Couldn’t update the plan. Check your connection and retry.");
      return data.stop;
    },
    onSuccess: (result, input) => {
      if (input.preview) {
        setDraft(input);
        setPreview(result);
      } else {
        void queryClient.invalidateQueries({ queryKey: ["/api/dispatch"] });
        saved(result);
      }
    },
  });
  const busy = submit.isPending;
  const cancel = draft.action === "cancel";
  const valid = (stop || choices.some(w => w.id === draft.workerId)) && selectedJob(projects.data ?? [], draft.projectId)
    && draft.date && draft.arrival;
  const change = (patch: Partial<ManualDispatch>) => {
    submit.reset();
    setDraft({ ...draft, ...patch });
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent inset="compact" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{preview ? (cancel ? "Cancel this stop?" : "Confirm arrival") : stop ? (stop.status === "cancelled" ? "Reschedule stop" : "Edit stop") : "Add stop"}</DialogTitle>
          <DialogDescription>Only the Timeclock plan changes. Hours and Google Calendar stay the same.</DialogDescription>
        </DialogHeader>
        {preview ? (
          <div className="space-y-1 text-control [overflow-wrap:anywhere]">
            <p className="font-semibold">{preview.workerName} · {preview.projectName}</p>
            <p>{format(parseISO(preview.date), "EEE, MMM d, yyyy")} · {arrivalLabel(preview.arrival)} ET</p>
          </div>
        ) : (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            {stop ? <p className="text-control font-semibold [overflow-wrap:anywhere]">{stop.workerName}</p> : (
              <FieldStack>
                <Label htmlFor="stop-worker">Worker</Label>
                <ChoiceField id="stop-worker" value={draft.workerId} onChange={event => change({workerId: event.target.value})}>
                  <option disabled value="">{workers.isLoading ? "Loading workers…" : "Choose worker"}</option>
                  {choices.map(worker => <option key={worker.id} value={worker.id}>{workerLabel(worker)}</option>)}
                </ChoiceField>
              </FieldStack>
            )}
            <FieldStack>
              <span className="text-control font-medium">Job site</span>
              <ProjectSelector compact projects={projects.data ?? []} value={draft.projectId} onValueChange={projectId => change({projectId})}
                placeholder={projects.isLoading ? "Loading jobs…" : "Choose a job site"} testIdPrefix="stop-project" />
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
            {(projects.isError || (!stop && workers.isError)) && <p role="alert" className="text-small text-danger">
              Couldn’t load choices. <Button size="inline" variant="link" onClick={() => {
                if (projects.isError) void projects.refetch();
                if (!stop && workers.isError) void workers.refetch();
              }}>Retry</Button>
            </p>}
            {stop?.status === "scheduled" && (
              <Button variant="link" size="inline" tone="destructive" onClick={() => submit.mutate({
                ...draft, action: "cancel", date: stop.date, projectId: stop.projectId, arrival: stop.arrival,
              })}>Cancel stop</Button>
            )}
          </fieldset>
        )}
        {submit.isError && <p role="alert" className="text-small text-danger">{submit.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => {
            if (!preview) return close();
            change({ action: "schedule" });
            setPreview(undefined);
          }}>{preview ? "Back" : "Close"}</Button>
          <Button variant={preview && cancel ? "destructive" : "default"} disabled={busy || (!preview && !valid)}
            onClick={() => submit.mutate({ ...draft, preview: !preview })} data-testid="stop-submit">
            {busy ? "Working…" : preview ? (cancel ? "Confirm cancellation" : "Save stop") : "Review stop"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
