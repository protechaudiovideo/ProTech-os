import { LayoutRow } from '@/components/ui/layout-stack';
import { Table } from '@/components/ui/table';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuItem, DropdownMenuContent } from "@/components/ui/dropdown-menu";
// KGEAR Calculator: the app's one page, the Project Builder (web/pages/calculator.tsx), inside the ProTech OS
// shell. Same layout and behaviour. Changed: the app's header, sign-in and Settings page are replaced by the
// ProTech OS shell and login (D-07); saving needs KGEAR "edit" (people with "view" calculate only); the CSV
// builder lives in ./csv; status colours have a light-mode version; test ids added.
// Plan 5.11 (DES-xxx): it is the KGEAR engine of the "Speaker & amp calculator" page (/calculator/kgear), whose title
// and Origin | KGEAR switch come in as `header`. A design is saved to a job: pick it before the first save (or open
// the calculator from a job with ?job=<id>); ?design=<id> opens a saved design.
import { JobLink, jobLabel } from '@/components/job-link';
import { attachDesignToJob, PendingJobField, usePresetJob } from '@/components/design-job';
import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  statusLabels,
  statusColors,
  categoryLabels,
  type Speaker,
  type ConfigStatus,
  type ApplicationType,
  type ProjectResult,
  type AmpUnit,
} from "./kgear-data";
import {
  fetchSpeakers,
  fetchApplicationTypes,
  fetchProjectOptimization,
  fetchProjects,
  saveProject,
  updateSavedProject,
  deleteSavedProject,
  type ApplicationTypeInfo,
  type ProjectZoneInput,
  type SavedProject,
} from "./api";
import { downloadProjectCsv } from "./csv";
import { useAuth } from "@/hooks/use-auth";
import { atLeast, type AccessLevel } from "@shared/modules";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from '@/components/page-chrome';
import { Badge } from "@/components/ui/badge";
import { StatusBadge, type StatusTone } from "@/components/ds/status-badge";
import { X } from "lucide-react";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/load-error";
import { useQuery } from "@tanstack/react-query";

const statusTone = {
  optimal: "ok",
  "not-full-power": "warn",
  overpowered: "warn",
  "not-recommended": "danger",
  distributed: "info",
} satisfies Record<ConfigStatus, StatusTone>;

function SpeakerSelect({
  value,
  onValueChange,
  speakers,
}: {
  value: string;
  onValueChange: (v: string) => void;
  speakers: Speaker[];
}) {
  const grouped = speakers.reduce(
    (acc, s) => {
      if (!acc[s.category]) acc[s.category] = [];
      acc[s.category].push(s);
      return acc;
    },
    {} as Record<string, Speaker[]>,
  );

  const order: Speaker["category"][] = [
    "full-range",
    "column",
    "wall-mount",
    "ceiling",
    "subwoofer",
  ];

  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label="Speaker model" data-testid="select-speaker">
        <SelectValue placeholder="Select a speaker..." />
      </SelectTrigger>
      <SelectContent className="max-h-60">
        {order.map((cat) =>
          grouped[cat] ? (
            <SelectGroup key={cat}>
              <SelectLabel>{categoryLabels[cat]}</SelectLabel>
              {grouped[cat].map((s) => (
                <SelectItem key={s.id} value={s.id} data-testid={`option-speaker-${s.id}`}>
                  <span className="font-medium">{s.name}</span>
                  <span className="ml-2 text-muted-foreground text-xs">
                    {s.impedance}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null,
        )}
      </SelectContent>
    </Select>
  );
}

function ApplicationTypeSelect({
  id,
  value,
  onValueChange,
  applicationTypes,
  applicationTypeOrder,
}: {
  id: string;
  value: ApplicationType;
  onValueChange: (v: ApplicationType) => void;
  applicationTypes: Record<string, ApplicationTypeInfo>;
  applicationTypeOrder: ApplicationType[];
}) {
  return (
    <Select value={value} onValueChange={(v) => onValueChange(v as ApplicationType)}>
      <SelectTrigger id={id} data-testid="select-app-type">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {applicationTypeOrder.map((key) => {
          const app = applicationTypes[key];
          if (!app) return null;
          return (
            <SelectItem key={key} value={key} data-testid={`option-app-type-${key}`}>
              <span className="font-medium">{app.label}</span>
              <span className="ml-2 text-muted-foreground text-xs">
                {Math.round(app.range.min * 100)}-
                {Math.round(app.range.max * 100)}%
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

interface ZoneState {
  id: string;
  name: string;
  appType: ApplicationType;
  speakers: { id: string; speakerId: string; count: string }[];
}

let zoneCounter = 0;
function nextZoneId() {
  return `zone-${++zoneCounter}`;
}

let speakerEntryCounter = 0;
function nextSpeakerEntryId() {
  return `se-${++speakerEntryCounter}`;
}

function createEmptyZone(name: string): ZoneState {
  return {
    id: nextZoneId(),
    name,
    appType: "bar-restaurant",
    speakers: [{ id: nextSpeakerEntryId(), speakerId: "", count: "" }],
  };
}

function AmpUnitCard({ unit }: { unit: AmpUnit }) {
  const utilization = Math.round((unit.usedChannels / unit.totalChannels) * 100);
  const totalPower = unit.ampPowerPerChannel * unit.totalChannels;
  return (
    <div className="rounded-xl border border-line bg-surface p-3 space-y-2" data-testid="card-amp-unit">
      <div className="flex items-center justify-between">
        <div>
          <span className="font-semibold text-foreground">{unit.ampName} #{unit.unitIndex}</span>
          <span className="text-xs text-muted-foreground ml-2">{unit.ampPowerPerChannel}W/ch · {totalPower}W total</span>
        </div>
        <Badge variant="outline">
          {unit.usedChannels}/{unit.totalChannels} ch ({utilization}%)
        </Badge>
      </div>
      <div className="grid gap-1">
        {unit.assignments.map((a, i) => (
          <div key={i} className="flex items-center justify-between text-xs bg-surface-sunk rounded-md px-2 py-1.5">
            <div>
              <span className="font-medium text-foreground">{a.speakerName}</span>
              <span className="text-muted-foreground ml-1">({a.speakerCount}×)</span>
            </div>
            <div className="text-muted-foreground">
              {a.channelsUsed} ch · {a.zoneName}
            </div>
          </div>
        ))}
        {unit.usedChannels < unit.totalChannels && (
          <div className="text-xs text-muted-foreground/50 italic px-2 py-1">
            {unit.totalChannels - unit.usedChannels} channel{unit.totalChannels - unit.usedChannels > 1 ? "s" : ""} available
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectBuilderTab({
  speakers,
  applicationTypes,
  applicationTypeOrder,
}: {
  speakers: Speaker[];
  applicationTypes: Record<string, ApplicationTypeInfo>;
  applicationTypeOrder: ApplicationType[];
}) {
  const { user } = useAuth();
  const canSave = atLeast((user?.access.kgear ?? "none") as AccessLevel, "edit");
  const [zones, setZones] = useState<ZoneState[]>([createEmptyZone("Zone 1")]);
  const [result, setResult] = useState<ProjectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projects = useQuery({
    queryKey: ["kgear-projects", user?.id],
    queryFn: fetchProjects,
    enabled: canSave,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  const savedProjects = projects.data ?? [];
  const [currentProjectId, setCurrentProjectId] = useState<number | null>(null);
  const [projectName, setProjectName] = useState("Untitled Project");
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [showProjects, setShowProjects] = useState(false);
  const [savingCopy, setSavingCopy] = useState(false);
  // The job a new design will be saved to (DES-003): from ?job=<id>, or picked before saving.
  const [pendingJob, setPendingJob] = usePresetJob();
  const openedFromLink = useRef(false);

  useEffect(() => {
    if (!canSave) {
      setCurrentProjectId(null);
      return;
    }
    // A link from the client or job opens the design once. Refreshing the list never resets edits.
    if (!projects.data || openedFromLink.current) return;
    openedFromLink.current = true;
    const wanted = Number(new URLSearchParams(window.location.search).get("design"));
    const hit = wanted && projects.data.find((p) => p.id === wanted);
    if (hit) loadProject(hit);
  }, [canSave, projects.data]);

  function loadProject(project: SavedProject) {
    setCurrentProjectId(project.id);
    setProjectName(project.name);
    const data = project.data;
    if (data.zones && Array.isArray(data.zones)) {
      const loadedZones: ZoneState[] = data.zones.map((z: any) => ({
        id: nextZoneId(),
        name: z.name || "Zone",
        appType: z.appType || "bar-restaurant",
        speakers: (z.speakers || []).map((s: any) => ({
          id: nextSpeakerEntryId(),
          speakerId: s.speakerId || "",
          count: String(s.count || ""),
        })),
      }));
      if (loadedZones.length > 0) setZones(loadedZones);
    }
    setResult(null);
    setError(null);
    setShowProjects(false);
  }

  function getProjectData() {
    return {
      zones: zones.map((z) => ({
        name: z.name,
        appType: z.appType,
        speakers: z.speakers.map((s) => ({
          speakerId: s.speakerId,
          count: s.count,
        })),
      })),
    };
  }

  /** A new design goes to the chosen job; "Save As" of a linked design keeps its job. */
  async function attachNew(id: number, jobId: string | null | undefined): Promise<boolean> {
    if (!jobId) return true;
    try {
      await attachDesignToJob("kgear", id, jobId);
      setPendingJob(null);
      return true;
    } catch {
      return false;
    }
  }

  async function handleSave() {
    const data = getProjectData();
    let linked = true;
    try {
      if (currentProjectId) {
        await updateSavedProject(currentProjectId, projectName, data);
      } else {
        const saved = await saveProject(projectName, data);
        linked = await attachNew(saved.id, pendingJob?.id);
        setCurrentProjectId(saved.id);
      }
      setSaveStatus(linked ? "Saved" : "Saved, job not linked");
      setTimeout(() => setSaveStatus(null), 2000);
      void projects.refetch();
    } catch {
      setSaveStatus("Failed to save");
      setTimeout(() => setSaveStatus(null), 3000);
    }
  }

  async function handleSaveAs(name: string) {
    const data = getProjectData();
    const keepJob = currentProjectId ? savedProjects.find((p) => p.id === currentProjectId)?.core_project_id : pendingJob?.id;
    try {
      const saved = await saveProject(name, data);
      const linked = await attachNew(saved.id, keepJob);
      setCurrentProjectId(saved.id);
      setProjectName(name);
      setSaveStatus(linked ? "Saved" : "Saved, job not linked");
      setTimeout(() => setSaveStatus(null), 2000);
      void projects.refetch();
    } catch {
      setSaveStatus("Failed to save");
      setTimeout(() => setSaveStatus(null), 3000);
    }
  }

  async function handleDeleteProject(id: number) {
    if (!confirm("Delete this saved project?")) return;
    try {
      await deleteSavedProject(id);
      if (currentProjectId === id) {
        setCurrentProjectId(null);
        setProjectName("Untitled Project");
      }
      void projects.refetch();
    } catch {}
  }

  function handleNewProject() {
    setCurrentProjectId(null);
    setProjectName("Untitled Project");
    setZones([createEmptyZone("Zone 1")]);
    setResult(null);
    setError(null);
    setShowProjects(false);
  }

  function addZone() {
    setZones((prev) => [...prev, createEmptyZone(`Zone ${prev.length + 1}`)]);
  }

  function removeZone(zoneId: string) {
    setZones((prev) => prev.filter((z) => z.id !== zoneId));
    setResult(null);
    setError(null);
  }

  function updateZone(zoneId: string, updates: Partial<ZoneState>) {
    setZones((prev) =>
      prev.map((z) => (z.id === zoneId ? { ...z, ...updates } : z))
    );
    setResult(null);
    setError(null);
  }

  function addSpeakerToZone(zoneId: string) {
    setZones((prev) =>
      prev.map((z) =>
        z.id === zoneId
          ? { ...z, speakers: [...z.speakers, { id: nextSpeakerEntryId(), speakerId: "", count: "" }] }
          : z
      )
    );
    setResult(null);
  }

  function removeSpeakerFromZone(zoneId: string, entryId: string) {
    setZones((prev) =>
      prev.map((z) =>
        z.id === zoneId
          ? { ...z, speakers: z.speakers.filter((s) => s.id !== entryId) }
          : z
      )
    );
    setResult(null);
    setError(null);
  }

  function updateSpeakerEntry(zoneId: string, entryId: string, updates: Partial<{ speakerId: string; count: string }>) {
    setZones((prev) =>
      prev.map((z) =>
        z.id === zoneId
          ? { ...z, speakers: z.speakers.map((s) => (s.id === entryId ? { ...s, ...updates } : s)) }
          : z
      )
    );
    setResult(null);
    setError(null);
  }

  const hasValidInput = zones.some((z) =>
    z.speakers.some((s) => s.speakerId && parseInt(s.count, 10) > 0)
  );

  async function calculate() {
    const apiZones: ProjectZoneInput[] = zones
      .filter((z) => z.speakers.some((s) => s.speakerId && parseInt(s.count, 10) > 0))
      .map((z) => ({
        name: z.name || "Unnamed Zone",
        appType: z.appType,
        speakers: z.speakers
          .filter((s) => s.speakerId && parseInt(s.count, 10) > 0)
          .map((s) => ({ speakerId: s.speakerId, count: parseInt(s.count, 10) })),
      }));

    if (apiZones.length === 0) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchProjectOptimization(apiZones);
      setResult(res);
      if (res.totalAmps === 0 && res.warnings.length > 0) {
        setError("No compatible amplifier configurations found for the selected speakers.");
      }
    } catch {
      setResult(null);
      setError("Failed to calculate. Please check your selections and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {canSave ? (
          <>
            <LayoutRow wrap={false}>
              <Input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Project name..."
                aria-label="Project name"
                className="flex-1"
                data-testid="input-project-name"
              />
              <Button variant="outline" size="sm" onClick={handleSave} className="shrink-0" data-testid="button-save">
                {saveStatus || "Save"}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label="Design options" data-testid="button-design-options">•••</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setSavingCopy(true)} data-testid="button-save-as">Save as a copy</DropdownMenuItem>
                  <DropdownMenuItem onSelect={handleNewProject} data-testid="button-new-project">New project</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <TextActionDialog
                open={savingCopy} onOpenChange={setSavingCopy}
                title="Save as a copy" label="Project name" initialValue={projectName}
                minLength={1} submitLabel="Save copy" onConfirm={handleSaveAs}
              />
            </LayoutRow>
            {/* SPN-005 / DES-003: the job a saved design belongs to; for a new design, the job it will be saved to. */}
            {currentProjectId ? <JobLink module="kgear" recordId={currentProjectId} /> : <PendingJobField value={pendingJob} onChange={setPendingJob} />}
            <div className="flex gap-2">

              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowProjects(!showProjects)}
                data-testid="button-load-projects"
              >
                {showProjects ? "Hide" : "Load"} Projects{projects.data ? ` (${savedProjects.length})` : ""}
              </Button>
            </div>
            {projects.error && <LoadError label="saved projects" error={projects.error} retry={() => void projects.refetch()} />}
            {showProjects && savedProjects.length > 0 && (
              <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface" data-testid="list-projects">
                {savedProjects.map((p) => (
                  <div
                    key={p.id}
                    data-testid={`row-project-${p.id}`}
                    className={`flex items-center justify-between px-3 py-1.5 text-sm cursor-pointer hover:bg-surface-sunk/60 ${
                      currentProjectId === p.id ? "bg-muted/70" : ""
                    }`}
                  >
                    <div className="flex-1 min-w-0" onClick={() => loadProject(p)}>
                      <span className="font-medium text-foreground">{p.name}</span>
                      <span className="text-xs text-muted-foreground ml-2">
                        {new Date(p.updated_at).toLocaleDateString()}
                      </span>
                      {p.job && <span className="block truncate text-xs text-muted-foreground" data-testid={`text-project-job-${p.id}`}>Job: {jobLabel(p.job)}</span>}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly="always" tone="quiet-delete"
                      onClick={() => handleDeleteProject(p.id)}
                      aria-label={`Delete ${p.name}`}
                      data-testid={`button-delete-project-${p.id}`}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="rounded-xl bg-surface-sunk px-3 py-2.5 text-small text-ink-muted" data-testid="text-save-hint">
            Your KGEAR access lets you calculate but not save or load projects.
          </div>
        )}
      </div>
      {zones.map((zone, zoneIdx) => (
        <div key={zone.id} className="rounded-xl border border-line bg-surface p-3 space-y-3 shadow-card" data-testid={`card-zone-${zoneIdx}`}>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-3">
              <LayoutRow wrap={false}>
                <Input
                  value={zone.name}
                  onChange={(e) => updateZone(zone.id, { name: e.target.value })}
                  placeholder="Zone name..."
                  aria-label={`Zone ${zoneIdx + 1} name`}
                  data-testid="input-zone-name"
                />
                {zones.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeZone(zone.id)}
                    tone="quiet-delete"
                    aria-label="Remove zone"
                    data-testid="button-remove-zone"
                  >
                    <X aria-hidden />
                  </Button>
                )}
              </LayoutRow>

              <FieldStack>
                <label htmlFor={`app-type-${zone.id}`} className="text-xs font-medium text-muted-foreground">Application Type</label>
                <ApplicationTypeSelect
                  id={`app-type-${zone.id}`}
                  value={zone.appType}
                  onValueChange={(v) => updateZone(zone.id, { appType: v })}
                  applicationTypes={applicationTypes}
                  applicationTypeOrder={applicationTypeOrder}
                />
              </FieldStack>
            </div>
          </div>

          <div className="space-y-2" role="group" aria-labelledby={`speakers-${zone.id}`}>
            <p id={`speakers-${zone.id}`} className="text-xs font-medium text-muted-foreground">Speakers</p>
            {zone.speakers.map((entry) => (
              <LayoutRow key={entry.id} data-testid="row-speaker" wrap={false}>
                <div className="min-w-0 flex-1">
                  <SpeakerSelect
                    value={entry.speakerId}
                    onValueChange={(v) => updateSpeakerEntry(zone.id, entry.id, { speakerId: v })}
                    speakers={speakers}
                  />
                </div>
                <Input
                  type="number"
                  min={1}
                  placeholder="Qty"
                  aria-label="Speaker quantity"
                  value={entry.count}
                  onChange={(e) => updateSpeakerEntry(zone.id, entry.id, { count: e.target.value })}
                  className="w-20"
                  data-testid="input-qty"
                />
                {zone.speakers.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeSpeakerFromZone(zone.id, entry.id)}
                    tone="quiet-delete"
                    aria-label="Remove speaker"
                    data-testid="button-remove-speaker"
                  >
                    <X aria-hidden />
                  </Button>
                )}
              </LayoutRow>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() => addSpeakerToZone(zone.id)}
              className="w-full"
              data-testid="button-add-speaker"
            >
              + Add Speaker
            </Button>
          </div>
        </div>
      ))}

      <Button variant="outline" size="sm" onClick={addZone} className="w-full" data-testid="button-add-zone">
        + Add Zone
      </Button>

      <Button
        onClick={calculate}
        disabled={!hasValidInput || loading}
        className="w-full"
        data-testid="button-calculate"
      >
        {loading ? "Calculating..." : "Calculate Minimum Amplifiers"}
      </Button>

      {error && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/40 p-3 text-center" data-testid="text-error">
          <div className="text-sm text-red-800 dark:text-red-300">{error}</div>
        </div>
      )}

      {result && result.warnings.length > 0 && (
        <div className="rounded-xl bg-yellow-50 dark:bg-yellow-950/40 p-3 space-y-1.5" data-testid="box-warnings">
          <div className="text-sm font-medium text-yellow-700 dark:text-yellow-400">Warnings</div>
          {result.warnings.map((w, i) => (
            <div key={i} className="text-sm text-yellow-800 dark:text-yellow-300">
              <span className="font-semibold">{w.speakerName}</span>
              <span className="text-yellow-800/70 dark:text-yellow-300/70"> in {w.zoneName}</span>
              <span className="text-yellow-800/60 dark:text-yellow-300/50"> — {w.reason}</span>
            </div>
          ))}
        </div>
      )}

      {result && result.totalAmps > 0 && (
        <div className="space-y-4 pt-1">
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 p-3 text-center space-y-1.5" data-testid="box-minimum">
            <div className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
              Minimum Configuration
            </div>
            <div className="text-[28px] font-semibold leading-8 tabular-nums text-emerald-800 dark:text-emerald-300" data-testid="text-total-amps">
              {result.totalAmps} amp{result.totalAmps !== 1 ? "s" : ""}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {result.ampSummary.map((s) => (
                <StatusBadge key={s.ampId} tone="ok" dot={false}>
                  {s.quantity}× {s.ampName}
                </StatusBadge>
              ))}
            </div>
          </div>

          {/* A slim stats row instead of four tiles. */}
          <div className="grid grid-cols-4 divide-x divide-line rounded-xl border border-line bg-surface py-2 text-center shadow-card" data-testid="tiles-summary">
            <div className="min-w-0 px-1">
              <div className="text-[17px] font-semibold tabular-nums text-ink">{result.systemSummary.totalSpeakers}</div>
              <div className="text-[11px] leading-[14px] text-ink-muted">Speakers</div>
            </div>
            <div className="min-w-0 px-1">
              <div className="text-[17px] font-semibold tabular-nums text-ink">{result.systemSummary.totalZones}</div>
              <div className="text-[11px] leading-[14px] text-ink-muted">Zones</div>
            </div>
            <div className="min-w-0 px-1">
              <div className="text-[17px] font-semibold tabular-nums text-ink">{(result.systemSummary.totalSystemPower / 1000).toFixed(1)}kW</div>
              <div className="text-[11px] leading-[14px] text-ink-muted">System Power</div>
            </div>
            <div className="min-w-0 px-1">
              <div className="text-[17px] font-semibold tabular-nums text-ink">{result.systemSummary.channelUtilization}%</div>
              <div className="text-[11px] leading-[14px] text-ink-muted">Ch. Utilization</div>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="px-1 text-small font-semibold text-ink-muted">
              Zone Breakdown
            </h3>
            {result.zones.map((zone) => {
              const appInfo = applicationTypes[zone.appType];
              return (
                <div key={zone.name} className="rounded-xl border border-line bg-surface p-3 space-y-2" data-testid="card-zone-result">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-foreground">{zone.name}</div>
                    {appInfo && (
                      <span className="text-xs text-muted-foreground">{appInfo.label}</span>
                    )}
                  </div>
                  {zone.groups.map((g, i) => (
                    <div
                      key={`${g.speakerId}-${i}`}
                      className={`rounded border p-3 space-y-2 ${statusColors[g.status]}`}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="font-semibold">{g.count}× {g.speakerName}</span>
                          <span className="text-xs opacity-70 ml-2">at {g.impedanceSetting}Ω</span>
                        </div>
                        <StatusBadge tone={statusTone[g.status]} dot={false}>{statusLabels[g.status]}</StatusBadge>
                      </div>
                      <div className="grid grid-cols-4 gap-2 text-center text-xs">
                        <div className="rounded-md bg-black/5 dark:bg-white/5 px-1 py-1">
                          <div className="font-bold">{g.ampName}</div>
                          <div className="opacity-70">amplifier</div>
                        </div>
                        <div className="rounded-md bg-black/5 dark:bg-white/5 px-1 py-1">
                          <div className="font-bold">{g.ampPowerPerChannel}W</div>
                          <div className="opacity-70">per channel</div>
                        </div>
                        <div className="rounded-md bg-black/5 dark:bg-white/5 px-1 py-1">
                          <div className="font-bold">{g.channelsNeeded} ch</div>
                          <div className="opacity-70">{g.perChannel} spk/ch</div>
                        </div>
                        <div className="rounded-md bg-black/5 dark:bg-white/5 px-1 py-1">
                          <div className="font-bold">{g.powerPerSpeaker}W</div>
                          <div className="opacity-70">{Math.round(g.powerRatio * 100)}% of {g.speakerRatedPower}W</div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          <div className="space-y-2">
            <h3 className="px-1 text-small font-semibold text-ink-muted">
              Amplifier Rack
            </h3>
            <div className="space-y-2">
              {result.ampUnits.map((unit) => (
                <AmpUnitCard key={`${unit.ampId}-${unit.unitIndex}`} unit={unit} />
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="px-1 text-small font-semibold text-ink-muted">
              Shopping List
            </h3>
            <div className="rounded-xl border border-line bg-surface overflow-hidden">
              <Table layout="embedded" data-testid="table-shopping-list">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    <th className="text-left px-3 py-2 font-medium text-muted-foreground">Item</th>
                    <th className="text-center px-3 py-2 font-medium text-muted-foreground">Qty</th>
                    <th className="text-right px-3 py-2 font-medium text-muted-foreground">Power/Ch</th>
                    <th className="text-right px-3 py-2 font-medium text-muted-foreground">Specs</th>
                  </tr>
                </thead>
                <tbody>
                  {result.ampSummary.map((s) => (
                    <tr key={s.ampId} className="border-b border-border/50 last:border-0">
                      <td className="px-3 py-2 font-medium text-foreground">{s.ampName}</td>
                      <td className="px-3 py-2 text-center text-foreground">{s.quantity}</td>
                      <td className="px-3 py-2 text-right text-muted-foreground">{s.powerPerChannel}W</td>
                      <td className="px-3 py-2 text-right text-muted-foreground text-xs">{s.specs}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          </div>

          <Button
            variant="outline"
            onClick={() => downloadProjectCsv(result, applicationTypes)}
            className="w-full"
            data-testid="button-export-csv"
          >
            Export Configuration (CSV)
          </Button>
        </div>
      )}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-3 justify-center text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded-sm bg-emerald-200 border border-emerald-400 dark:bg-emerald-900 dark:border-emerald-700" />
        In Target Range
      </span>
      <span className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded-sm bg-amber-200 border border-amber-400 dark:bg-amber-900 dark:border-amber-700" />
        Below Target
      </span>
      <span className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded-sm bg-red-200 border border-red-400 dark:bg-red-900 dark:border-red-700" />
        Not Recommended
      </span>
    </div>
  );
}

export default function KgearCalculator({ header }: { header?: ReactNode }) {
  const { data, error, refetch } = useQuery({
    queryKey: ["kgear-catalog"],
    queryFn: () => Promise.all([fetchSpeakers(), fetchApplicationTypes()]),
    staleTime: Infinity,
    retry: false,
  });
  if (error) {
    return <div className="mx-auto max-w-2xl">{header}<LoadError label="KGEAR speakers and application types" error={error} retry={() => void refetch()} /></div>;
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center h-full p-8">
        <div className="text-muted-foreground text-sm">Loading...</div>
      </div>
    );
  }

  const [speakers, { types: applicationTypes, order: applicationTypeOrder }] = data;
  return (
    <div className="mx-auto max-w-2xl">
      {header ?? <PageHeader title="Speaker & Amp Calculator" description="Plan your speaker system and find the minimum KGEAR amplifier configuration." />}

      <Card>
        <CardContent className="pt-6">
          <h2 className="mb-4 font-heading text-lg font-semibold" data-testid="text-kgear-section">Project builder</h2>
          <ProjectBuilderTab
            speakers={speakers}
            applicationTypes={applicationTypes}
            applicationTypeOrder={applicationTypeOrder}
          />
        </CardContent>
      </Card>

      <div className="mt-6 space-y-3">
        <Legend />
        <p className="text-center text-xs text-muted-foreground">
          Based on KGEAR Amplifier to Speaker Matching Table Rev. 20240524
        </p>
      </div>
    </div>
  );
}
