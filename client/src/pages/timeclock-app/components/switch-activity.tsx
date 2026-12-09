import { useEffect, useState } from "react";
import { Building2, Laptop, HardHat, Wrench, Car, Users, Loader2 } from "lucide-react";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { ProjectSelector } from "@/pages/timeclock-app/components/project-selector";
import { cn, getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import type { ClockInInput, LocationType, Project, TimeEntryWithProject } from "@shared/schema/timeclock";

const options = [
  { type: "drive", label: "Drive Time", icon: Car },
  { type: "warehouse", label: "Warehouse", icon: Building2 },
  { type: "on-site", label: "On-Site", icon: HardHat },
  { type: "service-call", label: "Service Call", icon: Wrench },
  { type: "remote", label: "Remote", icon: Laptop },
  { type: "consultation", label: "Consultation", icon: Users },
] as const;

export function SwitchActivity({ activeShift, projects, disabled, switching, onSwitch, userRole }: {
  activeShift: TimeEntryWithProject;
  projects: Project[];
  disabled: boolean;
  switching: boolean;
  onSwitch: (data: ClockInInput) => void;
  userRole?: string | null;
}) {
  const remoteOnly = userRole === "manager";
  const [target, setTarget] = useState<LocationType>();
  const [projectId, setProjectId] = useState("");
  const [coords, setCoords] = useState<{ latitude: number; longitude: number }>();

  useEffect(() => {
    if (remoteOnly) {
      setTarget(undefined);
      setProjectId("");
    }
  }, [remoteOnly]);

  useEffect(() => {
    let cancelled = false;
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) => {
        if (!cancelled) setCoords({ latitude: coords.latitude, longitude: coords.longitude });
      },
      () => { /* Switching still works when GPS permission is unavailable. */ },
      { timeout: 5000, maximumAge: 30000 },
    );
    return () => { cancelled = true; };
  }, []);

  const chooseLocation = (locationType: LocationType) => {
    if (remoteOnly && locationType !== "remote") return;
    setTarget(locationType);
    setProjectId("");
    if (!["on-site", "service-call", "consultation"].includes(locationType)) {
      onSwitch({ locationType, ...coords });
    }
  };
  const requiresProject = !remoteOnly && target && ["on-site", "service-call", "consultation"].includes(target);
  const selectedProject = projects.find(project => project.id === projectId);
  const sameActivity = target === activeShift.locationType && projectId === activeShift.projectId;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2" data-testid="switch-activity">
      <legend className="mb-1 text-sm font-semibold">Switch activity</legend>
      <p className="text-xs text-muted-foreground">
        Ends this entry and starts the next automatically.
        {activeShift.breakStartTime && " Switching also ends your break."}
      </p>
      <div className="grid grid-cols-2 gap-2">
         {options.filter(option => !remoteOnly || option.type === "remote").map(({ type, label, icon: Icon }) => {
          const current = activeShift.locationType === type;
          const projectBased = ["on-site", "service-call", "consultation"].includes(type);
          return (
            <button
              key={type}
              type="button"
              disabled={disabled || (current && !projectBased)}
              onClick={() => chooseLocation(type)}
              aria-pressed={target ? target === type : current}
              data-testid={`button-switch-${type}`}
              className={cn(
                "flex min-w-0 min-h-11 items-center justify-center gap-2 rounded-md border-2 px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50",
                (target ? target === type : current) ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </button>
          );
        })}
      </div>
      {requiresProject && (
        <div className="space-y-2" data-testid="switch-project-picker">
          <p className="text-sm font-medium">Select project/job</p>
          <ProjectSelector
            projects={projects}
            value={projectId}
            onValueChange={setProjectId}
            collapseOnSelect
            testIdPrefix="switch-project"
            searchTestId="input-switch-project-search"
          />
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => { setTarget(undefined); setProjectId(""); }}
              data-testid="button-cancel-switch"
            >Cancel</Button>
            <Button
              type="button"
              className="min-w-0 flex-1 px-2"
              disabled={disabled || !selectedProject || sameActivity}
              data-testid="button-confirm-switch"
              onClick={() => onSwitch({
                locationType: target!,
                projectId,
                address: selectedProject?.address || undefined,
                ...coords,
              })}
            >
              {switching ? "Switching..." : `Switch to ${getLocationLabel(target!)}`}
            </Button>
          </div>
          {sameActivity && <p className="text-xs text-muted-foreground">You’re already working on this project.</p>}
        </div>
      )}
      {switching && <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Switching activity…</p>}
    </fieldset>
  );
}