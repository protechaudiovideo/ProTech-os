import { useState, useEffect, useCallback } from "react";
import { useLocation, Link } from "wouter";
import { useOriginAccess } from "./lib/access";
import { originPath } from "./lib/paths";
import { Plus, Loader2, Trash2, Copy, FolderOpen, Calendar, Briefcase } from "lucide-react";
import { Button } from "@/components/ui/button";
import { jobLabel } from "@/components/job-link";
import type { JobRef } from "@shared/job-links";

interface ZoneConfig {
  name: string;
  speakerGroups: Array<{
    speakerId: string;
    quantity: number;
    impedanceMode: string;
    tapWattage?: number | null;
  }>;
}

interface ProjectConfig {
  zones: ZoneConfig[];
}

interface SavedConfig {
  id: number;
  name: string;
  config: ProjectConfig;
  createdAt: string;
  updatedAt: string;
  zoneCount: number;
  speakerCount: number;
  /** The job the design is for (plan 5.11, DES-003). */
  job?: JobRef | null;
}

const API_BASE = "/api/origin";

// The shared card look (components/ui/card).
const cardStyle: React.CSSProperties = {
  background: "hsl(var(--card))",
  borderRadius: "var(--radius)",
  border: "1px solid hsl(var(--border))",
};

export default function Dashboard() {
  const { canEdit } = useOriginAccess();
  const [, setLocation] = useLocation();
  const [configs, setConfigs] = useState<SavedConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<number | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const fetchConfigs = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/configs`, { credentials: "same-origin" });
      if (res.ok) setConfigs(await res.json());
      else setConfigs([]);
    } catch {
      setConfigs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfigs();
  }, [fetchConfigs]);

  const handleDelete = async (id: number) => {
    const res = await fetch(`${API_BASE}/configs/${id}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    if (res.ok) {
      setConfigs((prev) => prev.filter((c) => c.id !== id));
      showToast("Project deleted");
    }
    setConfirmDeleteId(null);
  };

  const handleDuplicate = async (id: number) => {
    setDuplicatingId(id);
    try {
      const res = await fetch(`${API_BASE}/configs/${id}/duplicate`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (res.ok) {
        await fetchConfigs();
        showToast("Project duplicated");
      }
    } finally {
      setDuplicatingId(null);
    }
  };

  const handleOpen = (config: SavedConfig) => {
    sessionStorage.setItem("loadConfig", JSON.stringify(config));
    setLocation(originPath("project-builder"));
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-heading text-lg font-semibold" data-testid="text-origin-section">Saved designs</h2>
          <p className="text-sm text-muted-foreground">
            Your saved Origin designs and the job each is for. Open, duplicate, or start a new one.
          </p>
        </div>
        <Button asChild className="shrink-0">
          <Link href={originPath("project-builder")} title="New design" data-testid="link-new-project">
            <Plus /> New design
          </Link>
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground)/0.85)]">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : configs.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center rounded py-20"
          style={{
            border: "1px dashed hsl(var(--foreground)/0.12)",
            background: "hsl(var(--foreground)/0.02)",
          }}
        >
          <FolderOpen className="w-10 h-10 text-[hsl(var(--muted-foreground)/0.7)] mb-3" strokeWidth={1} />
          <p className="text-[hsl(var(--muted-foreground))] text-[14px] font-medium mb-1">
            No saved projects yet
          </p>
          <p className="text-[hsl(var(--muted-foreground)/0.7)] text-[12px] mb-4">
            Create your first speaker project to get started.
          </p>
          <Link
            href={originPath("project-builder")}
            className="flex items-center gap-2 px-4 py-2 rounded text-[13px] font-medium text-[hsl(var(--primary-foreground))] transition-colors"
            style={{ background: "hsl(var(--primary))" }}
          >
            <Plus className="w-4 h-4" />
            New Project
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {configs.map((config) => {
            const { zoneCount, speakerCount } = config;
            const updatedDate = new Date(config.updatedAt);
            const isDeleting = confirmDeleteId === config.id;
            const isDuplicating = duplicatingId === config.id;

            return (
              <div
                key={config.id}
                data-testid={`card-project-${config.id}`}
                className="group flex flex-col rounded transition-colors hover:border-[hsl(var(--primary)/0.3)]"
                style={cardStyle}
              >
                <button
                  className="flex-1 text-left p-4"
                  onClick={() => handleOpen(config)}
                >
                  <div className="mb-2 truncate text-sm font-semibold">
                    {config.name}
                  </div>
                  {config.job && (
                    <div className="mb-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid={`text-project-job-${config.id}`}>
                      <Briefcase className="size-3.5 shrink-0" />
                      <span className="truncate">Job: {jobLabel(config.job)}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-3 text-[12px] text-[hsl(var(--muted-foreground))] mb-3">
                    <span>{zoneCount} zone{zoneCount !== 1 ? "s" : ""}</span>
                    <span className="text-[hsl(var(--muted-foreground)/0.45)]">·</span>
                    <span>{speakerCount} speaker{speakerCount !== 1 ? "s" : ""}</span>
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground)/0.7)]">
                    <Calendar className="w-3 h-3" />
                    <span>
                      {updatedDate.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                  </div>
                </button>

                <div
                  className="flex items-center gap-1 px-3 py-2.5"
                  style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}
                >
                  <button
                    onClick={() => handleOpen(config)}
                    data-testid={`button-open-project-${config.id}`}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[11px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.06)] transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Open
                  </button>
                  {canEdit && <button
                    onClick={() => handleDuplicate(config.id)}
                    data-testid={`button-duplicate-project-${config.id}`}
                    disabled={isDuplicating}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[11px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--foreground)/0.06)] transition-colors disabled:opacity-40"
                  >
                    {isDuplicating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Duplicate
                  </button>}
                  <div className="flex-1" />
                  {!canEdit ? null : isDeleting ? (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleDelete(config.id)}
                        data-testid={`button-confirm-delete-project-${config.id}`}
                        className="text-[11px] px-2 py-1 rounded font-medium"
                        style={{
                          background: "hsl(var(--o-red)/0.15)",
                          color: "hsl(var(--o-red))",
                          border: "1px solid hsl(var(--o-red)/0.3)",
                        }}
                      >
                        Delete
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="text-[11px] px-2 py-1 rounded text-[hsl(var(--muted-foreground)/0.85)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteId(config.id)}
                      data-testid={`button-delete-project-${config.id}`}
                      className="p-1.5 rounded text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--o-red))] hover:bg-[hsl(var(--o-red)/0.08)] transition-colors opacity-0 group-hover:opacity-100"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {toastMessage && (
        <div
          className="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-6 z-50 px-4 py-2.5 rounded-md text-sm font-medium text-primary-foreground shadow-md animate-fade-in"
          data-testid="toast-origin"
          style={{ background: "hsl(var(--primary))" }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
