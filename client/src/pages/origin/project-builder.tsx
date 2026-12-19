// Origin Project Builder (ORG-055..067), inside the "Speaker & amp calculator" page (plan 5.11). The engine and the
// app's behaviour are unchanged; the fields, cards, buttons and dialogs use the shared ProTech OS look (DES-005), and
// a design is saved to a job (DES-003): picked before the first save, or preset with ?job=<id>; ?design=<id> opens one.
import { JobLink, jobLabel } from "@/components/job-link";
import { attachDesignToJob, PendingJobField, usePresetJob } from "@/components/design-job";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { JobRef } from "@shared/job-links";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { useForm, useFieldArray, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useQuery } from "@tanstack/react-query";
import { PowerGauge } from "./components/power-gauge";
import { StatusBadge } from "./components/status-badge";
import { Plus, Trash2, Loader2, Save, FolderOpen, X, ChevronDown, Download, Share2, Link2, Unlink, Copy, Search, List } from "lucide-react";
import { cn } from "@/lib/utils";
import { generateRackPdf } from "./lib/pdf-export";
import { SpeakerSpecsPopover } from "./components/speaker-specs-popover";
import { useOriginAccess } from "./lib/access";
import { effectiveResult, rackTotals, swappedName, swappedPrice } from "./lib/effective-rack";
import { loadColor } from "./lib/scale";

// Cleaner (Ben, Dec 2026): the surface colour with a hairline and the soft card shadow, 12px corners, a tighter header.
const cardStyle: React.CSSProperties = {
  background: "hsl(var(--surface))",
  borderRadius: "12px",
  border: "1px solid hsl(var(--line))",
  boxShadow: "var(--elev-card)",
};

const cardHeaderStyle: React.CSSProperties = {
  borderBottom: "1px solid hsl(var(--line))",
  padding: "8px 14px",
};

/** The shared field box (components/ui/input): label above, a 36px rounded box with the input border. */
const fieldBox = "flex h-9 w-full items-center rounded-lg border border-input bg-background px-3 text-sm shadow-xs transition-[color,box-shadow]";
const fieldLabel = "mb-1.5 block text-sm font-medium leading-none";

function QuasarField({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("q-field flex min-w-0 flex-col", className)}>
      <span className={fieldLabel}>{label}</span>
      <div className={cn(fieldBox, "focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50")}>{children}</div>
    </div>
  );
}

type QOption = { value: string; label: string; disabled?: boolean };

function QuasarSelect({
  label, value, options, onChange, placeholder = "", disabled = false, className = "", searchable = false
}: {
  label: string; value: string; options: QOption[]; onChange: (v: string) => void;
  placeholder?: string; disabled?: boolean; className?: string; searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEffect(() => {
    if (open && listRef.current) {
      const active = listRef.current.querySelector('[data-active="true"]');
      if (active) active.scrollIntoView({ block: "nearest" });
    }
    if (open && searchable) {
      setSearch("");
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open, searchable]);

  const selected = options.find(o => o.value === value);
  const displayText = selected?.label || placeholder;

  const filtered = searchable && search
    ? options.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    : options;

  return (
    <div ref={ref} className={cn("relative min-w-0", className)}>
      <span className={fieldLabel}>{label}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen(!open)}
        data-testid={`select-${label.toLowerCase()}`}
        aria-label={label}
        aria-expanded={open}
        className={cn(fieldBox, "justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-50", open && "border-ring ring-[3px] ring-ring/50")}
      >
        <span className={cn("truncate", selected ? "text-foreground" : "text-muted-foreground")}>
          {displayText}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 opacity-50 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div
          ref={listRef}
          className="absolute left-0 right-0 z-50 mt-1 flex flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md"
          style={{ maxHeight: 300, top: "100%" }}
        >
          {searchable && (
            <div className="border-b p-1.5">
              <input
                ref={inputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${label.toLowerCase()}...`}
                data-testid={`input-search-${label.toLowerCase()}`}
                className="h-8 w-full rounded-sm border border-input bg-background px-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring"
                onKeyDown={(e) => {
                  if (e.key === "Escape") setOpen(false);
                  if (e.key === "Enter" && filtered.length === 1 && !filtered[0].disabled) {
                    onChange(filtered[0].value);
                    setOpen(false);
                  }
                }}
              />
            </div>
          )}
          <div className="overflow-y-auto" style={{ maxHeight: searchable ? 240 : 260 }}>
            {filtered.length === 0 ? (
              <div className="px-3 py-2 text-sm text-muted-foreground">No results</div>
            ) : (
              filtered.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-active={opt.value === value ? "true" : undefined}
                  data-testid="option"
                  disabled={opt.disabled}
                  onClick={() => {
                    if (!opt.disabled) { onChange(opt.value); setOpen(false); }
                  }}
                  className={cn(
                    "w-full rounded-sm px-3 py-1.5 text-left text-sm transition-colors",
                    opt.value === value
                      ? "bg-accent font-medium text-accent-foreground"
                      : opt.disabled
                        ? "cursor-not-allowed text-muted-foreground/50"
                        : "hover:bg-accent hover:text-accent-foreground"
                  )}
                >
                  {opt.label}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const SpeakerGroupSchema = z.object({
  speakerId: z.string().min(1, "Speaker required"),
  quantity: z.coerce.number().min(1).max(500),
  impedanceMode: z.enum(["lowZ", "hiZ"]),
  tapWattage: z.coerce.number().optional().nullable(),
  tapVoltage: z.string().optional().nullable(),
  loZWattage: z.coerce.number().optional().nullable(),
  longWireRun: z.boolean().optional(),
});

const ZoneSchema = z.object({
  name: z.string().min(1, "Zone name required"),
  speakerGroups: z.array(SpeakerGroupSchema).min(1, "Add at least one speaker group"),
});

const ProjectSchema = z.object({
  zones: z.array(ZoneSchema).min(1, "Add at least one zone"),
});

type ProjectFormValues = z.infer<typeof ProjectSchema>;

interface SavedConfig {
  id: number;
  name: string;
  config: ProjectFormValues;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
  coreProjectId?: string | null;
  job?: JobRef | null;
}

const API_BASE = "/api/origin";

function useConfigs() {
  const [configs, setConfigs] = useState<SavedConfig[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchConfigs = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/configs`, { credentials: "same-origin" });
      if (res.ok) setConfigs(await res.json());
      else setConfigs([]);
    } catch { setConfigs([]); } finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchConfigs(); }, [fetchConfigs]);

  const saveConfig = async (name: string, config: ProjectFormValues): Promise<number | false> => {
    const res = await fetch(`${API_BASE}/configs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ name, config }),
    });
    if (res.ok) {
      const saved = await res.json();
      await fetchConfigs();
      return saved.id as number;
    }
    return false;
  };

  const updateConfig = async (id: number, name: string, config: ProjectFormValues) => {
    const res = await fetch(`${API_BASE}/configs/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ name, config }),
    });
    if (res.ok) { await fetchConfigs(); return true; }
    return false;
  };

  const deleteConfig = async (id: number) => {
    const res = await fetch(`${API_BASE}/configs/${id}`, { method: "DELETE", credentials: "same-origin" });
    if (res.ok) { await fetchConfigs(); return true; }
    return false;
  };

  const duplicateConfig = async (id: number) => {
    const res = await fetch(`${API_BASE}/configs/${id}/duplicate`, {
      method: "POST",
      credentials: "same-origin",
    });
    if (res.ok) { await fetchConfigs(); return true; }
    return false;
  };

  return { configs, loading, saveConfig, updateConfig, deleteConfig, duplicateConfig, refetch: fetchConfigs };
}

function SaveConfigModal({
  open, onClose, onSave, existingConfigs, job, onJobChange
}: {
  open: boolean;
  onClose: () => void;
  onSave: (name: string, overwriteId?: number) => void;
  existingConfigs: SavedConfig[];
  /** The job a new design is saved to (DES-003); overwriting keeps the existing design's job. */
  job: JobRef | null;
  onJobChange: (job: JobRef | null) => void;
}) {
  const [name, setName] = useState("");
  const [overwriteId, setOverwriteId] = useState<number | null>(null);

  if (!open) return null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" onCloseAutoFocus={restoreDesignFocus("save")}>
        <DialogHeader>
          <DialogTitle>Save design</DialogTitle>
          <DialogDescription>Saved designs are yours; pick the job they are for so they show on the job and the customer.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-1.5">
            <Label htmlFor="origin-config-name">Design name</Label>
            <Input
              id="origin-config-name"
              value={name}
              onChange={(e) => { setName(e.target.value); setOverwriteId(null); }}
              placeholder="e.g. Marine yacht, 3 zones"
              data-testid="input-config-name"
              autoFocus
            />
          </div>

          {overwriteId === null && (
            <div className="grid gap-1.5">
              <Label>Job</Label>
              <PendingJobField value={job} onChange={onJobChange} />
            </div>
          )}

          {existingConfigs.length > 0 && (
            <div className="grid gap-1.5">
              <Label>Or overwrite a saved design</Label>
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {existingConfigs.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { setOverwriteId(c.id); setName(c.name); }}
                    className={cn(
                      "w-full rounded-md border px-3 py-2 text-left text-sm transition-colors",
                      overwriteId === c.id ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    )}
                    data-testid={`button-overwrite-config-${c.id}`}
                  >
                    {c.name}
                    {c.job && <span className="block truncate text-xs text-muted-foreground">Job: {jobLabel(c.job)}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => { if (name.trim()) onSave(name.trim(), overwriteId ?? undefined); }}
            disabled={!name.trim()}
            data-testid="button-save-confirm"
          >
            {overwriteId ? "Overwrite" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LoadConfigModal({
  open, onClose, onLoad, onDelete, onDuplicate, configs, loading, canEdit
}: {
  canEdit: boolean;
  open: boolean;
  onClose: () => void;
  onLoad: (config: SavedConfig) => void;
  onDelete: (id: number) => void;
  onDuplicate: (id: number) => void;
  configs: SavedConfig[];
  loading: boolean;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<number | null>(null);

  if (!open) return null;

  const handleDuplicate = async (id: number) => {
    setDuplicatingId(id);
    await onDuplicate(id);
    setDuplicatingId(null);
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="grid-rows-[auto_minmax(0,1fr)] overflow-hidden"
        onCloseAutoFocus={restoreDesignFocus("load")}>
        <DialogHeader><DialogTitle>Load a saved design</DialogTitle></DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
          {loading ? (
            <div className="flex items-center justify-center py-8 text-[hsl(var(--muted-foreground)/0.85)]"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : configs.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-[hsl(var(--muted-foreground)/0.85)] text-[13px]">No saved configurations yet.</p>
              <p className="text-[hsl(var(--muted-foreground)/0.7)] text-[12px] mt-1">Save your current setup to recall it later.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {configs.map(c => {
                const cfg = c.config as ProjectFormValues;
                const zoneCount = cfg.zones?.length || 0;
                const speakerCount = cfg.zones?.reduce((sum, z) => sum + (z.speakerGroups?.reduce((s, g) => s + (g.quantity || 0), 0) || 0), 0) || 0;
                const isDuplicating = duplicatingId === c.id;

                return (
                  <div
                    key={c.id}
                    className="flex items-center gap-3 p-3 rounded transition-colors hover:bg-[hsl(var(--accent))] group"
                    style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.06)" }}
                  >
                    <button
                      className="min-w-0 flex-1 text-left"
                      onClick={() => onLoad(c)}
                      data-testid={`button-load-config-${c.id}`}
                    >
                      <div className="text-[13px] font-medium text-[hsl(var(--foreground))]">{c.name}</div>
                      <div className="text-[11px] text-[hsl(var(--muted-foreground)/0.85)] mt-0.5">
                        {zoneCount} zone{zoneCount !== 1 ? "s" : ""} · {speakerCount} speaker{speakerCount !== 1 ? "s" : ""}
                        {" · "}saved {new Date(c.updatedAt).toLocaleDateString()}
                      </div>
                      {c.job && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">Job: {jobLabel(c.job)}</div>}
                    </button>
                    <div className="flex items-center gap-1">
                      {!canEdit ? null : confirmDeleteId === c.id ? (
                        <>
                          <button
                            onClick={() => { onDelete(c.id); setConfirmDeleteId(null); }}
                            data-testid={`button-confirm-delete-config-${c.id}`}
                            className="text-[11px] px-2 py-1 rounded font-medium"
                            style={{ background: "hsl(var(--o-red)/0.15)", color: "hsl(var(--o-red))", border: "1px solid hsl(var(--o-red)/0.3)" }}
                          >
                            Delete
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-[11px] px-2 py-1 rounded text-[hsl(var(--muted-foreground)/0.85)]"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            onClick={() => handleDuplicate(c.id)}
                            disabled={isDuplicating}
                            className="text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--primary))] transition-colors opacity-0 group-hover:opacity-100 p-1 disabled:opacity-40"
                            title="Duplicate"
                            data-testid={`button-duplicate-config-${c.id}`}
                          >
                            {isDuplicating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(c.id)}
                            className="text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--o-red))] transition-colors opacity-0 group-hover:opacity-100 p-1"
                            title="Delete"
                            data-testid={`button-delete-config-${c.id}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function restoreDesignFocus(action: "load" | "save") {
  return (e: Event) => {
    e.preventDefault();
    document.querySelector<HTMLButtonElement>('[data-testid="button-' + action + '-project"]')?.focus({ preventScroll: true });
  };
}

export default function ProjectBuilder() {
  const { data: speakers } = useQuery<any[]>({
    queryKey: ["/api/origin/speakers"],
    staleTime: 0,
    refetchOnMount: "always",
  });
  const { canEdit } = useOriginAccess();
  const [result, setResult] = useState<any>(null);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [danteSwaps, setDanteSwaps] = useState<Record<number, boolean>>({});
  const [optimalSwaps, setOptimalSwaps] = useState<Record<number, boolean>>({});

  const { configs, loading: configsLoading, saveConfig, updateConfig, deleteConfig, duplicateConfig, refetch } = useConfigs();
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [loadModalOpen, setLoadModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [currentConfigId, setCurrentConfigId] = useState<number | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  // The job a new design is saved to (DES-003): ?job=<id>, or picked in the builder or the Save dialog.
  const [pendingJob, setPendingJob] = usePresetJob();
  const openedFromLink = useRef(false);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const form = useForm<ProjectFormValues>({
    resolver: zodResolver(ProjectSchema) as unknown as Resolver<ProjectFormValues>,
    defaultValues: {
      zones: [{
        name: "Main Area",
        speakerGroups: [{ speakerId: "", quantity: 2, impedanceMode: "lowZ", tapWattage: null, tapVoltage: null }]
      }]
    }
  });

  const { fields: zoneFields, append: appendZone, remove: removeZone } = useFieldArray({
    control: form.control,
    name: "zones"
  });

  // Opening a project from the Dashboard (ORG-063). Declared after useFieldArray so the zone list
  // hears the reset (declared before it, only the first zone of a loaded project showed).
  useEffect(() => {
    const stored = sessionStorage.getItem("loadConfig");
    if (stored) {
      sessionStorage.removeItem("loadConfig");
      try {
        const config: SavedConfig = JSON.parse(stored);
        const cfg = config.config as ProjectFormValues;
        form.reset(cfg);
        setProjectName(config.name);
        setCurrentConfigId(config.id);
        showToast(`Loaded "${config.name}"`);
      } catch {}
    }
  }, []);

  const onSubmit = async (data: ProjectFormValues) => {
    setIsPending(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/calculate/project`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          requireDante: false,
          optimizeFor: "price",
          zones: data.zones.map(z => ({
            name: z.name,
            speakerGroups: z.speakerGroups.filter(g => g.speakerId).map(g => ({
              speakerId: g.speakerId,
              quantity: g.quantity,
              impedanceMode: g.impedanceMode,
              tapWattage: g.impedanceMode === "hiZ" && g.tapWattage ? g.tapWattage : null,
              loZWattage: g.impedanceMode === "lowZ" && g.loZWattage ? g.loZWattage : null,
              longWireRun: g.impedanceMode === "lowZ" ? !!g.longWireRun : undefined
            }))
          })).filter(z => z.speakerGroups.length > 0)
        }),
      });
      if (!res.ok) throw new Error("Calculation failed");
      setDanteSwaps({});
      setOptimalSwaps({});
      setResult(await res.json());
    } catch {
      setError("Failed to calculate. Check your configuration.");
    } finally {
      setIsPending(false);
    }
  };

  const handleSave = async (name: string, overwriteId?: number) => {
    const currentValues = form.getValues();
    const configToSave = result ? { ...currentValues, result } : currentValues;
    if (overwriteId) {
      const ok = await updateConfig(overwriteId, name, configToSave);
      if (ok) {
        setCurrentConfigId(overwriteId);
        showToast(`Updated "${name}"`);
      }
    } else {
      const newId = await saveConfig(name, configToSave);
      if (newId !== false) {
        let linked = true;
        if (pendingJob) {
          try {
            await attachDesignToJob("origin", newId, pendingJob.id);
            setPendingJob(null);
            await refetch();
          } catch { linked = false; }
        }
        setCurrentConfigId(newId);
        showToast(linked ? `Saved "${name}"` : `Saved "${name}", but not linked to the job`);
      }
    }
    setProjectName(name);
    setSaveModalOpen(false);
  };

  const handleLoad = (config: SavedConfig) => {
    const cfg = config.config as ProjectFormValues;
    form.reset(cfg);
    setProjectName(config.name);
    setCurrentConfigId(config.id);
    setLoadModalOpen(false);
    showToast(`Loaded "${config.name}"`);
  };

  const handleDelete = async (id: number) => {
    await deleteConfig(id);
    showToast("Configuration deleted");
  };

  const currentConfig = currentConfigId ? configs.find(c => c.id === currentConfigId) : null;

  // ?design=<id> (from the job or customer page) opens that saved design once the list is in.
  useEffect(() => {
    if (openedFromLink.current || !configs.length) return;
    const wanted = Number(new URLSearchParams(window.location.search).get("design"));
    const hit = wanted ? configs.find((c) => c.id === wanted) : undefined;
    if (hit) {
      openedFromLink.current = true;
      handleLoad(hit);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configs]);

  const handleShare = async () => {
    if (!currentConfigId) return;
    setShareLoading(true);
    try {
      const res = await fetch(`${API_BASE}/configs/${currentConfigId}/share`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (res.ok) {
        const { shareToken } = await res.json();
        const shareUrl = `${window.location.origin}/origin/shared/${shareToken}`;
        await navigator.clipboard.writeText(shareUrl);
        await refetch();
        showToast("Share link copied to clipboard");
      }
    } catch {
      showToast("Failed to create share link");
    } finally {
      setShareLoading(false);
    }
  };

  const handleUnshare = async () => {
    if (!currentConfigId) return;
    setShareLoading(true);
    try {
      const res = await fetch(`${API_BASE}/configs/${currentConfigId}/share`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (res.ok) {
        await refetch();
        showToast("Share link revoked");
      }
    } catch {
      showToast("Failed to revoke share link");
    } finally {
      setShareLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-heading text-lg font-semibold" data-testid="text-origin-section">Project builder</h2>
          <p className="text-sm text-muted-foreground">
            Calculate how many speakers fit on each ProA amplifier at RMS power.
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {false ? (
            <a
              href="/login"
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded text-[12px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
              style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)" }}
            >
              <Save className="w-3.5 h-3.5 shrink-0" />
              Sign in to save projects
            </a>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLoadModalOpen(true)}
                title="Load a saved design"
                data-testid="button-load-project"
                className="relative"
              >
                <FolderOpen />
                <span className="hidden sm:inline">Open</span>
                {configs.length > 0 && (
                  <span className="ml-0.5 rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-5 text-primary-foreground">
                    {configs.length}
                  </span>
                )}
              </Button>
              {canEdit && <Button
                type="button"
                onClick={() => setSaveModalOpen(true)}
                title="Save design"
                data-testid="button-save-project"
              >
                <Save />
                <span className="hidden sm:inline">Save</span>
              </Button>}
              {canEdit && currentConfig && result && (
                currentConfig.shareToken ? (
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={async () => {
                        const shareUrl = `${window.location.origin}/origin/shared/${currentConfig.shareToken}`;
                        await navigator.clipboard.writeText(shareUrl);
                        showToast("Share link copied to clipboard");
                      }}
                      title="Copy share link"
                      aria-label="Copy share link"
                      data-testid="button-copy-share"
                    >
                      <Link2 className="text-primary" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={handleUnshare}
                      disabled={shareLoading}
                      title="Revoke share link"
                      aria-label="Revoke share link"
                      data-testid="button-revoke-share"
                    >
                      <Unlink />
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={handleShare}
                    disabled={shareLoading}
                    title="Share design"
                    aria-label="Share design"
                    data-testid="button-share-project"
                  >
                    {shareLoading ? <Loader2 className="animate-spin" /> : <Share2 />}
                  </Button>
                )
              )}
            </>
          )}
        </div>
      </div>

      <SaveConfigModal
        open={saveModalOpen}
        onClose={() => setSaveModalOpen(false)}
        onSave={handleSave}
        existingConfigs={configs}
        job={pendingJob}
        onJobChange={setPendingJob}
      />
      <LoadConfigModal
        open={loadModalOpen}
        onClose={() => setLoadModalOpen(false)}
        onLoad={handleLoad}
        onDelete={handleDelete}
        onDuplicate={async (id: number) => {
          const ok = await duplicateConfig(id);
          if (ok) showToast("Project duplicated");
        }}
        configs={configs}
        loading={configsLoading}
        canEdit={canEdit}
      />

      {toastMessage && (
        <div
          className="fixed bottom-[calc(1.5rem+var(--shell-bottom-inset))] right-6 z-50 px-4 py-2.5 rounded-md text-sm font-medium shadow-md animate-fade-in"
          data-testid="toast-origin"
          style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))" }}
        >
          {toastMessage}
        </div>
      )}

      {false && (
        <div className="md:hidden flex justify-end">
          <a
            href="/login"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
          >
            <Save className="w-3 h-3" />
            Sign in to save
          </a>
        </div>
      )}

      {/* SPN-005 / DES-003: the job a saved design belongs to; for a new design, the job it will be saved to. */}
      {currentConfigId ? <JobLink module="origin" recordId={currentConfigId} /> : canEdit ? <PendingJobField value={pendingJob} onChange={setPendingJob} /> : null}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 items-start">
        <div className="xl:col-span-7 space-y-2.5 min-w-0">
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-2.5">
            {zoneFields.map((zone, zIndex) => (
              <div key={zone.id} style={cardStyle} data-testid={`card-zone-${zIndex}`}>
                <div className="flex items-center justify-between" style={cardHeaderStyle}>
                  <input
                    {...form.register(`zones.${zIndex}.name`)}
                    placeholder="Zone Name"
                    data-testid={`input-zone-name-${zIndex}`}
                    aria-label="Zone name"
                    className="h-8 w-48 min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm font-semibold outline-none transition-colors placeholder:text-muted-foreground hover:border-input focus:border-ring focus:bg-background"
                  />
                  <div className="flex items-center gap-1">
                    <button type="button" title="Duplicate zone" onClick={() => {
                      const zoneData = form.getValues(`zones.${zIndex}`);
                      appendZone({
                        name: `${zoneData.name} (Copy)`,
                        speakerGroups: zoneData.speakerGroups.map((sg) => ({ ...sg }))
                      });
                    }} className="text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--primary))] transition-colors p-1" data-testid={`button-duplicate-zone-${zIndex}`}>
                      <Copy className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => removeZone(zIndex)} data-testid={`button-remove-zone-${zIndex}`} className="text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--o-red))] transition-colors p-1">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="p-4">
                  <SpeakerGroupArray
                    control={form.control}
                    register={form.register}
                    watch={form.watch}
                    setValue={form.setValue}
                    zIndex={zIndex}
                    speakers={speakers}
                  />
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() => appendZone({ name: `Zone ${zoneFields.length + 1}`, speakerGroups: [{ speakerId: "", quantity: 2, impedanceMode: "lowZ" }] })}
              data-testid="button-add-zone"
              className="w-full border-dashed text-muted-foreground"
            >
              <Plus /> Add zone
            </Button>

            <Button
              type="submit"
              disabled={isPending}
              size="lg"
              className="w-full"
              data-testid="button-generate-rack"
            >
              {isPending ? <Loader2 className="animate-spin" /> : null}
              Generate amplifier rack
            </Button>
            {error && <p className="text-[hsl(var(--o-red))] text-[13px] text-center mt-2" data-testid="text-calc-error">{error}</p>}
          </form>
        </div>

        <div className="xl:col-span-5 sticky top-[calc(var(--shell-header-height)+1rem)]">
          {!result ? (
            <div
              data-testid="panel-rack-empty"
              className="flex flex-col items-center justify-center rounded-lg border border-dashed text-muted-foreground"
              style={{ minHeight: "clamp(6rem, 14vh, 12rem)", padding: "1rem" }}
            >
              <p className="text-sm font-medium">Rack preview</p>
              <p className="mt-1 text-sm text-muted-foreground/80">Add zones and speakers, then generate.</p>
            </div>
          ) : (
            <div className="space-y-2.5 animate-fade-in" data-testid="panel-rack">
              <div style={cardStyle}>
                <div className="flex items-center justify-between" style={cardHeaderStyle}>
                  <span className="text-sm font-semibold">System rack</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        generateRackPdf(effectiveResult(result, danteSwaps, optimalSwaps), projectName ?? undefined).catch(() => {
                          showToast("Failed to generate PDF");
                        });
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent"
                      title="Download PDF"
                      data-testid="button-download-pdf"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download PDF
                    </button>
                    {(() => {
                      const { count, total } = rackTotals(result, danteSwaps, optimalSwaps);
                      return (
                        <div className="text-right">
                          <span className="text-[12px] text-[hsl(var(--muted-foreground))]" data-testid="text-rack-count">
                            {count} amplifier{count !== 1 ? "s" : ""}
                          </span>
                          {total != null ? (
                            <span className="block text-[13px] font-bold text-[hsl(var(--primary))]" data-testid="text-rack-total">
                              ${total.toLocaleString()}
                            </span>
                          ) : null}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {(() => {
                  const failedSpeakers = (result.zoneDetails || []).flatMap((z: any) =>
                    (z.speakerGroups || [])
                      .filter((s: any) => s.status === "error")
                      .map((s: any) => ({ zone: z.zoneName, ...s }))
                  );
                  if (failedSpeakers.length === 0) return null;
                  return (
                    <div className="mx-4 mt-3 mb-1 p-3 rounded" style={{ background: "hsl(var(--o-red)/0.12)", border: "1px solid hsl(var(--o-red)/0.35)" }} data-testid="box-unassigned">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-[hsl(var(--o-red))] text-[13px] font-bold">⚠ Unassigned Speakers</span>
                      </div>
                      {failedSpeakers.map((f: any, fi: number) => (
                        <div key={fi} className="text-[12px] text-[hsl(var(--foreground)/0.85)] mb-0.5">
                          <span className="text-[hsl(var(--foreground))] font-medium">{f.quantity}x {f.speakerName}</span>
                          <span className="text-[hsl(var(--muted-foreground))]"> in {f.zone}</span>
                          <span className="text-[hsl(var(--o-red))] ml-1">— No amplifier can deliver {f.speakerName}'s required power</span>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                <div>
                  {result.amplifierRack.map((rackAmp: any, idx: number) => (
                    <div
                      key={idx}
                      className="p-4 space-y-3"
                      style={{ borderBottom: "1px solid hsl(var(--foreground)/0.08)" }}
                      data-testid={`card-amp-${idx}`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[13px] font-semibold text-[hsl(var(--foreground))] whitespace-nowrap" data-testid={`text-amp-name-${idx}`}>
                              {swappedName(rackAmp, idx, danteSwaps, optimalSwaps)}
                            </span>
                            {(rackAmp.danteVariant || rackAmp.danteAlternative) ? (
                              <button
                                type="button"
                                onClick={() => setDanteSwaps(prev => ({ ...prev, [idx]: !prev[idx] }))}
                                className="inline-flex items-center justify-center rounded text-[9px] font-bold uppercase tracking-wider cursor-pointer transition-colors"
                                style={{
                                  padding: "2px 5px",
                                  ...(danteSwaps[idx]
                                    ? { background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.3)" }
                                    : { background: "hsl(var(--foreground)/0.04)", color: "hsl(var(--muted-foreground)/0.7)", border: "1px solid hsl(var(--foreground)/0.1)" })
                                }}
                                title={danteSwaps[idx] ? "Switch to non-Dante" : "Switch to Dante"}
                                data-testid={`button-dante-${idx}`}
                              >
                                Dante
                              </button>
                            ) : rackAmp.amplifierDante ? (
                              <span className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider"
                                style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.3)" }}>
                                Dante
                              </span>
                            ) : null}
                            
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-[hsl(var(--muted-foreground))] font-normal">
                              {optimalSwaps[idx] && rackAmp.optimalAlternative
                                ? `Optimal alt for ${rackAmp.amplifierName}`
                                : danteSwaps[idx] && rackAmp.danteAlternative
                                ? `Dante replacement for ${rackAmp.amplifierName}`
                                : `Unit ${idx + 1} of ${result.totalAmplifiers}`}
                            </span>
                            {(() => {
                              const price = swappedPrice(rackAmp, idx, danteSwaps, optimalSwaps);
                              return price != null ? <span className="text-[11px] font-medium text-[hsl(var(--primary))]">${price.toLocaleString()}</span> : null;
                            })()}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {rackAmp.optimalAlternative && !optimalSwaps[idx] && (
                            <button
                              type="button"
                              onClick={() => setOptimalSwaps(prev => ({ ...prev, [idx]: true }))}
                              className="inline-flex items-center gap-1 rounded text-[10px] font-semibold cursor-pointer transition-colors px-2 py-1"
                              style={{
                                background: "hsl(var(--o-green)/0.1)",
                                color: "hsl(var(--o-green))",
                                border: "1px solid hsl(var(--o-green)/0.3)",
                              }}
                              title={`Switch to ${rackAmp.optimalAlternative.name} ($${rackAmp.optimalAlternative.price?.toLocaleString()}) for ${rackAmp.optimalAlternative.utilization}% utilization`}
                              data-testid={`button-optimal-${idx}`}
                            >
                              &#x2191; Use {rackAmp.optimalAlternative.name}
                            </button>
                          )}
                          {rackAmp.optimalAlternative && optimalSwaps[idx] && (
                            <button
                              type="button"
                              onClick={() => setOptimalSwaps(prev => ({ ...prev, [idx]: false }))}
                              className="inline-flex items-center gap-1 rounded text-[10px] font-semibold cursor-pointer transition-colors px-2 py-1"
                              style={{
                                background: "hsl(var(--o-orange)/0.1)",
                                color: "hsl(var(--o-orange))",
                                border: "1px solid hsl(var(--o-orange)/0.25)",
                              }}
                              title={`Revert to ${rackAmp.amplifierName}`}
                              data-testid={`button-revert-${idx}`}
                            >
                              &#x2193; Revert to {rackAmp.amplifierName}
                            </button>
                          )}
                          <StatusBadge status={optimalSwaps[idx] && rackAmp.optimalAlternative ? "optimal" : rackAmp.status} />
                        </div>
                      </div>

                      {rackAmp.danteWarning && (
                        <div className="flex items-start gap-2 px-3 py-2 rounded text-[12px]"
                          style={{ background: "hsl(var(--o-orange)/0.08)", border: "1px solid hsl(var(--o-orange)/0.2)" }}>
                          <span className="text-[hsl(var(--o-orange))] shrink-0 mt-0.5">&#9888;</span>
                          <span className="text-[hsl(var(--o-orange))]">{rackAmp.danteWarning}</span>
                        </div>
                      )}

                      {optimalSwaps[idx] && rackAmp.optimalAlternative && (
                        <div className="flex items-start gap-2 px-3 py-2 rounded text-[12px]"
                          style={{ background: "hsl(var(--o-green)/0.06)", border: "1px solid hsl(var(--o-green)/0.2)" }}>
                          <span className="text-[hsl(var(--o-green))] shrink-0 mt-0.5">&#10003;</span>
                          <span className="text-[hsl(var(--o-green))]">
                            Optimal alternative: <strong>{rackAmp.optimalAlternative.name}</strong> at {rackAmp.optimalAlternative.utilization}% utilization
                            {rackAmp.optimalAlternative.price != null && ` — $${rackAmp.optimalAlternative.price.toLocaleString()}`}
                            {rackAmp.totalCost != null && rackAmp.optimalAlternative.price != null && (
                              <span className="text-[hsl(var(--muted-foreground))]"> (+${(rackAmp.optimalAlternative.price - rackAmp.totalCost).toLocaleString()})</span>
                            )}
                          </span>
                        </div>
                      )}

                      <PowerGauge percent={optimalSwaps[idx] && rackAmp.optimalAlternative ? rackAmp.optimalAlternative.utilization : rackAmp.powerUtilizationPercent} />

                      {rackAmp.calculationBreakdown && (
                        <div className="space-y-1.5 p-2.5 rounded" style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.05)" }}>
                          <span className="text-xs font-normal text-[hsl(var(--muted-foreground)/0.9)] block mb-1">
                            Details
                          </span>
                          <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[12px]">
                            <div>
                              <span className="text-[hsl(var(--muted-foreground)/0.85)]">System: </span>
                              <span className="text-[hsl(var(--foreground)/0.85)]">{rackAmp.calculationBreakdown.systemType}</span>
                            </div>
                            <div>
                              <span className="text-[hsl(var(--muted-foreground)/0.85)]">Channels Used: </span>
                              <span className="text-[hsl(var(--foreground)/0.85)]">{rackAmp.calculationBreakdown.totalChannelsUsed} / {rackAmp.calculationBreakdown.totalChannelsAvailable}</span>
                            </div>
                            {rackAmp.calculationBreakdown.ampCapacity?.map((cap: { mode: string; wattsPerCh: number }, ci: number) => (
                              <div key={ci}>
                                <span className="text-[hsl(var(--muted-foreground)/0.85)]">{cap.mode}: </span>
                                <span className="text-[hsl(var(--foreground)/0.85)]">{cap.wattsPerCh}W/ch</span>
                              </div>
                            ))}
                            {rackAmp.calculationBreakdown.zones?.length > 1 && (
                              <div>
                                <span className="text-[hsl(var(--muted-foreground)/0.85)]">Zones: </span>
                                <span className="text-[hsl(var(--foreground)/0.85)]">{rackAmp.calculationBreakdown.zones.join(", ")}</span>
                              </div>
                            )}
                          </div>
                          {rackAmp.calculationBreakdown.speakerSummary?.length > 0 && (
                            <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}>
                              <span className="text-[11px] text-[hsl(var(--muted-foreground)/0.85)] block mb-0.5">Speakers</span>
                              {rackAmp.calculationBreakdown.speakerSummary.map((s: { name: string; qty: number; mode: string }, si: number) => (
                                <div key={si} className="text-[12px] text-[hsl(var(--foreground)/0.85)]">
                                  {s.qty}x {s.name} <span className="text-[hsl(var(--muted-foreground)/0.85)]">({s.mode})</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <table className="w-full" style={{ tableLayout: "fixed" }}>
                        <colgroup>
                          <col style={{ width: "28px" }} />
                          <col style={{ width: "auto" }} />
                          <col style={{ width: "44px" }} />
                          <col style={{ width: "90px" }} />
                          <col style={{ width: "90px" }} />
                          <col style={{ width: "44px" }} />
                        </colgroup>
                        <thead>
                          <tr style={{ borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}>
                            <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5 px-0">Ch</th>
                            <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Speaker</th>
                            <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Mode</th>
                            <th className="text-right text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Impedance</th>
                            <th className="text-right text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Load / Cap</th>
                            <th className="text-right text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Util</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Array.from({ length: rackAmp.totalChannels || rackAmp.channelAssignments.length }, (_, cidx) => {
                            const chNum = cidx + 1;
                            const ch = rackAmp.channelAssignments.find((a: any) => a.channelNumber === chNum);
                            const isBridgedSecond = rackAmp.channelAssignments.some((a: any) => (a.impedanceMode === "hiZ" || a.btlMode) && a.channelNumber === chNum - 1);
                            return (
                              <tr key={cidx} style={{ borderBottom: "1px solid hsl(var(--foreground)/0.04)" }}>
                                <td className="py-1.5 text-[12px] font-semibold text-[hsl(var(--foreground))]">{chNum}</td>
                                {ch ? (
                                  <>
                                    <td className="py-1.5 text-[12px]" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      <span className="text-[hsl(var(--muted-foreground))]">{ch.zoneName}</span>
                                      <span className="text-[hsl(var(--muted-foreground)/0.45)] mx-1">/</span>
                                      <span className="text-[hsl(var(--foreground)/0.8)]">{ch.speakerCount}x {ch.speakerName}</span>
                                      {(ch.impedanceMode === "hiZ" || ch.btlMode) && <span className="text-[9px] text-[hsl(var(--o-orange))] ml-1">(CH{chNum}+/{chNum + 1}-)</span>}
                                    </td>
                                    <td className="py-1.5 text-[12px]">
                                      <span className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider"
                                        style={ch.btlMode
                                          ? { background: "hsl(var(--o-purple)/0.12)", color: "hsl(var(--o-purple))", border: "1px solid hsl(var(--o-purple)/0.25)" }
                                          : ch.impedanceMode === "hiZ"
                                          ? { background: "hsl(var(--o-orange)/0.12)", color: "hsl(var(--o-orange))", border: "1px solid hsl(var(--o-orange)/0.25)" }
                                          : { background: "hsl(var(--primary)/0.12)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.25)" }
                                        }>
                                        {ch.btlMode ? "BTL" : ch.impedanceMode === "hiZ" ? "Hi-Z" : "Lo-Z"}
                                      </span>
                                    </td>
                                    <td className="py-1.5 text-right text-[11px]">
                                      {ch.impedanceMode === "lowZ" && !ch.btlMode ? (
                                        ch.speakerCount > 1 && ch.loadImpedanceOhms != null ? (
                                          <span className="text-[hsl(var(--foreground)/0.8)]">
                                            {ch.speakerImpedanceOhms || "—"}&#8486; ea
                                            <span className="text-[hsl(var(--o-orange))] mx-1">&#x2192;</span>
                                            <span className="text-[hsl(var(--o-orange))]">{ch.loadImpedanceOhms}&#8486; load</span>
                                          </span>
                                        ) : (
                                          <span className="text-[hsl(var(--foreground)/0.8)]">{ch.speakerImpedanceOhms || "—"}&#8486;</span>
                                        )
                                      ) : ch.impedanceMode === "hiZ" ? (
                                        <span className="text-[hsl(var(--muted-foreground))]">70V</span>
                                      ) : (
                                        <span className="text-[hsl(var(--muted-foreground))]">—</span>
                                      )}
                                    </td>
                                    {(() => {
                                      const chIdx = rackAmp.channelAssignments.indexOf(ch);
                                      const altCapW = optimalSwaps[idx] && rackAmp.optimalAlternative?.channelWatts?.[chIdx];
                                      const capW = altCapW || ch.ampChannelWatts;
                                      const util = capW > 0 ? Math.round((ch.channelLoadWatts / capW) * 1000) / 10 : 0;
                                      return (
                                        <>
                                          <td className="py-1.5 text-right text-[11px]">
                                            <span className="text-[hsl(var(--muted-foreground))]">{ch.channelLoadWatts ?? "—"}W / {capW ?? "—"}W</span>
                                          </td>
                                          <td className="py-1.5 text-right text-[12px]">
                                            <span className="font-semibold" style={{ color: loadColor(util) }}>{util}%</span>
                                          </td>
                                        </>
                                      );
                                    })()}
                                  </>
                                ) : isBridgedSecond ? (
                                  <>
                                    <td className="py-1.5 text-[12px] text-[hsl(var(--o-orange))]" colSpan={5}>
                                      {(() => {
                                        const parentCh = rackAmp.channelAssignments.find((a: any) => a.channelNumber === chNum - 1);
                                        const isBtl = parentCh?.btlMode;
                                        return <span className="italic text-[10px]" style={isBtl ? { color: "hsl(var(--o-purple))" } : undefined}>Bridged with CH{chNum - 1} ({isBtl ? "BTL pair" : "Hi-Z pair"})</span>;
                                      })()}
                                    </td>
                                  </>
                                ) : (
                                  <>
                                    <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                    <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                    <td className="py-1.5 text-right text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                    <td className="py-1.5 text-right text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                    <td className="py-1.5 text-right text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                  </>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SpeakerGroupArray({ control, register, watch, setValue, zIndex, speakers }: any) {
  const { fields, append, remove } = useFieldArray({
    control,
    name: `zones.${zIndex}.speakerGroups`
  });

  const [seriesMap, setSeriesMap] = React.useState<Record<string, string>>({});
  const [searchModeMap, setSearchModeMap] = React.useState<Record<string, boolean | undefined>>({});

  const categories = React.useMemo(() => {
    if (!speakers) return [];
    const cats = Array.from(new Set<string>(speakers.map((s: any) => s.category as string)));
    cats.sort((a: string, b: string) => a.localeCompare(b));
    return cats;
  }, [speakers]);

  const allSpeakerOptions = React.useMemo(() => {
    if (!speakers) return [];
    return speakers
      .slice()
      .sort((a: any, b: any) => a.name.localeCompare(b.name))
      .map((s: any) => ({ value: s.id, label: `${s.name}  —  ${s.category}` }));
  }, [speakers]);

  return (
    <div className="space-y-3">
      {fields.map((field, gIndex) => {
        const watchSpeakerId = watch(`zones.${zIndex}.speakerGroups.${gIndex}.speakerId`);
        const watchMode = watch(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`);
        const watchLongWire = watch(`zones.${zIndex}.speakerGroups.${gIndex}.longWireRun`);
        const spk = speakers?.find((s: any) => s.id === watchSpeakerId);
        const isSearchMode = searchModeMap[field.id] ?? true;
        const derivedSeries = spk?.category || "";
        const selectedSeries = seriesMap[field.id] ?? derivedSeries;
        const filteredSpeakers = selectedSeries
          ? speakers?.filter((s: any) => s.category === selectedSeries)
          : [];

        const handleSpeakerSelect = (id: string) => {
          setValue(`zones.${zIndex}.speakerGroups.${gIndex}.speakerId`, id);
          const selected = speakers?.find((s: any) => s.id === id);
          if (selected) {
            if (!selected.hasLowZ && selected.hasHiZ) setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "hiZ");
            else if (selected.hasLowZ && !selected.hasHiZ) setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "lowZ");
            if (selected.hasHiZ && selected.hiZTaps?.length > 0) {
              setValue(`zones.${zIndex}.speakerGroups.${gIndex}.tapWattage`, selected.hiZTaps[0].wattage);
              setValue(`zones.${zIndex}.speakerGroups.${gIndex}.tapVoltage`, selected.hiZTaps[0].voltage);
            }
            if (selected.powerWatts) {
              setValue(`zones.${zIndex}.speakerGroups.${gIndex}.loZWattage`, selected.powerWatts);
            }
          }
        };

        return (
          <div
            key={field.id}
            data-testid={`group-${zIndex}-${gIndex}`}
            className="flex min-w-0 flex-col items-start gap-3 rounded-md border bg-muted/40 p-3 sm:flex-row sm:flex-wrap sm:items-end"
          >
            <input type="hidden" {...register(`zones.${zIndex}.speakerGroups.${gIndex}.speakerId`)} />

            <button
              type="button"
              title={isSearchMode ? "Switch to browse by series" : "Switch to search all models"}
              data-testid="button-picker-mode"
              onClick={() => setSearchModeMap((prev) => ({ ...prev, [field.id]: !prev[field.id] }))}
              aria-label={isSearchMode ? "Browse by series" : "Search all models"}
              className="hidden size-9 shrink-0 items-center justify-center rounded-md border border-input bg-background shadow-xs transition-colors hover:bg-accent sm:flex"
            >
              {isSearchMode
                ? <List className="w-4 h-4 text-[hsl(var(--primary))]" />
                : <Search className="w-4 h-4 text-[hsl(var(--muted-foreground)/0.9)]" />
              }
            </button>

            {isSearchMode ? (
              <QuasarSelect
                label="Speaker"
                className="flex-1 min-w-0 w-full"
                value={watchSpeakerId || ""}
                placeholder="Search all models..."
                searchable
                options={allSpeakerOptions}
                onChange={handleSpeakerSelect}
              />
            ) : (
              <>
                <QuasarSelect
                  label="Series"
                  className="flex-1 w-full"
                  value={selectedSeries}
                  placeholder="Series..."
                  searchable
                  options={categories.map((cat: string) => ({ value: cat, label: cat }))}
                  onChange={(v) => {
                    setSeriesMap((prev) => ({ ...prev, [field.id]: v }));
                    setValue(`zones.${zIndex}.speakerGroups.${gIndex}.speakerId`, "");
                  }}
                />
                <QuasarSelect
                  label="Model"
                  className="flex-1 w-full"
                  value={watchSpeakerId || ""}
                  placeholder="Model..."
                  searchable
                  disabled={!selectedSeries}
                  options={(filteredSpeakers || []).map((s: any) => ({ value: s.id, label: s.name }))}
                  onChange={handleSpeakerSelect}
                />
              </>
            )}

            <div className="flex flex-wrap gap-2 items-end w-full sm:contents">
              <QuasarField label="Qty" className="w-14 sm:w-[60px] shrink-0">
                <input
                  type="number"
                  min="1"
                  {...register(`zones.${zIndex}.speakerGroups.${gIndex}.quantity`)}
                  data-testid="input-quantity"
                  aria-label="Quantity"
                  className="h-full w-full border-none bg-transparent p-0 text-sm outline-none"
                />
              </QuasarField>

              {watchMode === "hiZ" && spk?.hasHiZ ? (
                <QuasarSelect
                  label="Tap"
                  className="min-w-[92px] flex-1 sm:w-[110px] sm:min-w-0 sm:flex-none"
                  value={`${watch(`zones.${zIndex}.speakerGroups.${gIndex}.tapWattage`) || ""}|${watch(`zones.${zIndex}.speakerGroups.${gIndex}.tapVoltage`) || ""}`}
                  options={spk.hiZTaps.map((t: any) => ({
                    value: `${t.wattage}|${t.voltage}`,
                    label: `${t.wattage}W (${t.voltage})`,
                  }))}
                  onChange={(v) => {
                    const [w, volt] = v.split("|");
                    setValue(`zones.${zIndex}.speakerGroups.${gIndex}.tapWattage`, Number(w));
                    setValue(`zones.${zIndex}.speakerGroups.${gIndex}.tapVoltage`, volt);
                  }}
                />
              ) : (
                <QuasarField label="Watts" className="min-w-[92px] flex-1 sm:w-[110px] sm:min-w-0 sm:flex-none">
                  <div className="flex items-center gap-1 max-sm:w-full max-sm:min-w-0">
                    <input
                      type="number"
                      min="1"
                      max={spk?.powerWatts || 9999}
                      placeholder={spk?.powerWatts ? `${spk.powerWatts}` : "—"}
                      {...register(`zones.${zIndex}.speakerGroups.${gIndex}.loZWattage`)}
                      data-testid="input-watts"
                      aria-label="Watts"
                      className="h-full min-w-0 flex-1 border-none bg-transparent p-0 text-sm outline-none"
                    />
                    <button
                      type="button"
                      title={watchLongWire ? "Wire run over 100ft (8Ω min) — click to toggle" : "Wire run under 100ft (4Ω min) — click to toggle"}
                      onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.longWireRun`, !watchLongWire)}
                      data-testid="button-long-wire"
                      aria-pressed={!!watchLongWire}
                      data-tap="inline"
                      className={cn(
                        "shrink-0 rounded border px-1.5 py-0.5 touch:h-8 touch:px-2 text-[10px] font-semibold leading-none transition-colors",
                        watchLongWire ? "border-[hsl(var(--o-rust))] bg-[hsl(var(--o-rust))] text-white" : "border-input text-muted-foreground hover:text-foreground",
                      )}
                    >
                      100ft+
                    </button>
                  </div>
                </QuasarField>
              )}

              <div className="w-[84px] sm:w-[96px] shrink-0 flex flex-col">
                <span className={fieldLabel}>Mode</span>
                <div className="flex h-9 touch:h-10 overflow-hidden rounded-md border border-input shadow-xs">
                  <button
                    type="button"
                    disabled={!!spk && !spk.hasLowZ}
                    onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "lowZ")}
                    data-testid="button-mode-lowz"
                    aria-pressed={watchMode !== "hiZ"}
                    className={cn(
                      "flex-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                      watchMode !== "hiZ" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Lo-Z
                  </button>
                  <button
                    type="button"
                    disabled={!!spk && !spk.hasHiZ}
                    onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "hiZ")}
                    data-testid="button-mode-hiz"
                    aria-pressed={watchMode === "hiZ"}
                    className={cn(
                      "flex-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                      watchMode === "hiZ" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Hi-Z
                  </button>
                </div>
              </div>

              <div className="flex h-9 touch:h-10 shrink-0 items-center gap-0">
                {watchSpeakerId && (
                  <SpeakerSpecsPopover speakerId={watchSpeakerId} speakerName={spk?.name || ""} />
                )}
                <button
                  type="button"
                  onClick={() => remove(gIndex)}
                  data-testid="button-remove-group"
                  aria-label="Remove speakers"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        );
      })}

      <button
        type="button"
        onClick={() => append({ speakerId: "", quantity: 1, impedanceMode: "lowZ", tapWattage: null, tapVoltage: null })}
        data-testid={`button-add-speakers-${zIndex}`}
        className="flex items-center gap-1.5 py-1 text-sm font-medium text-primary transition-colors hover:underline"
      >
        <Plus className="w-3.5 h-3.5" /> Add speakers
      </button>
    </div>
  );
}
