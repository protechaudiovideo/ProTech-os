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
import { LogOut, LogIn, Play, Coffee, Clock, CalendarPlus } from "lucide-react";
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

  // D-45 redesign: the shift's state is the page title above (ClockStatusBanner); here the one primary action,
  // Clock out, comes first with its note, then the break, then switching to another activity and the rest.
  return (
    <section className="w-full min-w-0 space-y-4" data-testid="card-clock-out">
      <div className="space-y-2">
        <Label className="flex min-h-11 w-fit cursor-pointer items-center gap-2.5 px-1 text-[15px] font-medium text-ink">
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
        {showNotes && <>
          <Textarea
            id="clock-out-notes"
            aria-label="Notes for this activity"
            placeholder="Add any notes about this shift..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="h-20 resize-none"
            data-testid="input-clock-out-notes"
            disabled={busy}
          />
          <p className="px-1 text-small text-ink-muted">Saved with this activity when you switch or clock out.</p>
        </>}
        <Button
          size="lg"
          className="min-h-12 w-full text-[17px]"
          onClick={() => onClockOut(notes || undefined)}
          disabled={busy}
          data-testid="button-clock-out"
        >
          {isLoading ? "Clocking out..." : "Clock out"}
        </Button>
        <Button
          variant={isOnBreak ? "secondary" : "outline"}
          className="min-h-11 w-full gap-2"
          onClick={handleBreakToggle}
          disabled={busy}
          data-testid="button-break-toggle"
        >
          {isOnBreak ? (
            <>
              <Play className="h-4 w-4" />
              {isBreakPending ? "Resuming..." : "Resume work"}
            </>
          ) : (
            <>
              <Coffee className="h-4 w-4" />
              {isBreakPending ? "Starting break..." : "Take a break"}
            </>
          )}
        </Button>
      </div>

      <SwitchActivity
        key={activeShift.id}
        activeShift={activeShift}
        projects={projects}
        userRole={userRole}
        disabled={busy}
        switching={switchMutation.isPending}
        onSwitch={data => switchMutation.mutate(data)}
      />

      <div className="flex flex-wrap items-center gap-x-4">
        {onOpenLeave && (
          <button
            type="button"
            onClick={onOpenLeave}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-[15px] font-medium text-brand focus-visible:outline-2 focus-visible:outline-brand"
            data-testid="button-location-leave"
          >
            <CalendarPlus className="h-4 w-4" />
            PTO / Sick
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-[15px] font-medium text-brand focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
              data-testid="button-time-change-menu"
              disabled={busy}
            >
              <Clock className="h-4 w-4" />
              Time change
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="z-[200]">
            <DropdownMenuItem
              onSelect={() => setLateClockInDialogOpen(true)}
              data-testid="menu-item-adjust-clock-in"
            >
              <LogIn className="h-4 w-4 mr-2" />
              Adjust clock-in
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setClockOutRequestDialogOpen(true)}
              data-testid="menu-item-adjust-clock-out"
            >
              <LogOut className="h-4 w-4 mr-2" />
              Adjust clock-out
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setRecordDayDialogOpen(true)}
              data-testid="menu-item-record-day"
            >
              <CalendarPlus className="h-4 w-4 mr-2" />
              Record a day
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
    </section>
  );
}
