import { WorkTypeField } from "./work-type-field";
import { withWorkType, workType, type WorkType } from "@shared/timeclock/work-type";
import { useEffect, useState } from "react";
import { Building2, Laptop, HardHat, Wrench, Car, Users, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectSelector, selectedJob, canSelect } from "@/pages/timeclock-app/components/project-selector";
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

export function SwitchActivity({ activeShift, projects, disabled, switching, onSwitch, userRole }: {
  activeShift: TimeEntryWithProject;
  projects: Project[];
  disabled: boolean;
  switching: boolean;
  onSwitch: (data: ClockInInput) => void;
  userRole?: string | null;
}) {
  const remoteOnly = userRole === "manager";
  const [assignRemote, setAssignRemote] = useState(false);
  const [target, setTarget] = useState<LocationType>();
  const [projectId, setProjectId] = useState("");
  const [category, setCategory] = useState<WorkType | null>(null);
  const [coords, setCoords] = useState<{ latitude: number; longitude: number }>();

  useEffect(() => {
    if (remoteOnly) {
      setTarget(undefined);
      setAssignRemote(false);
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

  const chooseLocation = (locationType: LocationType, assignProject = false) => {
    if (remoteOnly && locationType !== "remote") return;
    setCategory(null);
    setTarget(locationType);
    setProjectId("");
    setAssignRemote(assignProject);
    if (!assignProject && !["on-site", "service-call", "consultation"].includes(locationType)) {
      onSwitch({ locationType, ...coords });
    }
  };
  const pickingProject = target && (assignRemote || (!remoteOnly && ["on-site", "service-call", "consultation"].includes(target)));
  const selectedProject = selectedJob(projects, projectId);
  const sameActivity = target === activeShift.locationType && projectId === activeShift.projectId &&
    (!category || category === workType(activeShift.notes));

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2" data-testid="switch-activity">
      <legend className="mb-1.5 flex w-full flex-wrap items-baseline justify-between gap-x-2 text-[12px] leading-4">
        <span className="font-medium text-ink-muted">Switch activity</span>
        {projects.some(canSelect) && (
          <Button
            type="button"
            variant="link"
            size="inline"
            disabled={disabled}
            onClick={() => chooseLocation("remote", true)}
            aria-expanded={assignRemote}
            data-testid="button-switch-remote-project"
          >Remote project</Button>
        )}
        <span className="basis-full text-ink-muted/80">
          Ends this entry and starts the next automatically.
          {activeShift.breakStartTime && " Switching also ends your break."}
        </span>
      </legend>
      <LocationChoices label="Switch activity">
         {options.filter(option => !remoteOnly || option.type === "remote").map(({ type, label, icon }) => {
          const current = activeShift.locationType === type;
          const unassign = type === "remote" && current && !!activeShift.projectId;
          const projectBased = ["on-site", "service-call", "consultation"].includes(type) || unassign;
          return (
            <LocationChoice
              key={type}
              icon={icon}
              label={unassign ? "Remote only" : label}
              disabled={disabled || (current && !projectBased)}
              onClick={() => chooseLocation(type)}
              selected={!assignRemote && !unassign && (target ? target === type : current)}
              data-testid={`button-switch-${type}`}
            />
          );
        })}
      </LocationChoices>
      {pickingProject && (
        <div className="space-y-2" data-testid="switch-project-picker">
          <p className="text-[12px] font-medium leading-4 text-ink-muted">{assignRemote ? "Select remote project" : "Select project/job"}</p>
          <ProjectSelector
            projects={projects}
            value={projectId}
            onValueChange={id => {
              if (id !== projectId) setCategory(null);
              setProjectId(id);
            }}
            collapseOnSelect
            testIdPrefix="switch-project"
            searchTestId="input-switch-project-search"
          />
          {selectedProject && <WorkTypeField id="switch-work-type" value={category} onChange={setCategory} />}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => { setTarget(undefined); setProjectId(""); setAssignRemote(false); }}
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
                notes: category ? withWorkType(undefined, category) : undefined,
                address: assignRemote ? undefined : selectedProject?.address || undefined,
                ...coords,
              })}
            >
              {switching ? "Switching..." : `Switch to ${getLocationLabel(target!)}`}
            </Button>
          </div>
          {sameActivity && <p className="text-xs text-muted-foreground">Choose another project or work type to switch.</p>}
        </div>
      )}
      {switching && <p role="status" className="flex items-center gap-2 text-[12px] text-ink-muted"><Loader2 className="h-3 w-3 animate-spin" />Switching activity…</p>}
    </fieldset>
  );
}