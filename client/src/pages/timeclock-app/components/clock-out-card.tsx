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
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { ClockInInput, TimeEntryWithProject, ManualEntryInput, Project } from "@shared/schema/timeclock";
import { ClockOutRequestDialog } from "./clock-out-request-dialog";
import { ManualEntryDialog } from "./manual-entry-dialog";
import { useRecordDay } from "@/pages/timeclock-app/hooks/use-record-day";

const LateClockInDialog = lazy(() =>
  import("@/pages/timeclock-app/components/late-clock-in-dialog").then(m => ({ default: m.LateClockInDialog }))
);

interface ClockOutCardProps {
  onClockOut: (notes?: string) => void;
  isLoading?: boolean;
  activeShift: TimeEntryWithProject;
  projects?: Project[];
  userRole?: string | null;
  onOpenLeave?: () => void;
}

export function ClockOutCard({ onClockOut, isLoading, activeShift, projects = [], userRole, onOpenLeave }: ClockOutCardProps) {
  const { toast } = useToast();
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const [clockOutRequestDialogOpen, setClockOutRequestDialogOpen] = useState(false);
  const [lateClockInDialogOpen, setLateClockInDialogOpen] = useState(false);
  const [recordDayDialogOpen, setRecordDayDialogOpen] = useState(false);
  
  const isOnBreak = !!activeShift.breakStartTime;

  useEffect(() => {
    setNotes("");
    setShowNotes(false);
  }, [activeShift.id]);

  const switchMutation = useMutation({
    mutationFn: async (data: ClockInInput) => {
      const res = await apiRequest("POST", "/api/time-entries/switch", {
        ...data,
        currentEntryId: activeShift.id,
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
      toast({ title: "Could not switch activity", description: error.message, variant: "destructive" });
    },
  });

  const startBreakMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/time-entries/start-break");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
    },
  });

  const recordDayMutation = useRecordDay(userRole);

  const endBreakMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/time-entries/end-break");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
    },
  });

  const handleBreakToggle = () => {
    if (isOnBreak) {
      endBreakMutation.mutate();
    } else {
      startBreakMutation.mutate();
    }
  };

  const isBreakPending = startBreakMutation.isPending || endBreakMutation.isPending;
  const busy = !!isLoading || isBreakPending || switchMutation.isPending;

  // D-47 clean-up: one flat surface under the status line; Switch activity, a note row, Take a Break and Clock Out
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
          onSwitch={data => switchMutation.mutate(data)}
        />
        <div>
          <Label className="flex min-h-9 w-fit cursor-pointer items-center gap-2 text-[14px] font-normal text-ink">
            <Checkbox
              checked={showNotes}
              disabled={busy}
              onCheckedChange={checked => {
                setShowNotes(checked === true);
                if (checked !== true) setNotes("");
              }}
              data-testid="checkbox-clock-out-notes"
            />
            Add a note
          </Label>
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
            className="min-w-0 gap-1.5 px-3"
            onClick={handleBreakToggle}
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
                <Coffee />
                {isBreakPending ? "Starting Break..." : "Take a Break"}
              </>
            )}
          </Button>

          <Button
            variant="destructive"
            size="lg"
            className="min-w-0 px-3"
            onClick={() => onClockOut(notes || undefined)}
            disabled={busy}
            data-testid="button-clock-out"
          >
            {isLoading ? "Clocking Out..." : "Clock Out"}
          </Button>
        </div>
      </div>

      <div className="-mx-4 -mb-2 mt-3 flex items-center justify-between gap-2 border-t border-line px-2 pt-1.5">
        {onOpenLeave ? (
          <Button type="button" variant="ghost" size="sm" className="gap-1.5 px-2 text-brand [&_svg]:size-3.5" onClick={onOpenLeave} data-testid="button-location-leave">
            <CalendarPlus />
            PTO / Sick
          </Button>
        ) : <span />}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 px-2 text-brand [&_svg]:size-3.5"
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
