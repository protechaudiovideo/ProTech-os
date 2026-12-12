import { JobLink } from "@/components/job-link";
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

const cardStyle: React.CSSProperties = {
  background: "hsl(var(--card))",
  borderRadius: 4,
  border: "1px solid hsl(var(--foreground)/0.06)",
};

const cardHeaderStyle: React.CSSProperties = {
  borderBottom: "1px solid hsl(var(--foreground)/0.06)",
  background: "hsl(var(--muted))",
  padding: "10px 14px",
};

const fieldStyle: React.CSSProperties = {
  background: "hsl(var(--o-field))",
  border: "1px solid hsl(var(--foreground)/0.08)",
  borderRadius: 3,
  color: "hsl(var(--foreground)/0.85)",
  height: 38,
  padding: "0 10px",
  fontSize: 13,
  fontWeight: 400,
  appearance: "none" as const,
  WebkitAppearance: "none" as const,
};

function QuasarField({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  const [focused, setFocused] = React.useState(false);
  return (
    <div
      className={cn("q-field relative flex flex-col justify-center rounded", className)}
      style={{
        background: "hsl(var(--o-field))",
        border: "1px solid hsl(var(--foreground)/0.08)",
        borderLeft: focused ? "2px solid hsl(var(--primary))" : "1px solid hsl(var(--foreground)/0.08)",
        minHeight: 48,
        padding: "6px 10px 4px",
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span
        className="text-[10px] uppercase tracking-wider leading-none mb-0.5 block"
        style={{ color: focused ? "hsl(var(--primary))" : "hsl(var(--muted-foreground)/0.9)" }}
      >
        {label}
      </span>
      {children}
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
    <div ref={ref} className={cn("relative", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen(!open)}
        data-testid={`select-${label.toLowerCase()}`}
        className="w-full flex flex-col justify-center rounded text-left"
        style={{
          background: "hsl(var(--o-field))",
          border: "1px solid hsl(var(--foreground)/0.08)",
          borderLeft: open ? "2px solid hsl(var(--primary))" : "1px solid hsl(var(--foreground)/0.08)",
          minHeight: 48,
          padding: "6px 10px 4px",
          opacity: disabled ? 0.35 : 1,
          cursor: disabled ? "not-allowed" : "pointer",
        }}
      >
        <span
          className="text-[10px] uppercase tracking-wider leading-none mb-0.5 block"
          style={{ color: open ? "hsl(var(--primary))" : "hsl(var(--muted-foreground)/0.9)" }}
        >
          {label}
        </span>
        <div className="flex items-center justify-between">
          <span className={cn("text-[13px] truncate", selected ? "text-[hsl(var(--foreground)/0.85)]" : "text-[hsl(var(--muted-foreground)/0.7)]")}>
            {displayText}
          </span>
          <ChevronDown
            className={cn("w-3.5 h-3.5 text-[hsl(var(--muted-foreground)/0.9)] shrink-0 ml-1 transition-transform", open && "rotate-180")}
          />
        </div>
      </button>

      {open && (
        <div
          ref={listRef}
          className="absolute left-0 right-0 z-50 mt-0.5 rounded shadow-xl overflow-hidden flex flex-col"
          style={{
            background: "hsl(var(--o-field))",
            border: "1px solid hsl(var(--foreground)/0.1)",
            maxHeight: 300,
            top: "100%",
          }}
        >
          {searchable && (
            <div className="px-2 py-1.5 border-b border-white/10">
              <input
                ref={inputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${label.toLowerCase()}...`}
                data-testid={`input-search-${label.toLowerCase()}`}
                className="w-full bg-[hsl(var(--o-inset))] text-[13px] text-[hsl(var(--foreground)/0.85)] rounded px-2 py-1.5 outline-none border border-white/10 focus:border-[hsl(var(--primary))] placeholder:text-[hsl(var(--muted-foreground)/0.7)]"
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
              <div className="px-3 py-2 text-[13px] text-[hsl(var(--muted-foreground)/0.7)]">No results</div>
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
                    "w-full text-left px-3 py-2 text-[13px] transition-colors",
                    opt.value === value
                      ? "text-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10"
                      : opt.disabled
                        ? "text-[hsl(var(--muted-foreground)/0.45)] cursor-not-allowed"
                        : "text-[hsl(var(--foreground)/0.85)] hover:bg-[hsl(var(--accent))]"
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
  open, onClose, onSave, existingConfigs
}: {
  open: boolean;
  onClose: () => void;
  onSave: (name: string, overwriteId?: number) => void;
  existingConfigs: SavedConfig[];
}) {
  const [name, setName] = useState("");
  const [overwriteId, setOverwriteId] = useState<number | null>(null);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: "rgba(0,0,0,0.7)" }}>
      <div className="w-full max-w-md rounded" style={{ ...cardStyle, border: "1px solid hsl(var(--foreground)/0.15)" }}>
        <div className="flex items-center justify-between" style={cardHeaderStyle}>
          <span className="text-[14px] font-bold text-[hsl(var(--foreground))]">Save Configuration</span>
          <button onClick={onClose} className="text-[hsl(var(--muted-foreground)/0.85)] hover:text-[hsl(var(--foreground))]"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-4">
          <div>
            <label className="text-[12px] text-[hsl(var(--muted-foreground))] uppercase tracking-wider font-medium block mb-1.5">Configuration Name</label>
            <input
              value={name}
              onChange={(e) => { setName(e.target.value); setOverwriteId(null); }}
              placeholder="e.g. Marine Yacht 3-Zone"
              data-testid="input-config-name"
              style={fieldStyle}
              className="w-full outline-none"
              autoFocus
            />
          </div>

          {existingConfigs.length > 0 && (
            <div>
              <label className="text-[12px] text-[hsl(var(--muted-foreground))] uppercase tracking-wider font-medium block mb-1.5">Or overwrite existing</label>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {existingConfigs.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { setOverwriteId(c.id); setName(c.name); }}
                    className={cn(
                      "w-full text-left px-3 py-2 rounded text-[13px] transition-colors",
                      overwriteId === c.id
                        ? "text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--accent))]"
                    )}
                    style={overwriteId === c.id ? { background: "hsl(var(--primary)/0.2)", border: "1px solid hsl(var(--primary)/0.4)" } : { background: "hsl(var(--o-inset))" }}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <button
              onClick={onClose}
              className="flex-1 py-2 rounded text-[13px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
              style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.1)" }}
            >
              Cancel
            </button>
            <button
              onClick={() => { if (name.trim()) onSave(name.trim(), overwriteId ?? undefined); }}
              disabled={!name.trim()}
              className="flex-1 py-2 rounded text-[13px] font-medium text-[hsl(var(--primary-foreground))] transition-colors disabled:opacity-30"
              style={{ background: "hsl(var(--primary))" }}
              data-testid="button-save-confirm"
            >
              {overwriteId ? "Overwrite" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: "rgba(0,0,0,0.7)" }}>
      <div className="w-full max-w-lg rounded" style={{ ...cardStyle, border: "1px solid hsl(var(--foreground)/0.15)" }}>
        <div className="flex items-center justify-between" style={cardHeaderStyle}>
          <span className="text-[14px] font-bold text-[hsl(var(--foreground))]">Load Configuration</span>
          <button onClick={onClose} className="text-[hsl(var(--muted-foreground)/0.85)] hover:text-[hsl(var(--foreground))]"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4">
          {loading ? (
            <div className="flex items-center justify-center py-8 text-[hsl(var(--muted-foreground)/0.85)]"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : configs.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-[hsl(var(--muted-foreground)/0.85)] text-[13px]">No saved configurations yet.</p>
              <p className="text-[hsl(var(--muted-foreground)/0.7)] text-[12px] mt-1">Save your current setup to recall it later.</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-96 overflow-y-auto">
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
                      className="flex-1 text-left"
                      onClick={() => onLoad(c)}
                      data-testid={`button-load-config-${c.id}`}
                    >
                      <div className="text-[13px] font-medium text-[hsl(var(--foreground))]">{c.name}</div>
                      <div className="text-[11px] text-[hsl(var(--muted-foreground)/0.85)] mt-0.5">
                        {zoneCount} zone{zoneCount !== 1 ? "s" : ""} · {speakerCount} speaker{speakerCount !== 1 ? "s" : ""}
                        {" · "}saved {new Date(c.updatedAt).toLocaleDateString()}
                      </div>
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
      </div>
    </div>
  );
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
        setCurrentConfigId(newId);
        showToast(`Saved "${name}"`);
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
          <h5 className="text-[hsl(var(--foreground))] text-[1.1rem] font-semibold mb-0.5">Project Builder</h5>
          <p className="text-[hsl(var(--muted-foreground))] text-[12px] font-normal">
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
              <button
                type="button"
                onClick={() => setLoadModalOpen(true)}
                title="Load project"
                data-testid="button-load-project"
                className="relative flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
                style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)" }}
              >
                <FolderOpen className="w-4 h-4" />
                {configs.length > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 flex items-center justify-center px-1 rounded-full text-[9px] font-bold" style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))" }}>
                    {configs.length}
                  </span>
                )}
              </button>
              {canEdit && <button
                type="button"
                onClick={() => setSaveModalOpen(true)}
                title="Save project"
                data-testid="button-save-project"
                className="flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--primary-foreground))] transition-colors"
                style={{ background: "hsl(var(--primary))" }}
              >
                <Save className="w-4 h-4" />
              </button>}
              {canEdit && currentConfig && result && (
                currentConfig.shareToken ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={async () => {
                        const shareUrl = `${window.location.origin}/origin/shared/${currentConfig.shareToken}`;
                        await navigator.clipboard.writeText(shareUrl);
                        showToast("Share link copied to clipboard");
                      }}
                      className="flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
                      style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--primary)/0.3)" }}
                      title="Copy share link"
                      data-testid="button-copy-share"
                    >
                      <Link2 className="w-4 h-4 text-[hsl(var(--primary))]" />
                    </button>
                    <button
                      type="button"
                      onClick={handleUnshare}
                      disabled={shareLoading}
                      className="flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--muted-foreground)/0.85)] hover:text-[hsl(var(--o-red))] transition-colors disabled:opacity-40"
                      style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)" }}
                      title="Revoke share link"
                      data-testid="button-revoke-share"
                    >
                      <Unlink className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleShare}
                    disabled={shareLoading}
                    title="Share project"
                    data-testid="button-share-project"
                    className="flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors disabled:opacity-40"
                    style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)" }}
                  >
                    {shareLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
                  </button>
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
          className="fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded text-[13px] font-medium text-[hsl(var(--primary-foreground))] animate-fade-in"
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

      {/* SPN-005: the job a saved design belongs to. */}
      {currentConfigId && <JobLink module="origin" recordId={currentConfigId} />}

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
                    className="text-[13px] font-semibold text-[hsl(var(--foreground))] w-40 outline-none focus:ring-0 border border-transparent rounded px-2 py-1 bg-transparent focus:bg-[hsl(var(--o-field))] focus:border-[hsl(var(--border))] placeholder:text-[hsl(var(--muted-foreground)/0.7)] transition-colors"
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

            <button
              type="button"
              onClick={() => appendZone({ name: `Zone ${zoneFields.length + 1}`, speakerGroups: [{ speakerId: "", quantity: 2, impedanceMode: "lowZ" }] })}
              data-testid="button-add-zone"
              className="w-full flex items-center justify-center gap-2 rounded text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--o-field))] transition-colors uppercase font-normal text-[12px] tracking-wide"
              style={{ border: "1px dashed hsl(var(--foreground)/0.1)", minHeight: 42 }}
            >
              <Plus className="w-3.5 h-3.5" /> Add Zone
            </button>

            <button
              type="submit"
              disabled={isPending}
              className="w-full flex items-center justify-center gap-2 rounded text-[hsl(var(--primary-foreground))] uppercase font-semibold text-[13px] tracking-wide transition-colors disabled:opacity-30"
              style={{ background: "hsl(var(--primary))", minHeight: 44 }}
              data-testid="button-generate-rack"
            >
              {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Generate Amplifier Rack
            </button>
            {error && <p className="text-[hsl(var(--o-red))] text-[13px] text-center mt-2" data-testid="text-calc-error">{error}</p>}
          </form>
        </div>

        <div className="xl:col-span-5 sticky top-[72px]">
          {!result ? (
            <div
              data-testid="panel-rack-empty"
              className="flex flex-col items-center justify-center text-[hsl(var(--muted-foreground)/0.7)] rounded"
              style={{ border: "1px dashed hsl(var(--foreground)/0.12)", minHeight: 400 }}
            >
              <p className="text-[13px] uppercase tracking-wider font-medium">Rack Preview</p>
              <p className="text-[12px] mt-1 text-[hsl(var(--muted-foreground)/0.45)]">Configure zones, then generate.</p>
            </div>
          ) : (
            <div className="space-y-2.5 animate-fade-in" data-testid="panel-rack">
              <div style={cardStyle}>
                <div className="flex items-center justify-between" style={cardHeaderStyle}>
                  <span className="text-[13px] font-semibold text-[hsl(var(--foreground))]">System Rack</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        generateRackPdf(effectiveResult(result, danteSwaps, optimalSwaps), projectName ?? undefined).catch(() => {
                          showToast("Failed to generate PDF");
                        });
                      }}
                      className="flex items-center gap-1.5 px-3 py-2 rounded text-[11px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors min-h-[40px]"
                      style={{ background: "hsl(var(--foreground)/0.06)", border: "1px solid hsl(var(--foreground)/0.1)" }}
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
                          <span className="text-[10px] font-normal uppercase tracking-wider text-[hsl(var(--muted-foreground)/0.9)] block mb-1">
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
            className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 items-start sm:items-end p-3 rounded min-w-0"
            style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.06)", borderRadius: 3 }}
          >
            <input type="hidden" {...register(`zones.${zIndex}.speakerGroups.${gIndex}.speakerId`)} />

            <button
              type="button"
              title={isSearchMode ? "Switch to browse by series" : "Switch to search all models"}
              data-testid="button-picker-mode"
              onClick={() => setSearchModeMap((prev) => ({ ...prev, [field.id]: !prev[field.id] }))}
              className="hidden sm:flex items-center justify-center shrink-0 w-8 h-[48px] rounded transition-colors"
              style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.08)" }}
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

            <div className="flex gap-2 items-end w-full sm:contents">
              <QuasarField label="Qty" className="w-14 sm:w-[60px] shrink-0">
                <input
                  type="number"
                  min="1"
                  {...register(`zones.${zIndex}.speakerGroups.${gIndex}.quantity`)}
                  data-testid="input-quantity"
                  className="w-full outline-none bg-transparent border-none text-[13px] text-[hsl(var(--foreground)/0.85)] p-0 h-5"
                />
              </QuasarField>

              {watchMode === "hiZ" && spk?.hasHiZ ? (
                <QuasarSelect
                  label="Tap"
                  className="flex-1 sm:flex-none sm:w-[110px] min-w-0"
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
                <QuasarField label="Watts" className="flex-1 sm:flex-none sm:w-[110px] min-w-0">
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min="1"
                      max={spk?.powerWatts || 9999}
                      placeholder={spk?.powerWatts ? `${spk.powerWatts}` : "—"}
                      {...register(`zones.${zIndex}.speakerGroups.${gIndex}.loZWattage`)}
                      data-testid="input-watts"
                      className="flex-1 min-w-0 outline-none bg-transparent border-none text-[13px] text-[hsl(var(--foreground)/0.85)] p-0 h-5"
                    />
                    <button
                      type="button"
                      title={watchLongWire ? "Wire run over 100ft (8Ω min) — click to toggle" : "Wire run under 100ft (4Ω min) — click to toggle"}
                      onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.longWireRun`, !watchLongWire)}
                      data-testid="button-long-wire"
                      className="shrink-0 px-1 py-0.5 rounded text-[8px] font-bold leading-none transition-colors"
                      style={{
                        background: watchLongWire ? "hsl(var(--o-rust))" : "hsl(var(--foreground)/0.06)",
                        color: watchLongWire ? "#fff" : "hsl(var(--muted-foreground)/0.7)",
                        border: watchLongWire ? "1px solid hsl(var(--o-rust))" : "1px solid hsl(var(--foreground)/0.08)",
                      }}
                    >
                      100ft+
                    </button>
                  </div>
                </QuasarField>
              )}

              <div className="w-[76px] sm:w-[90px] shrink-0 flex flex-col">
                <span className="text-[10px] uppercase tracking-wider leading-none mb-1.5 block" style={{ color: "hsl(var(--muted-foreground)/0.9)" }}>Mode</span>
                <div className="flex h-[34px] rounded overflow-hidden" style={{ border: "1px solid hsl(var(--foreground)/0.08)" }}>
                  <button
                    type="button"
                    disabled={!!spk && !spk.hasLowZ}
                    onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "lowZ")}
                    data-testid="button-mode-lowz"
                    className="flex-1 text-[10px] sm:text-[11px] font-medium transition-colors"
                    style={{
                      background: watchMode !== "hiZ" ? "hsl(var(--primary))" : "hsl(var(--o-field))",
                      color: watchMode !== "hiZ" ? "hsl(var(--primary-foreground))" : "hsl(var(--muted-foreground)/0.9)",
                      opacity: spk && !spk.hasLowZ ? 0.3 : 1,
                      cursor: spk && !spk.hasLowZ ? "not-allowed" : "pointer",
                    }}
                  >
                    Lo-Z
                  </button>
                  <button
                    type="button"
                    disabled={!!spk && !spk.hasHiZ}
                    onClick={() => setValue(`zones.${zIndex}.speakerGroups.${gIndex}.impedanceMode`, "hiZ")}
                    data-testid="button-mode-hiz"
                    className="flex-1 text-[10px] sm:text-[11px] font-medium transition-colors"
                    style={{
                      background: watchMode === "hiZ" ? "hsl(var(--primary))" : "hsl(var(--o-field))",
                      color: watchMode === "hiZ" ? "hsl(var(--primary-foreground))" : "hsl(var(--muted-foreground)/0.9)",
                      opacity: spk && !spk.hasHiZ ? 0.3 : 1,
                      cursor: spk && !spk.hasHiZ ? "not-allowed" : "pointer",
                    }}
                  >
                    Hi-Z
                  </button>
                </div>
              </div>

              <div className="flex sm:flex-row flex-col items-center gap-0 shrink-0">
                {watchSpeakerId && (
                  <SpeakerSpecsPopover speakerId={watchSpeakerId} speakerName={spk?.name || ""} />
                )}
                <button
                  type="button"
                  onClick={() => remove(gIndex)}
                  data-testid="button-remove-group"
                  className="p-1 sm:p-1.5 text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--o-red))] transition-colors rounded hover:bg-[hsl(var(--o-red))]/10"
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
        className="text-[13px] font-medium text-[hsl(var(--primary))] hover:text-[hsl(var(--foreground))] flex items-center gap-1.5 uppercase tracking-wide transition-colors py-1"
      >
        <Plus className="w-3.5 h-3.5" /> Add Speakers
      </button>
    </div>
  );
}
