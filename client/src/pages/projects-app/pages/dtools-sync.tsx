import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/pages/projects-app/components/ui/card";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import { Checkbox } from "@/pages/projects-app/components/ui/checkbox";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { 
  RefreshCw, 
  Download, 
  CheckCircle2, 
  ExternalLink,
  CloudDownload,
  AlertCircle,
  Search,
  Clock3,
  History,
  Info,
  AlertTriangle,
} from "lucide-react";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Switch } from "@/pages/projects-app/components/ui/switch";
import { Alert, AlertDescription, AlertTitle } from "@/pages/projects-app/components/ui/alert";
import { useFeatureSettings, useFeatureSettingsMutation } from "@/pages/projects-app/hooks/use-feature-settings";

interface DToolsProject {
  id: string;
  clientId: string;
  clientName: string;
  clientNumber: string;
  name: string;
  number: string;
  systemState: string;
  stageGroup: string;
  stage: string;
  priority: string;
  price: number;
  projectManager: string;
  completedDate: string | null;
  createdDate: string;
  modifiedDate: string;
  isArchived: boolean;
  alreadyImported: boolean;
  localProjectId: string | null;
}

interface DToolsImportRun {
  id: string;
  trigger: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  projectsSeen: number;
  candidates: number;
  imported: number;
  skipped: number;
  error: string | null;
  details: { errors?: string[] } | null;
}

interface DToolsImportStatus {
  configured: boolean;
  enabled: boolean;
  baselineEstablishedAt: string | null;
  nextCheckAt: string | null;
  lastCheckedAt: string | null;
  lastSuccessfulAt: string | null;
  lastError: string | null;
  schedulerEnabled: boolean;
  schedulerProcessLifetimeOnly: true;
  schedulerReason: string;
  running?: boolean;
  scheduler?: {
    enabled: boolean;
    processLifetimeOnly: true;
    intervalHours: number;
  };
  history: DToolsImportRun[];
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return "—";
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return dateStr;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function runStatusClass(status: string): string {
  switch (status.toLowerCase()) {
    case "succeeded":
      return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
    case "failed":
      return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";
    case "running":
      return "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300";
    default:
      return "bg-muted text-muted-foreground";
  }
}

function stateColor(state: string): string {
  switch (state.toLowerCase()) {
    case "new": return "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300";
    case "open": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
    case "completed": return "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400";
    default: return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300";
  }
}

/**
 * The scheduler is process-bound by design. Keep this status/settings panel
 * separate from the project picker so its copy cannot imply that a sleeping
 * autoscale process will perform a check.
 */
function AutomaticImportPanel({ configured }: { configured: boolean }) {
  const {
    features,
    requestedFeatures,
    isLoading: featureSettingsLoading,
    isError: featureSettingsError,
  } = useFeatureSettings();
  const featureMutation = useFeatureSettingsMutation();
  const {
    data: status,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery<DToolsImportStatus>({
    queryKey: ["/api/admin/dtools/import"],
    enabled: configured,
    refetchInterval: 60000,
    staleTime: 30000,
  });

  const requestedEnabled = requestedFeatures?.dtools_auto_import;
  const autoImportEnabled = Boolean(features?.dtools_auto_import);
  const dtoolsEnabled = Boolean(features?.dtools);
  const autoImportReady = Boolean(features) && !featureSettingsError;

  if (featureSettingsLoading || isLoading) {
    return (
      <Card data-testid="card-dtools-auto-import">
        <CardContent className="space-y-3 p-4">
          <Skeleton className="h-5 w-56" />
          <Skeleton className="h-4 w-full max-w-xl" />
          <Skeleton className="h-16 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (isError || !status) {
    return (
      <Card data-testid="card-dtools-auto-import">
        <CardContent className="flex items-center justify-between gap-4 p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            <div>
              <p className="font-medium">Automatic import status unavailable</p>
              <p className="text-sm text-muted-foreground">
                {(error as any)?.message || "Could not load the scheduler settings or recent runs."}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => refetch()} data-testid="button-dtools-auto-import-retry">
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const schedulerIsRunning = autoImportEnabled && status.schedulerEnabled && (status.running === true);
  const schedulerLabel = !autoImportEnabled
    ? "Paused"
    : !status.schedulerEnabled
    ? "Scheduler disabled in development"
    : schedulerIsRunning
      ? "Checking now"
      : "Enabled · process-bound";
  // lastError belongs to the persisted scheduler setting and therefore
  // describes the most recent automatic check, not an older manual run.
  const latestFailure = status.lastError;
  const failureTitle = !autoImportEnabled
    ? "Last check failed; automatic imports are paused"
    : status.schedulerEnabled
      ? "Last check failed — will retry on the next check"
      : "Last check failed; retry is pending while the scheduler is disabled";

  return (
    <Card data-testid="card-dtools-auto-import">
      <CardHeader className="space-y-3 p-4 pb-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock3 className="h-4 w-4" />
              Automatic D-Tools import
            </CardTitle>
            <CardDescription className="mt-1">
              Checks for new D-Tools projects every {status.scheduler?.intervalHours || 12} hours.
            </CardDescription>
          </div>
          <Badge
            variant={autoImportEnabled && status.schedulerEnabled ? "default" : "secondary"}
            className={!status.schedulerEnabled ? "text-amber-700 dark:text-amber-300" : ""}
            data-testid="badge-dtools-auto-import-status"
          >
            {schedulerLabel}
          </Badge>
        </div>
        <div className="flex items-center justify-between gap-6 rounded-lg border p-3">
          <div className="space-y-1">
            <label htmlFor="dtools-auto-import-toggle" className="font-medium">
              Enable automatic imports
            </label>
            <p className="text-sm text-muted-foreground">
              Pause or resume the account setting. A paused setting will not import projects.
            </p>
          </div>
          <Switch
            id="dtools-auto-import-toggle"
            checked={Boolean(requestedEnabled ?? autoImportEnabled)}
            onCheckedChange={(enabled) => featureMutation.mutate({ id: "dtools_auto_import", enabled })}
            disabled={!autoImportReady || !dtoolsEnabled || featureMutation.isPending}
            aria-label="Enable automatic D-Tools imports"
            data-testid="switch-dtools-auto-import"
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0">
        {featureMutation.error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Could not update automatic imports</AlertTitle>
            <AlertDescription>{(featureMutation.error as Error).message || "Try again in a moment."}</AlertDescription>
          </Alert>
        )}
        {!autoImportReady ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Automatic import setting unavailable</AlertTitle>
            <AlertDescription>Optional automatic imports stay unavailable until feature settings load.</AlertDescription>
          </Alert>
        ) : !dtoolsEnabled ? (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertTitle>D-Tools is disabled</AlertTitle>
            <AlertDescription>Your automatic import preference is saved and will resume when D-Tools is enabled.</AlertDescription>
          </Alert>
        ) : !status.schedulerEnabled ? (
          <Alert className="border-amber-300 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/20">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <AlertTitle>Automatic checks are disabled in development</AlertTitle>
            <AlertDescription>
              The saved setting above does not start the scheduler in development. Checks run only in production
              (or when <code className="rounded bg-muted px-1">DTOOLS_AUTO_IMPORT_DEV=true</code> is deliberately enabled).
            </AlertDescription>
          </Alert>
        ) : (
          <Alert className="border-amber-300 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/20">
            <Info className="h-4 w-4 text-amber-600" />
            <AlertTitle>Always-on hosting is required for guaranteed checks</AlertTitle>
            <AlertDescription>
              The scheduler runs only while this server process is alive. Autoscale hosting can sleep, so it cannot
              guarantee a check at the displayed time; use an always-on deployment for dependable 12-hour checks.
            </AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-md bg-muted/50 p-3">
            <p className="text-muted-foreground">Last check</p>
            <p className="mt-1 font-medium">{formatDateTime(status.lastCheckedAt)}</p>
          </div>
          <div className="rounded-md bg-muted/50 p-3">
            <p className="text-muted-foreground">Next check</p>
            <p className="mt-1 font-medium">
              {autoImportEnabled ? formatDateTime(status.nextCheckAt) : "Paused"}
            </p>
          </div>
          <div className="rounded-md bg-muted/50 p-3">
            <p className="text-muted-foreground">Baseline</p>
            <p className="mt-1 font-medium">{formatDateTime(status.baselineEstablishedAt)}</p>
          </div>
        </div>

        <div className="flex items-start gap-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            The first automatic check establishes a baseline. Projects that already existed in D-Tools at that time
            are skipped; only new or newly converted projects are eligible afterward.
          </p>
        </div>

        {latestFailure && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{failureTitle}</AlertTitle>
            <AlertDescription className="whitespace-pre-wrap break-words">
              {latestFailure}
              {status.nextCheckAt && autoImportEnabled && status.schedulerEnabled
                ? ` Next check: ${formatDateTime(status.nextCheckAt)}.`
                : ""}
            </AlertDescription>
          </Alert>
        )}

        <div className="border-t pt-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium">
            <History className="h-4 w-4" />
            Recent runs
          </div>
          {status.history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No automatic import runs yet.</p>
          ) : (
            <div className="space-y-2">
              {status.history.slice(0, 8).map((run) => (
                <div
                  key={run.id}
                  className="flex flex-col gap-1 rounded-md border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                  data-testid={`row-dtools-import-run-${run.id}`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge className={`shrink-0 text-xs ${runStatusClass(run.status)}`}>
                      {run.status}
                    </Badge>
                    <span className="text-muted-foreground">
                      {run.trigger === "automatic" ? "Automatic" : "Manual"} · {formatDateTime(run.startedAt)}
                    </span>
                  </div>
                  <span className="text-muted-foreground">
                    {run.imported} imported · {run.candidates} candidates · {run.skipped} skipped
                  </span>
                  {run.error && (
                    <p className="break-words text-xs text-destructive sm:max-w-[45%]">{run.error}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function DToolsSync() {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const { features: featureSettings, isLoading: featureSettingsLoading } = useFeatureSettings();
  const dtoolsEnabled = Boolean(featureSettings?.dtools);

  const { data: statusData } = useQuery<{ configured: boolean }>({
    queryKey: ["/api/dtools/status"],
  });

  const { data: dtoolsProjects, isLoading, isError, error, refetch, isFetching } = useQuery<DToolsProject[]>({
    queryKey: ["/api/dtools/projects"],
    enabled: statusData?.configured === true,
    staleTime: 60000,
  });

  const syncMutation = useMutation({
    mutationFn: async () => {
      if (!dtoolsEnabled) throw new Error("D-Tools is disabled in Settings.");
      const response = await apiRequest("POST", "/api/admin/dtools/import/run");
      return response.json();
    },
    onSuccess: (data) => {
      toast({
        title: data.status === "failed" ? "Sync completed with errors" : "Sync complete",
        description: data.errors?.length
          ? `Imported ${data.count} project(s). ${data.errors.join(" ")}`
          : data.count > 0
            ? `Imported ${data.count} new project(s).`
            : "No new projects to import. Existing projects are not imported automatically; select them below to import them.",
        variant: data.status === "failed" ? "destructive" : "default",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Sync failed", description: error.message, variant: "destructive" });
    },
    onSettled: () => {
      for (const path of ["/api/dtools/projects", "/api/projects", "/api/admin/dtools/import"]) {
        queryClient.invalidateQueries({ queryKey: [path] });
      }
    },
  });

  const importMutation = useMutation({
    mutationFn: async (dtoolsProjectIds: string[]) => {
      if (!dtoolsEnabled) throw new Error("D-Tools is disabled in Settings.");
      const res = await apiRequest("POST", "/api/dtools/import", { dtoolsProjectIds });
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Projects Imported",
        description: `Successfully imported ${data.count} project${data.count > 1 ? "s" : ""} from D-Tools.`,
      });
      setSelectedIds(new Set());
      queryClient.invalidateQueries({ queryKey: ["/api/dtools/projects"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
    onError: (err: any) => {
      toast({
        title: "Import Failed",
        description: err.message || "Failed to import projects from D-Tools.",
        variant: "destructive",
      });
    },
  });

  const filteredProjects = (dtoolsProjects || []).filter((p) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (p.name || "").toLowerCase().includes(q) ||
      (p.clientName || "").toLowerCase().includes(q) ||
      (p.number || "").toLowerCase().includes(q) ||
      (p.stage || "").toLowerCase().includes(q)
    );
  });

  const availableToImport = filteredProjects.filter((p) => !p.alreadyImported);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === availableToImport.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(availableToImport.map((p) => p.id)));
    }
  };

  if (statusData && !statusData.configured) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 gap-4">
            <AlertCircle className="h-12 w-12 text-muted-foreground" />
            <h3 className="text-lg font-medium" data-testid="text-dtools-not-configured">D-Tools Not Configured</h3>
            <p className="text-muted-foreground text-center max-w-md">
              The D-Tools API key is not set. Please add your API key as the <code className="bg-muted px-1 rounded">DTOOLS_API_KEY</code> environment secret to enable this integration.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-dtools-title">D-Tools Cloud Sync</h1>
          <p className="text-muted-foreground mt-1">
            Import projects from D-Tools Cloud into your checklist.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button 
            variant="outline" 
            size="sm" 
            onClick={() => syncMutation.mutate()}
             disabled={featureSettingsLoading || !dtoolsEnabled || syncMutation.isPending || importMutation.isPending}
            data-testid="button-dtools-refresh"
          >
            <RefreshCw className={`h-4 w-4 mr-1 ${syncMutation.isPending ? "animate-spin" : ""}`} />
            {syncMutation.isPending ? "Syncing…" : "Sync now"}
          </Button>
          <Button
            size="sm"
            onClick={() => importMutation.mutate(Array.from(selectedIds))}
             disabled={featureSettingsLoading || !dtoolsEnabled || selectedIds.size === 0 || importMutation.isPending || syncMutation.isPending}
            data-testid="button-dtools-import"
          >
            <Download className="h-4 w-4 mr-1" />
            Import {selectedIds.size > 0 ? `(${selectedIds.size})` : ""}
          </Button>
        </div>
      </div>

      <AutomaticImportPanel configured={statusData?.configured === true} />

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search by name, client, or project number..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-9"
          data-testid="input-dtools-search"
        />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : isError ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 gap-4">
            <AlertCircle className="h-12 w-12 text-destructive" />
            <h3 className="text-lg font-medium">Failed to Load Projects</h3>
            <p className="text-muted-foreground text-center max-w-md">
              {(error as any)?.message || "Could not connect to D-Tools Cloud API. Please check your API key."}
            </p>
            <Button variant="outline" onClick={() => refetch()} data-testid="button-dtools-retry">
              Try Again
            </Button>
          </CardContent>
        </Card>
      ) : filteredProjects.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 gap-4">
            <CloudDownload className="h-12 w-12 text-muted-foreground" />
            <h3 className="text-lg font-medium">No Projects Found</h3>
            <p className="text-muted-foreground text-center">
              {searchQuery ? "No projects match your search." : "No projects found in your D-Tools Cloud account."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {availableToImport.length > 0 && (
            <div className="flex items-center gap-2 px-1 pb-1">
              <Checkbox
                checked={selectedIds.size === availableToImport.length && availableToImport.length > 0}
                onCheckedChange={toggleSelectAll}
                data-testid="checkbox-dtools-select-all"
              />
              <span className="text-sm text-muted-foreground">
                Select all available ({availableToImport.length})
              </span>
            </div>
          )}

          {filteredProjects.map((project) => (
            <Card
              key={project.id}
              className={`transition-colors ${
                project.alreadyImported
                  ? "opacity-60"
                  : selectedIds.has(project.id)
                  ? "ring-2 ring-primary"
                  : "hover:bg-accent/50 cursor-pointer"
              }`}
              onClick={() => {
                if (!project.alreadyImported) toggleSelect(project.id);
              }}
              data-testid={`card-dtools-project-${project.number}`}
            >
              <CardContent className="flex items-center gap-4 p-4">
                <div className="shrink-0">
                  {project.alreadyImported ? (
                    <CheckCircle2 className="h-5 w-5 text-green-500" />
                  ) : (
                    <Checkbox
                      checked={selectedIds.has(project.id)}
                      onCheckedChange={() => toggleSelect(project.id)}
                      onClick={(e) => e.stopPropagation()}
                      data-testid={`checkbox-dtools-${project.number}`}
                    />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium truncate" data-testid={`text-dtools-name-${project.number}`}>
                      {project.name}
                    </span>
                    <Badge variant="outline" className="text-xs shrink-0">
                      {project.number}
                    </Badge>
                    <Badge className={`text-xs shrink-0 ${stateColor(project.systemState)}`}>
                      {project.systemState}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-sm text-muted-foreground flex-wrap">
                    <span>{project.clientName}</span>
                    <span>·</span>
                    <span>{project.stage}</span>
                    <span>·</span>
                    <span>{formatCurrency(project.price)}</span>
                    <span>·</span>
                    <span>{formatDate(project.createdDate)}</span>
                  </div>
                </div>

                <div className="shrink-0">
                  {project.alreadyImported && project.localProjectId ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/projects/${project.localProjectId}`);
                      }}
                      data-testid={`button-dtools-view-${project.number}`}
                    >
                      <ExternalLink className="h-4 w-4 mr-1" />
                      View
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {importMutation.isPending && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center">
          <Card className="w-80">
            <CardContent className="flex flex-col items-center gap-4 py-8">
              <RefreshCw className="h-8 w-8 animate-spin text-primary" />
              <p className="font-medium">Importing projects...</p>
              <p className="text-sm text-muted-foreground">This may take a moment.</p>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
