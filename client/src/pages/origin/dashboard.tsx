import { SavedDesignActions } from "./components/saved-design-actions";
import { groupedRows } from '@/components/ui/collection-styles';
import { PageTools } from "@/shell/PageTools";
import { useState, useEffect, useCallback } from "react";
import { useLocation, Link } from "wouter";
import { useOriginAccess } from "./lib/access";
import { originPath } from "./lib/paths";
import { Plus, Loader2, FolderOpen, Calendar, Briefcase } from "lucide-react";
import { SearchField } from "@/components/ui/search-field";
import { EmptyState } from "@/components/ds/empty-state";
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
        search={configs.length > 0 && (
          <SearchField inToolbar label="Search designs" value={search} className="flex-1"
            onChange={e => setSearch(e.target.value)} />
        )}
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
        <EmptyState density="compact" icon={FolderOpen} title="No saved projects yet"
          className="rounded-surface border border-dashed border-line bg-surface"
          description="Saved designs keep your zones, speakers and amplifier choices together." />
      ) : matches.length === 0 ? (
        <div role="status"><EmptyState density="compact" title="No matching designs." onClearFilter={() => setSearch('')} /></div>
      ) : (
        <ul className={groupedRows}>
          {matches.map((config) => {
            const { zoneCount, speakerCount } = config;
            const updatedDate = new Date(config.updatedAt);
            const isDeleting = confirmDeleteId === config.id;
            const isDuplicating = duplicatingId === config.id;

            return (
              <li
                key={config.id}
                data-testid={`card-project-${config.id}`}
                className="flex items-center gap-2 py-2 pl-3.5 pr-2"
              >
                <Button surface="item" type="button"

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
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="size-3" />
                      {updatedDate.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                  </div>
                </Button>

                <SavedDesignActions id={config.id} name={config.name} canEdit={canEdit}
                  confirming={isDeleting} duplicating={isDuplicating}
                  onOpen={() => handleOpen(config)} onDuplicate={() => handleDuplicate(config.id)}
                  onConfirmChange={setConfirmDeleteId} onDelete={() => handleDelete(config.id)} />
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
