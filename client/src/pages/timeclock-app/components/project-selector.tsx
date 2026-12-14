import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, MapPin, Plus, Search } from "lucide-react";
import type { Project } from "@shared/schema/timeclock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/pages/timeclock-app/lib/utils";

interface ProjectSelectorProps {
  projects: Project[];
  value?: string;
  onValueChange: (projectId: string, project?: Project) => void;
  selectedProject?: Project;
  onAddProject?: (search: string) => void;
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
  addTestId?: string;
  triggerTestId?: string;
  className?: string;
}

// Each job is a list row (D-45): the customer's name over one meta line with the address.
function ProjectDetails({ project }: { project: Project }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[15px] font-semibold leading-[22px] text-ink">{project.clientName || project.name}</div>
      {project.address && (
        <div className="flex items-center gap-1 text-small text-ink-muted">
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{project.address}</span>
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
  onAddProject,
  allowClear = false,
  clearLabel = "No project",
  compact = false,
  includeInactive = false,
  collapseOnSelect = false,
  resetKey,
  placeholder = "Select a project...",
  searchPlaceholder = "Search projects...",
  emptyMessage = "No active projects found",
  testIdPrefix = "project",
  searchTestId,
  addTestId,
  triggerTestId,
  className,
}: ProjectSelectorProps) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const selected = selectedProject || projects.find((project) => project.id === value);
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
    .filter((project) => includeInactive || project.status === "active" || project.id === value)
    .filter((project) => {
      if (!normalizedSearch) return true;
      return [project.clientName, project.name, project.address]
        .some((text) => text?.toLocaleLowerCase().includes(normalizedSearch));
    })
    .sort((a, b) => (a.clientName || a.name).localeCompare(b.clientName || b.name)),
  [projects, value, normalizedSearch, includeInactive]);

  const selectProject = (project: Project) => {
    onValueChange(project.id, project);
    setSearch("");
    setOpen(false);
  };

  const exactMatch = projects.some((project) =>
    (project.clientName || project.name).trim().toLocaleLowerCase() === normalizedSearch
  );

  const options = (
    <>
      {allowClear && (
        <button
          type="button"
          onClick={() => {
            onValueChange("");
            setSearch("");
            setOpen(false);
          }}
          className={cn(
            "flex min-h-11 w-full items-center border-b border-line px-4 py-2 text-left text-[15px] text-ink transition-colors hover:bg-surface-sunk/60",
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
              "flex min-h-11 w-full items-center justify-between gap-2 border-b border-line px-4 py-2 text-left transition-colors last:border-b-0 hover:bg-surface-sunk/60 active:bg-surface-sunk",
              isSelected && "bg-brand-soft hover:bg-brand-soft",
            )}
            data-testid={`${testIdPrefix}-${project.id}`}
          >
            <ProjectDetails project={project} />
            {isSelected && <Check className="h-4 w-4 shrink-0 text-brand" />}
          </button>
        );
      })}
      {onAddProject && normalizedSearch && !exactMatch && (
        <button
          type="button"
          onClick={() => onAddProject(search.trim())}
          className="flex min-h-11 w-full items-center gap-2 px-4 py-2 text-left text-[15px] font-medium text-brand transition-colors hover:bg-surface-sunk/60"
          data-testid={addTestId || `${testIdPrefix}-add`}
        >
          <Plus className="h-4 w-4" />
          Add new project &quot;{search.trim()}&quot;
        </button>
      )}
      {choices.length === 0 && !(onAddProject && normalizedSearch) && (
        <div className="px-4 py-3 text-center text-small text-ink-muted">{emptyMessage}</div>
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
          placeholder={searchPlaceholder}
          className="pl-9"
          data-testid={searchTestId || `${testIdPrefix}-search`}
        />
      </div>
      <div className={cn("overflow-y-auto rounded-xl border border-line bg-surface shadow-card", collapseOnSelect ? "max-h-[136px] sm:max-h-44" : "max-h-44")}>{options}</div>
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
        <PopoverContent className="w-[--radix-popover-trigger-width] p-2" align="start">
          {picker}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {selected && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 rounded-xl border border-brand bg-brand-soft px-4 py-2" data-testid={`${testIdPrefix}-selected`}>
          <ProjectDetails project={selected} />
          {collapseOnSelect ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-9 text-brand"
              aria-expanded={open}
              onClick={() => {
                setSearch("");
                setOpen(!open);
              }}
              data-testid={`${testIdPrefix}-change`}
            >
              {open ? "Cancel" : "Change project"}
            </Button>
          ) : <Check className="h-4 w-4 shrink-0 text-brand" />}
        </div>
      )}
      {(!collapseOnSelect || !selected || open) && picker}
    </div>
  );
}