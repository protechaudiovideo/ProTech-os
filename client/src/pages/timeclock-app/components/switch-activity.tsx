import { useEffect, useState } from "react";
import { Building2, Laptop, HardHat, Wrench, Car, Users, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectSelector, selectedJob } from "@/pages/timeclock-app/components/project-selector";
import { getLocationLabel } from "@/pages/timeclock-app/lib/utils";
import { LocationChoice, LocationChoices } from "@/pages/timeclock-app/components/location-choices";
import type { ClockInInput, LocationType, Project, TimeEntryWithProject } from "@shared/schema/timeclock";

const options = [
  { type: "drive", label: "Drive Time", icon: Car },
  { type: "warehouse", label: "Warehouse", icon: Building2 },
  { type: "on-site", label: "On-Site", icon: HardHat },
  { type: "service-call", label: "Service Call", icon: Wrench },
  { type: "remote", label: "Remote", icon: Laptop },
  { type: "consultation", label: "Consultation", icon: Users },
] as const;

export function SwitchActivity({ activeShift, projects, disabled, switching, offlineMessage, onSwitch, userRole }: {
  activeShift: TimeEntryWithProject;
  projects: Project[];
  disabled: boolean;
  switching: boolean;
  offlineMessage?: string;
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
    // Selecting a project may happen hours after the shift began.
    if (target && !["on-site", "service-call", "consultation"].includes(target)) return;
    setCoords(undefined);
    let cancelled = false;
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) => {
        if (!cancelled) setCoords({ latitude: coords.latitude, longitude: coords.longitude });
      },
      () => { /* Switching still works when GPS permission is unavailable. */ },
      { timeout: 5000, maximumAge: 30000 },
    );
    return () => { cancelled = true; };
  }, [target]);

  const chooseLocation = (locationType: LocationType) => {
    if (remoteOnly && locationType !== "remote") return;
    setProjectId("");
    if (!["on-site", "service-call", "consultation"].includes(locationType)) {
      // Keep the saved activity highlighted if the immediate switch fails.
      setTarget(undefined);
      onSwitch({ locationType, ...coords });
    } else {
      setTarget(locationType);
    }
  };
  const requiresProject = !remoteOnly && target && ["on-site", "service-call", "consultation"].includes(target);
  const selectedProject = selectedJob(projects, projectId);
  const sameActivity = target === activeShift.locationType && projectId === activeShift.projectId;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2" data-testid="switch-activity">
      <legend className="mb-1.5 flex w-full flex-wrap items-baseline justify-between gap-x-2 text-[12px] leading-4">
        <span className="font-medium text-ink-muted">Switch activity</span>
        <span className="text-ink-muted/80">
          {offlineMessage ? <span role="alert" className="text-danger">{offlineMessage}</span> :
            "Ends this entry and starts the next automatically."}
          {activeShift.breakStartTime && " Switching also ends your break."}
        </span>
      </legend>
      <LocationChoices label="Switch activity">
         {options.filter(option => !remoteOnly || option.type === "remote").map(({ type, label, icon }) => {
          const current = activeShift.locationType === type;
          const projectBased = ["on-site", "service-call", "consultation"].includes(type);
          return (
            <LocationChoice
              key={type}
              icon={icon}
              label={label}
              disabled={disabled || (current && !projectBased)}
              onClick={() => chooseLocation(type)}
              selected={target ? target === type : current}
              data-testid={`button-switch-${type}`}
            />
          );
        })}
      </LocationChoices>
      {requiresProject && (
        <div className="space-y-2" data-testid="switch-project-picker">
          <p className="text-[12px] font-medium leading-4 text-ink-muted">Select project/job</p>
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
              inset="compact" className="min-w-0 flex-1"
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
      {switching && <p role="status" className="flex items-center gap-2 text-[12px] text-ink-muted"><Loader2 className="h-3 w-3 animate-spin" />Switching activity…</p>}
    </fieldset>
  );
}
