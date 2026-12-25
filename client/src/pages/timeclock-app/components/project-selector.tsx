import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, MapPin, Search } from "lucide-react";
import type { Project } from "@shared/schema/timeclock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/pages/timeclock-app/lib/utils";

// The API can retain historical or unresolved jobs for reporting without
// offering them on new shifts. The server checks eligibility again on save.
export type TimeclockJob = Project & { selectable?: boolean; selectionIssue?: string | null };

export function canSelect(project: TimeclockJob) {
  return project.status === "active" && project.selectable !== false;
}

export function selectedJob(projects: Project[], id?: string | null) {
  return projects.find(project => project.id === id && canSelect(project));
}

interface ProjectSelectorProps {
  projects: Project[];
  value?: string;
  onValueChange: (projectId: string, project?: Project) => void;
  selectedProject?: Project;
  allowClear?: boolean;
  clearLabel?: string;
  compact?: boolean;
  includeInactive?: boolean;
  collapseOnSelect?: boolean;
  resetKey?: string | number | boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  testIdPrefix?: string;
  searchTestId?: string;
  triggerTestId?: string;
  className?: string;
}

function ProjectDetails({ project }: { project: Project }) {
  return (
    // D-51: names and addresses wrap (up to two lines) instead of ending in "…", so the job can be told apart.
    <div className="min-w-0 whitespace-normal">
      <div className="line-clamp-2 break-words text-[14px] font-medium leading-5 text-ink [overflow-wrap:anywhere]">{project.clientName || project.name}</div>
      {project.address && (
        <div className="flex items-start gap-1 text-[12px] leading-4 text-ink-muted">
          <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere]">{project.address}</span>
        </div>
      )}
    </div>
  );
}

export function ProjectSelector({
  projects,
  value,
  onValueChange,
  selectedProject,
  allowClear = false,
  clearLabel = "No project",
  compact = false,
  includeInactive = false,
  collapseOnSelect = false,
  resetKey,
  placeholder = "Select a project...",
  searchPlaceholder = "Search projects...",
  emptyMessage = includeInactive ? "No matching projects" : "No matching jobs. Check the client or address, or ask a manager.",
  testIdPrefix = "project",
  searchTestId,
  triggerTestId,
  className,
}: ProjectSelectorProps) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const selected = selectedProject ?? (includeInactive ? projects.find(project => project.id === value) : selectedJob(projects, value));
  const normalizedSearch = search.trim().toLocaleLowerCase();

  useEffect(() => {
    setSearch("");
    setOpen(false);
  }, [resetKey]);

  useEffect(() => {
    setOpen(false);
    setSearch("");
  }, [value]);

  const choices = useMemo(() => projects
    .filter((project) => includeInactive || canSelect(project))
    .filter((project) => {
      if (!normalizedSearch) return true;
      return [project.clientName, project.name, project.address]
        .some((text) => text?.toLocaleLowerCase().includes(normalizedSearch));
    })
    .sort((a, b) => (a.clientName || a.name).localeCompare(b.clientName || b.name)),
  [projects, normalizedSearch, includeInactive]);

  const selectProject = (project: Project) => {
    onValueChange(project.id, project);
    setSearch("");
    setOpen(false);
  };

  const options = (
    <>
      {allowClear && (
        <button
          type="button"
          aria-pressed={!value}
          onClick={() => {
            onValueChange("");
            setSearch("");
            setOpen(false);
          }}
          className={cn(
            "w-full border-b border-line px-3 py-2 text-left text-sm transition-colors hover:bg-surface-sunk",
            !value && "bg-brand-soft font-medium text-brand-ink",
          )}
          data-testid={`${testIdPrefix}-clear`}
        >
          {clearLabel}
        </button>
      )}
      {choices.map((project) => {
        const isSelected = project.id === value;
        return (
          <button
            key={project.id}
            type="button"
            onClick={() => selectProject(project)}
            aria-pressed={isSelected}
            className={cn(
              "flex w-full items-start justify-between gap-2 border-b border-line px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-surface-sunk",
              isSelected && "bg-brand-soft",
            )}
            data-testid={`${testIdPrefix}-${project.id}`}
          >
            <ProjectDetails project={project} />
            {isSelected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
          </button>
        );
      })}
      {choices.length === 0 && (
        <div className="p-3 text-center text-[13px] text-ink-muted">{emptyMessage}</div>
      )}
    </>
  );

  const picker = (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          placeholder={searchPlaceholder}
          className="pl-9"
          aria-label="Search projects"
          data-testid={searchTestId || `${testIdPrefix}-search`}
        />
      </div>
      <div className={cn("overflow-y-auto rounded-lg border border-line bg-surface", collapseOnSelect ? "max-h-24 sm:max-h-40" : "max-h-40")}>{options}</div>
    </div>
  );

  if (compact) {
    return (
      <Popover open={open} onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSearch("");
      }}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className={cn("h-auto min-h-9 min-w-0 w-full justify-between gap-2 px-3 py-2 text-left font-normal", className)}
            data-testid={triggerTestId || `${testIdPrefix}-trigger`}
          >
            {selected ? <ProjectDetails project={selected} /> : <span className="text-muted-foreground">{placeholder}</span>}
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) p-2" align="start">
          {picker}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-brand-soft px-3 py-2" data-testid={`${testIdPrefix}-selected`}>
          <div className="min-w-0 flex-1 basis-32 sm:basis-48"><ProjectDetails project={selected} /></div>
          {collapseOnSelect ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={open}
              onClick={() => {
                setSearch("");
                setOpen(!open);
              }}
              data-testid={`${testIdPrefix}-change`}
            >
              {open ? "Cancel" : <span>Change<span className="max-[360px]:sr-only"> project</span></span>}
            </Button>
          ) : <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
        </div>
      )}
      {(!collapseOnSelect || !selected || open) && picker}
    </div>
  );
}
