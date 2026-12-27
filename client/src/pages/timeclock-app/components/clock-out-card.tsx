import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { LunchDialog } from "./paid-lunch";
import { canChooseWorkType, leadingWorkTag, workTypes, type WorkType, type WorkTypeChange } from "@shared/timeclock/work-type";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LayoutRow } from "@/components/ui/layout-stack";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { SwitchActivity } from "@/pages/timeclock-app/components/switch-activity";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LogOut, LogIn, Pause, Play, Coffee, Clock, CalendarPlus } from "lucide-react";
import { useState, useEffect, lazy, Suspense } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient, clockAction, clockActionMessage, OfflineClockAction, useClockBusy } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { ClockInInput, TimeEntryWithProject, ManualEntryInput, Project } from "@shared/schema/timeclock";
import { ClockOutRequestDialog } from "./clock-out-request-dialog";
import { ManualEntryDialog } from "./manual-entry-dialog";
import { useRecordDay } from "@/pages/timeclock-app/hooks/use-record-day";

const LateClockInDialog = lazy(() =>
  import("@/pages/timeclock-app/components/late-clock-in-dialog").then(m => ({ default: m.LateClockInDialog }))
);

interface ClockOutCardProps {
  activeShift: TimeEntryWithProject;
  projects?: Project[];
  userRole?: string | null;
  onOpenLeave?: () => void;
}

export function ClockOutCard({ activeShift, projects = [], userRole, onOpenLeave }: ClockOutCardProps) {
  const { toast } = useToast();
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const [change, setChange] = useState<WorkTypeChange>();
  const savedType = leadingWorkTag(activeShift.notes)?.key ?? null;
  const selected = change ? change.selected : savedType;
  const canChoose = canChooseWorkType(activeShift.locationType);
  const workTypeChange = canChoose ? change : undefined;
  const [clockOutRequestDialogOpen, setClockOutRequestDialogOpen] = useState(false);
  const [lateClockInDialogOpen, setLateClockInDialogOpen] = useState(false);
  const [recordDayDialogOpen, setRecordDayDialogOpen] = useState(false);
  
  const isOnBreak = !!activeShift.breakStartTime;

  useEffect(() => {
    setNotes("");
    setShowNotes(false);
    setChange(undefined);
  }, [activeShift.id]);

  const switchMutation = useMutation({
    ...clockAction,
    mutationFn: async (data: ClockInInput) => {
      const res = await apiRequest("POST", "/api/time-entries/switch", {
        ...data,
        currentEntryId: activeShift.id,
        workTypeChange,
        previousNotes: showNotes ? notes.trim() || undefined : undefined,
      });
      return res.json();
    },
    onSuccess: ({ entry }) => {
      queryClient.setQueryData(["/api/time-entries/active"], {
        ...entry,
        project: projects.find(project => project.id === entry.projectId) || null,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/time-entries"] });
      toast({ title: "Activity switched", description: "Your previous entry ended and the new one has started." });
    },
    onError: (error: Error) => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      if (error instanceof OfflineClockAction) return;
      toast({ title: "Could not switch activity", description: clockActionMessage(error), variant: "destructive" });
    },
  });

  const recordDayMutation = useRecordDay(userRole);

  const changeBreak = useMutation({
    ...clockAction,
    mutationFn: () => apiRequest("POST", isOnBreak ? "/api/time-entries/end-break" : "/api/time-entries/start-break", {
      currentEntryId: activeShift.id,
      expectedBreakStartTime: activeShift.breakStartTime ?? undefined,
    }),
    onError: (error: Error) => {
      if (error instanceof OfflineClockAction) return;
      toast({ title: "Couldn’t confirm your break", description: clockActionMessage(error), variant: "destructive" });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] }),
  });

  const isBreakPending = changeBreak.isPending;
  const busy = useClockBusy();
  const actionError = changeBreak.error ?? switchMutation.error;

  // D-47 clean-up: one flat surface under the status line; Switch activity, a note row, Unpaid break and Clock Out
  // side by side, then PTO / Sick and Time Change in a small bottom row.
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card" data-testid="card-clock-out">
      <div className="space-y-3">
        <SwitchActivity
          key={activeShift.id}
          activeShift={activeShift}
          projects={projects}
          userRole={userRole}
          disabled={busy}
          switching={switchMutation.isPending}
          offlineMessage={actionError instanceof OfflineClockAction ? actionError.message : undefined}
          onSwitch={data => { changeBreak.reset(); switchMutation.mutate(data); }}
        />
        <div>
          <LayoutRow wrap={false} className="@container justify-between">
            <Label className="flex min-h-9 shrink-0 cursor-pointer items-center gap-2 text-control font-normal text-ink">
              <Checkbox
                checked={showNotes}
                disabled={busy}
                onCheckedChange={checked => {
                  setShowNotes(checked === true);
                  if (checked !== true) setNotes("");
                }}
                data-testid="checkbox-clock-out-notes"
              />
              <span className={canChoose ? "@max-[15rem]:hidden" : undefined}>Add a note</span>
              {canChoose && <span className="@min-[15rem]:hidden">Note</span>}
            </Label>
            {canChoose && <Select value={selected ?? "none"} disabled={busy} onValueChange={value => {
              const next = value === "none" ? null : value as WorkType;
              setChange(next === savedType ? undefined : { expected: savedType, selected: next });
            }}>
              <SelectTrigger aria-label="Work type (optional)" density="compact" inset="compact" className="@min-[18rem]:max-w-1/2">
                <SelectValue>
                  {selected === "troubleshooting" ? <>
                    <span className="@max-[15rem]:hidden">Troubleshooting</span>
                    <span className="@min-[15rem]:hidden">Troubleshoot</span>
                  </> : selected === "pm" ? "Project mgmt." : selected ? workTypes[selected] : "Work type"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="none">No work type</SelectItem>
                {Object.entries(workTypes).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>}
          </LayoutRow>
          {showNotes && <div className="space-y-1">
          <p className="text-[12px] leading-4 text-ink-muted">Saved with this activity when you switch or clock out.</p>
          <Textarea
            id="clock-out-notes"
            aria-label="Notes for this activity"
            placeholder="Add any notes about this shift..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="h-16 resize-none"
            data-testid="input-clock-out-notes"
            disabled={busy}
          />
          </div>}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button
            variant={isOnBreak ? "default" : "outline"}
            size="lg"
            className="min-w-0" inset="compact"
            onClick={() => { switchMutation.reset(); changeBreak.mutate(); }}
            disabled={busy}
            data-testid="button-break-toggle"
          >
            {isOnBreak ? (
              <>
                <Play />
                {isBreakPending ? "Resuming..." : "Resume Work"}
              </>
            ) : (
              <>
                <Coffee className="hidden sm:block" />
                {isBreakPending ? "Starting…" : "Unpaid break"}
              </>
            )}
          </Button>

          <LunchDialog key={activeShift.id} date={getPayrollDateKey(activeShift.clockInTime)}
            shift={{ currentEntryId: activeShift.id, notes: notes || undefined, workTypeChange }}>
            <Button variant="destructive" size="lg" className="min-w-0" disabled={busy} data-testid="button-clock-out">
              Clock Out
            </Button>
          </LunchDialog>
        </div>
      </div>

      <div className="-mx-4 -mb-2 mt-3 flex items-center justify-between gap-2 border-t border-line px-2 pt-1.5">
        {onOpenLeave ? (
          <Button type="button" variant="ghost" size="sm" inset="compact" tone="brand" className="gap-1.5" onClick={onOpenLeave} data-testid="button-location-leave">
            <CalendarPlus />
            PTO / Sick
          </Button>
        ) : <span />}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              inset="compact" tone="brand" className="gap-1.5"
              data-testid="button-time-change-menu"
              disabled={busy}
            >
              <Clock />
              Time Change
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="z-[200]">
            <DropdownMenuItem
              onSelect={() => setLateClockInDialogOpen(true)}
              data-testid="menu-item-adjust-clock-in"
            >
              <LogIn className="h-4 w-4 mr-2" />
              Adjust Clock-In
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setClockOutRequestDialogOpen(true)}
              data-testid="menu-item-adjust-clock-out"
            >
              <LogOut className="h-4 w-4 mr-2" />
              Adjust Clock-Out
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setRecordDayDialogOpen(true)}
              data-testid="menu-item-record-day"
            >
              <CalendarPlus className="h-4 w-4 mr-2" />
              Record a Day
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ClockOutRequestDialog
        open={clockOutRequestDialogOpen}
        onOpenChange={setClockOutRequestDialogOpen}
        timeEntryId={activeShift.id}
        originalClockOutTime={null}
        userRole={userRole}
      />

      {lateClockInDialogOpen && (
        <Suspense fallback={null}>
          <LateClockInDialog
            open={lateClockInDialogOpen}
            onOpenChange={setLateClockInDialogOpen}
            timeEntryId={activeShift.id}
            userRole={userRole}
          />
        </Suspense>
      )}

      <ManualEntryDialog
        projects={projects}
        userRole={userRole}
        onSubmit={(data) => recordDayMutation.mutate(data)}
        isLoading={recordDayMutation.isPending}
        open={recordDayDialogOpen}
        onOpenChange={setRecordDayDialogOpen}
      />
    </div>
  );
}
