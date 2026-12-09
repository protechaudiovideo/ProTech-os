import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Textarea } from "@/pages/timeclock-app/components/ui/textarea";
import { Label } from "@/pages/timeclock-app/components/ui/label";
import { Checkbox } from "@/pages/timeclock-app/components/ui/checkbox";
import { SwitchActivity } from "@/pages/timeclock-app/components/switch-activity";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/timeclock-app/components/ui/dropdown-menu";
import { LogOut, LogIn, Pause, Play, Coffee, Clock, CalendarPlus } from "lucide-react";
import { useState, useEffect, lazy, Suspense } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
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

  return (
    <Card className="border-2 border-destructive/20" data-testid="card-clock-out">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Clock className="h-5 w-5" />
          Current Shift
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        <SwitchActivity
          key={activeShift.id}
          activeShift={activeShift}
          projects={projects}
          userRole={userRole}
          disabled={busy}
          switching={switchMutation.isPending}
          onSwitch={data => switchMutation.mutate(data)}
        />
        {onOpenLeave && (
          <Button type="button" variant="outline" size="sm" className="min-h-11 gap-2 border-sky-300 bg-sky-100 text-sky-900 hover:bg-sky-200 hover:border-sky-400 dark:border-sky-500 dark:bg-sky-900 dark:text-sky-100 dark:hover:bg-sky-800" onClick={onOpenLeave} data-testid="button-location-leave">
            <CalendarPlus className="h-4 w-4" />
            PTO / Sick
          </Button>
        )}
        <div className="space-y-2">
          <Label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-sm">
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
          <p className="text-xs text-muted-foreground">Saved with this activity when you switch or clock out.</p>
          <Textarea
            id="clock-out-notes"
            aria-label="Notes for this activity"
            placeholder="Add any notes about this shift..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="resize-none h-20"
            data-testid="input-clock-out-notes"
            disabled={busy}
          />
          </>}
        </div>
        
        <Button
          variant={isOnBreak ? "default" : "outline"}
          className="w-full h-10 gap-2"
          onClick={handleBreakToggle}
          disabled={busy}
          data-testid="button-break-toggle"
        >
          {isOnBreak ? (
            <>
              <Play className="h-4 w-4" />
              {isBreakPending ? "Resuming..." : "Resume Work"}
            </>
          ) : (
            <>
              <Coffee className="h-4 w-4" />
              {isBreakPending ? "Starting Break..." : "Take a Break"}
            </>
          )}
        </Button>
        
        <Button
          variant="destructive"
          className="w-full h-10"
          onClick={() => onClockOut(notes || undefined)}
          disabled={busy}
          data-testid="button-clock-out"
        >
          {isLoading ? "Clocking Out..." : "Clock Out"}
        </Button>

        <div className="flex items-center justify-center gap-2">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="w-full h-9 text-muted-foreground text-xs gap-1.5"
              data-testid="button-time-change-menu"
              disabled={busy}
            >
              <Clock className="h-3.5 w-3.5" />
              Time Change
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="z-[200]">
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
      </CardContent>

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
    </Card>
  );
}
