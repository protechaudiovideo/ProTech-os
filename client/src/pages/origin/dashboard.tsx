import { groupedRows } from '@/components/ui/collection-styles';
import { PageTools } from "@/shell/PageTools";
import { useState, useEffect, useCallback } from "react";
import { useLocation, Link } from "wouter";
import { useOriginAccess } from "./lib/access";
import { originPath } from "./lib/paths";
import { Plus, Search, Loader2, Trash2, Copy, FolderOpen, Calendar, Briefcase } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/load-error";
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

export default function Dashboard() {
  const { canEdit } = useOriginAccess();
  const [, setLocation] = useLocation();
  const [search, setSearch] = useState("");
  const [configs, setConfigs] = useState<SavedConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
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
      setLoadFailed(false);
      const res = await fetch(`${API_BASE}/configs`, { credentials: "same-origin" });
      if (!res.ok) throw new Error("Could not load saved designs");
      setConfigs(await res.json());
    } catch {
      setLoadFailed(true);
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

  const term = search.trim().toLowerCase();
  const matches = configs.filter(config => !term ||
    [config.name, config.job && jobLabel(config.job)].join(" ").toLowerCase().includes(term));

  return (
    <div className="max-w-5xl space-y-3">
      <PageTools
        search={
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
            <Input type="search" aria-label="Search designs" placeholder="Search designs" value={search}
              onChange={e => setSearch(e.target.value)} className="min-w-0 pl-9" />
          </div>
        }
        action={<Button asChild size="sm">
          <Link href={originPath("project-builder")} title="New design" data-testid="link-new-project">
            <Plus /> New design
          </Link>
        </Button>}
      />
      <h2 className="text-[15px] font-semibold text-ink" data-testid="text-origin-section">Saved designs</h2>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-ink-muted">
          <Loader2 className="size-5 animate-spin" />
        </div>
      ) : loadFailed ? (
        <LoadError label="saved designs" retry={() => void fetchConfigs()} />
      ) : configs.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface py-10 text-center">
          <FolderOpen className="mb-2 size-6 text-ink-muted" strokeWidth={1.5} />
          <p className="mb-0.5 text-sm font-medium text-ink">
            No saved projects yet
          </p>
          <p className="mb-3 text-xs text-ink-muted">
            Saved designs keep your zones, speakers and amplifier choices together.
          </p>
        </div>
      ) : matches.length === 0 ? (
        <p role="status" className="text-sm text-ink-muted">No matching designs.</p>
      ) : (
        /* One grouped list: the design (name, job, zones · speakers · date) opens on tap; Open, Duplicate and Delete sit
           small at the right (wrapping under it on narrow phones). */
        <ul className={groupedRows}>
          {matches.map((config) => {
            const { zoneCount, speakerCount } = config;
            const updatedDate = new Date(config.updatedAt);
            const isDeleting = confirmDeleteId === config.id;
            const isDuplicating = duplicatingId === config.id;
            const action = "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-muted transition-colors hover:bg-surface-sunk hover:text-ink disabled:opacity-40";

            return (
              <li
                key={config.id}
                data-testid={`card-project-${config.id}`}
                className="group flex flex-wrap items-center gap-x-2 gap-y-1 py-2 pl-3.5 pr-2"
              >
                <button
                  className="min-w-0 flex-1 basis-56 text-left"
                  onClick={() => handleOpen(config)}
                >
                  <div className="break-words text-[14px] font-medium leading-[19px] text-ink">
                    {config.name}
                  </div>
                  {config.job && (
                    <div className="flex min-w-0 items-center gap-1 text-xs text-ink-muted" data-testid={`text-project-job-${config.id}`}>
                      <Briefcase className="size-3 shrink-0" />
                      <span className="break-words">Job: {jobLabel(config.job)}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink-muted">
                    <span>{zoneCount} zone{zoneCount !== 1 ? "s" : ""}</span>
                    <span aria-hidden>·</span>
                    <span>{speakerCount} speaker{speakerCount !== 1 ? "s" : ""}</span>
                    <span aria-hidden>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="size-3" />
                      {updatedDate.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                  </div>
                </button>

                <div className="ml-auto flex shrink-0 items-center gap-0.5">
                  <button
                    onClick={() => handleOpen(config)}
                    data-testid={`button-open-project-${config.id}`}
                    className={action}
                  >
                    <FolderOpen className="size-3.5" />
                    Open
                  </button>
                  {canEdit && <button
                    onClick={() => handleDuplicate(config.id)}
                    data-testid={`button-duplicate-project-${config.id}`}
                    disabled={isDuplicating}
                    className={action}
                  >
                    {isDuplicating ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    Duplicate
                  </button>}
                  {!canEdit ? null : isDeleting ? (
                    <div className="flex items-center gap-0.5">
                      <button
                        onClick={() => handleDelete(config.id)}
                        data-testid={`button-confirm-delete-project-${config.id}`}
                        className="rounded-md bg-destructive/10 px-2 py-1 text-xs font-medium text-destructive"
                      >
                        Delete
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-md px-2 py-1 text-xs text-ink-muted"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteId(config.id)}
                      data-testid={`button-delete-project-${config.id}`}
                      aria-label="Delete"
                      className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-destructive/10 hover:text-destructive md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {toastMessage && (
        <div
          className="fixed bottom-[calc(1.5rem+var(--shell-bottom-inset))] right-6 z-50 px-4 py-2.5 rounded-md text-sm font-medium text-primary-foreground shadow-md animate-fade-in"
          data-testid="toast-origin"
          style={{ background: "hsl(var(--primary))" }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
