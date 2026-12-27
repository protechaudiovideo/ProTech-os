import { useId, useState } from "react";
import { Check } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LayoutRow, LayoutStack } from "@/components/ui/layout-stack";
import { peerRow } from "@/components/ui/peer-row";
import { queryClient as shellClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { atLeast } from "@shared/modules";
import { useToast } from "@/hooks/use-toast";
import type { WorkTypeChange } from "@shared/timeclock/work-type";
import type { LunchAnswer, LunchRecord } from "@shared/timeclock/paid-lunch";
import { apiRequest, clockAction, OfflineClockAction, useClockBusy } from "../lib/queryClient";

const path = "/api/paid-lunch";
const choices = [15, 20, 25, "custom"] as const;

export function useLunches(from: string, through: string, team = false, enabled = true) {
  return useQuery<LunchRecord[]>({
    queryKey: [path, from, through, team],
    queryFn: async () => (await apiRequest("GET", path + "?from=" + from + "&through=" + through + (team ? "&team=1" : ""))).json(),
    enabled, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
  });
}

export function lunchSummary(row: LunchRecord) {
  if (!row.start) return "No lunch";
  const hour = Number(row.start.slice(0, 2));
  return "Paid lunch · " + (hour % 12 || 12) + row.start.slice(2) + (hour < 12 ? " AM" : " PM") + " · " + row.minutes + " min";
}

type Shift = { currentEntryId: string; notes?: string; workTypeChange?: WorkTypeChange };
type FormProps = {
  date: string;
  saved?: LunchRecord;
  shift?: Shift;
  close: () => void;
};

function LunchForm({ date, saved, shift, close }: FormProps) {
  const id = useId();
  const client = useQueryClient();
  const { toast } = useToast();
  // Keep the version that was opened even if a background refresh arrives mid-edit.
  const [expectedVersion] = useState(saved?.version ?? 0);
  const [start, setStart] = useState(saved?.start ?? "");
  const [none, setNone] = useState(saved?.minutes === 0);
  const [choice, setChoice] = useState<(typeof choices)[number]>(() =>
    !saved?.minutes ? 20 : choices.find(value => value === saved.minutes) ?? "custom");
  const [custom, setCustom] = useState(saved && choice === "custom" ? String(saved.minutes) : "");
  const minutes = none ? 0 : choice === "custom" ? Number(custom) : choice;
  const valid = none || Boolean(start && Number.isInteger(minutes) && minutes > 0 && minutes <= 1440);
  const busy = useClockBusy();
  const save = useMutation({
    ...clockAction,
    mutationFn: (answer: LunchAnswer | undefined) => shift
      ? apiRequest("POST", "/api/time-entries/clock-out", { ...shift, paidLunch: answer })
      : apiRequest("PUT", path, answer),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [path] });
      if (shift) {
        client.setQueryData(["/api/time-entries/active"], null);
        for (const key of ["/api/time-entries", "/api/time-entries/active", "/api/admin/time-entries"]) {
          void client.invalidateQueries({ queryKey: [key] });
        }
      }
      close();
      toast({ title: shift ? "Clocked out" : "Lunch saved" });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: [path] });
      if (shift) void client.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
    },
  });
  return <>
    <LayoutStack>
      <LayoutRow>
        <Checkbox id={id + "-none"} checked={none} disabled={save.isPending}
          data-testid="no-lunch" onCheckedChange={checked => setNone(checked === true)} />
        <Label htmlFor={id + "-none"}>No lunch</Label>
      </LayoutRow>
      {!none && <>
        <FieldStack>
          <Label htmlFor={id + "-start"}>Lunch start (Eastern)</Label>
          <Input id={id + "-start"} data-testid="lunch-start" type="time" value={start}
            disabled={save.isPending} onChange={e => setStart(e.target.value)} />
        </FieldStack>
        <FieldStack className="@container">
          <Label id={id + "-minutes"}>Minutes</Label>
          <div role="group" aria-labelledby={id + "-minutes"} className={peerRow("columns") + " grid-cols-2 gap-1 @min-[15rem]:grid-cols-4"}>
            {choices.map(value => <Button key={value} type="button" size="sm" inset="tight"
              variant={choice === value ? "secondary" : "outline"} aria-pressed={choice === value}
              disabled={save.isPending} data-testid={"lunch-" + value} onClick={() => setChoice(value)}>
              {choice === value && value !== "custom" && <Check aria-hidden="true" />}
              {value === "custom" ? "Custom" : value}
            </Button>)}
          </div>
        </FieldStack>
        {choice === "custom" && <FieldStack>
          <Label htmlFor={id + "-custom"}>Custom minutes</Label>
          <Input id={id + "-custom"} data-testid="custom-minutes" type="number" inputMode="numeric"
            min={1} max={1440} value={custom} disabled={save.isPending} onChange={e => setCustom(e.target.value)} />
        </FieldStack>}
      </>}
      {save.isError && <p className="text-small text-danger" role="alert">
        {save.error instanceof OfflineClockAction ? save.error.message :
          save.error.message.includes("work_type_conflict") ? "Remove the work type tag from the new note and try again." :
          save.error.message.includes("work_type_changed") ? "The saved work type changed. Close this window and check your selection." :
          save.error.message.startsWith("409") ? "The record changed. Reopen it to check the latest time." :
          save.error.message.startsWith("400") ? "Choose a lunch within your working hours, outside unpaid breaks." :
            "Couldn’t confirm the save. Check your timesheet and try again."}
      </p>}
    </LayoutStack>
    <DialogFooter layout="compact">
      {shift && <Button variant="outline" inset="compact" disabled={busy} data-testid="clock-out-later"
        onClick={() => save.mutate(undefined)}>Skip &amp; clock out</Button>}
      <Button inset="compact" data-testid="save-lunch" disabled={!valid || busy}
        onClick={() => save.mutate({ date, start: none ? null : start, minutes, expectedVersion })}>
        {save.isPending ? "Saving…" : shift ? "Save & clock out" : "Save"}
      </Button>
    </DialogFooter>
  </>;
}

export function LunchDialog({ date, shift, saved, children }: Omit<FormProps, "close"> & { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const current = useLunches(date, date, false, !!shift);
  const close = () => setOpen(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>{children}</DialogTrigger>
    <DialogContent closeFirst viewport="dynamic" inset="compact" className="max-w-sm grid-cols-[minmax(0,1fr)]">
      <DialogHeader>
        <DialogTitle>{shift ? "Clock out" : "Paid lunch"} · {new Date(date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}</DialogTitle>
        <DialogDescription>Lunch is already paid. {shift ? "You can add it later on your timesheet." : "Changing it keeps your hours the same."}</DialogDescription>
      </DialogHeader>
      <LunchForm date={date} saved={saved ?? current.data?.[0]} shift={shift} close={close} />
    </DialogContent>
  </Dialog>;
}

export function EditLunch({ date, saved }: Pick<FormProps, "date" | "saved">) {
  const { data } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, shellClient);
  if (!atLeast(data?.user?.access.timeclock ?? "none", "edit")) return saved ? <span className="text-label">{lunchSummary(saved)}</span> : null;
  const label = !saved ? "Add lunch" : saved.lunchNeedsReview ? "Check lunch" :
    saved.minutes ? "Lunch · " + saved.minutes + "m" : "No lunch";
  return <LunchDialog date={date} saved={saved}>
    <Button surface="cell" data-tap="inline" className="self-stretch" data-testid={"edit-lunch-" + date}
      aria-label={saved?.lunchNeedsReview ? "Check lunch for " + date + ". " + lunchSummary(saved) :
        (saved ? "Edit " + lunchSummary(saved) : "Add paid lunch") + " for " + date}>
      <span className={"text-label font-medium " + (saved?.lunchNeedsReview ? "text-warn" : "text-brand-ink")}>
        {label}
      </span>
    </Button>
  </LunchDialog>;
}
