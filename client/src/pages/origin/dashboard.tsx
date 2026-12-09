import { useState, useEffect, useCallback } from "react";
import { useLocation, Link } from "wouter";
import { useOriginAccess } from "./lib/access";
import { Plus, Loader2, Trash2, Copy, FolderOpen, Calendar } from "lucide-react";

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
}

const API_BASE = "/api/origin";

const cardStyle: React.CSSProperties = {
  background: "hsl(var(--card))",
  borderRadius: 4,
  border: "1px solid hsl(var(--foreground)/0.06)",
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
    setLocation("/origin/project-builder");
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h5 className="text-[hsl(var(--foreground))] text-[1.1rem] font-semibold mb-0.5">Dashboard</h5>
          <p className="text-[hsl(var(--muted-foreground))] text-[12px] font-normal">
            Your saved speaker projects. Open, duplicate, or start a new one.
          </p>
        </div>
        <Link
          href="/origin/project-builder"
          title="New project"
          data-testid="link-new-project"
          className="flex items-center justify-center w-8 h-8 rounded text-[hsl(var(--primary-foreground))] transition-colors shrink-0"
          style={{ background: "hsl(var(--primary))" }}
        >
          <Plus className="w-4 h-4" strokeWidth={2} />
        </Link>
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
            href="/origin/project-builder"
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
                  <div className="text-[14px] font-semibold text-[hsl(var(--foreground))] mb-2 truncate">
                    {config.name}
                  </div>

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
          className="fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded text-[13px] font-medium text-[hsl(var(--primary-foreground))] animate-fade-in"
          data-testid="toast-origin"
          style={{ background: "hsl(var(--primary))" }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
