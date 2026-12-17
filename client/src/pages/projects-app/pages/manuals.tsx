import { GuideLinks } from '../components/guide-links';
import { EditIcon } from "@/components/ds/edit-icon";
import { LoadError } from '@/components/load-error';
import { useState, useRef, useMemo, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, projectsFetch, projectsUrl } from "@/pages/projects-app/lib/queryClient";
import { Upload, Trash2, FileText, Search, BookOpen, X, Loader2, Sparkles, CheckCircle2, XCircle, Check, Link2, Download, MoreHorizontal, ExternalLink, FileArchive } from "lucide-react";
import type { ProductManual } from "@shared/schema/projects";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ds/icon-button";
import { cn } from "@/lib/utils";
import { MANUAL_CATEGORIES, MANUAL_CATEGORY_LABELS, isManualCategory, type ManualCategory } from "@shared/projects/manual-categories";
import { manualCoverage } from "@shared/projects/catalog-manuals";
import { ManualRestoreDialog } from "@/pages/projects-app/components/manual-restore-dialog";
import { MANUAL_DIRECT_UPLOAD_OVER, uploadManualDirect } from "@/pages/projects-app/lib/manual-upload";

/** GET /api/manuals adds where each manual's PDF is: stored (opens), link (outside address) or missing (not moved yet). */
type Manual = ProductManual & { fileStatus?: "stored" | "link" | "missing" };
type CategoryFilter = "all" | ManualCategory;

const NOT_MOVED_NOTE = "This manual's PDF is still in the old Projects app. It opens here once the manual files are moved over.";
const categoryOf = (manual: Manual): ManualCategory => (isManualCategory(manual.category) ? manual.category : "other");

export default function Manuals() {
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const manualUploadsEnabled = Boolean(features?.manual_uploads);
  const manualMatchingEnabled = Boolean(features?.manual_matching);
  const aiManualMatchingEnabled = Boolean(features?.ai_manual_matching);
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const { user } = useAuth();
  // Admins and managers change a manual's category from its row menu (the same rights as renaming).
  const canChangeCategory = manualUploadsEnabled && (user?.role === "admin" || user?.role === "manager");
  const [reuse, setReuse] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [selectedManualIds, setSelectedManualIds] = useState<Set<string>>(new Set());
  const [aiMatchResults, setAiMatchResults] = useState<Array<{ manualId: string; oldName: string; newName: string; matched: boolean }> | null>(null);
  const [editingManualId, setEditingManualId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [isEditMode, setIsEditMode] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: manuals = [], isLoading, error, refetch } = useQuery<Manual[]>({
    queryKey: ["/api/manuals"],
  });
  // Manuals copied from the old app whose PDF is not here yet: admins and managers restore them from a zip.
  const missingCount = manuals.filter((m) => m.fileStatus === "missing").length;
  const [restoreOpen, setRestoreOpen] = useState(false);

  const [autoMatchStatus, setAutoMatchStatus] = useState<string | null>(null);

  const exitEditMode = () => {
    setIsEditMode(false);
    setSelectedManualIds(new Set());
    setEditingManualId(null);
    setEditingName("");
  };

  const bulkUploadMutation = useMutation({
    mutationFn: async (files: File[]) => {
      if (!manualUploadsEnabled) throw new Error("Manual uploads are disabled in Settings.");
      const results: { reused: number; success: number; failed: number; errors: string[]; uploadedIds: string[] } = { reused: 0, success: 0, failed: 0, errors: [], uploadedIds: [] };

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (manualCoverage(file.name) && manuals.some(m => m.fileName === file.name && m.fileStatus !== 'missing')) continue;
        const name = file.name.replace(/\.pdf$/i, "");
        setUploadProgress({ current: i + 1, total: files.length, fileName: file.name });

        try {
          if (reuse && manualMatchingEnabled && manualCoverage(file.name) &&
              manuals.some(m => m.fileStatus === 'stored' && m.fileSize === file.size)) {
            const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
            const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
            const compared = await apiRequest('POST', '/api/manuals/reuse-pdf', { fileName: file.name, size: file.size, digest });
            if ((await compared.json()).reused) {
              results.reused++;
              continue;
            }
          }
          // ProTech OS: PDFs over 4 MB go straight to file storage (a request through the server stops at about 4.5 MB).
          let uploaded: { id: string } | null = file.size > MANUAL_DIRECT_UPLOAD_OVER ? await uploadManualDirect(file, name) : null;
          if (!uploaded) {
            const formData = new FormData();
            formData.append("file", file);
            formData.append("name", name);
            const res = await projectsFetch("/api/manuals/upload", {
              method: "POST",
              body: formData,
              credentials: "include",
            });
            if (!res.ok) {
              const err = await res.json().catch(() => ({ message: "Upload failed" }));
              throw new Error(err.message);
            }
            uploaded = await res.json() as { id: string };
          }
          // Model-specific filenames already identify the exact products. Avoid AI renames and broad rematching.
          if (!manualCoverage(file.name)) results.uploadedIds.push(uploaded.id);
          results.success++;
        } catch (err: any) {
          results.failed++;
          results.errors.push(`${file.name}: ${err.message}`);
        }
      }

      return results;
    },
    onSuccess: async (results) => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      setSelectedFiles([]);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";

      setReuse(false);
      if (results.failed === 0) {
        toast({ title: `${results.success} manual${results.success !== 1 ? "s" : ""} uploaded successfully · ${results.reused} reused` });
      } else {
        toast({
          title: `${results.success} uploaded, ${results.reused} reused, ${results.failed} failed`,
          description: results.errors.join("; "),
          variant: "destructive",
        });
      }

      if (results.uploadedIds.length > 0 && aiManualMatchingEnabled) {
        setAutoMatchStatus("Matching manuals to products...");
        try {
          const res = await projectsFetch("/api/manuals/ai-match", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ manualIds: results.uploadedIds }),
            credentials: "include",
          });
          if (res.ok) {
            const data = await res.json();
            queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
            setAiMatchResults(data.results);
            if (data.matched > 0) {
              toast({
                title: `Auto-matched ${data.matched} of ${data.total} manuals`,
                description: "Manuals were renamed to match their products",
              });
            } else {
              setAutoMatchStatus(null);
            }
          } else {
            const errText = await res.text();
            console.log("Auto-match not available:", errText);
          }
        } catch (err) {
          console.log("Auto-match skipped:", err);
        }
        setAutoMatchStatus(null);
      }
    },
    onError: (err: Error) => {
      setUploadProgress(null);
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/manuals/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      toast({ title: "Manual deleted" });
    },
    onError: () => {
      toast({ title: "Failed to delete manual", variant: "destructive" });
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await apiRequest("DELETE", `/api/manuals/${id}`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      setSelectedManualIds(new Set());
      toast({ title: `Deleted ${selectedManualIds.size} manual${selectedManualIds.size !== 1 ? "s" : ""}` });
    },
    onError: () => {
      toast({ title: "Failed to delete manuals", variant: "destructive" });
    },
  });

  const renameMutation = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      await apiRequest("PATCH", `/api/manuals/${id}`, { name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      setEditingManualId(null);
      toast({ title: "Manual renamed" });
    },
    onError: () => {
      toast({ title: "Failed to rename manual", variant: "destructive" });
    },
  });

  const categoryMutation = useMutation({
    mutationFn: async ({ id, category }: { id: string; category: ManualCategory }) => {
      await apiRequest("PATCH", `/api/manuals/${id}`, { category });
    },
    onSuccess: (_data, { category }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      toast({ title: `Moved to ${MANUAL_CATEGORY_LABELS[category]}` });
    },
    onError: () => {
      toast({ title: "Failed to change category", variant: "destructive" });
    },
  });

  const aiMatchMutation = useMutation({
    mutationFn: async (manualIds: string[]) => {
      if (!aiManualMatchingEnabled) throw new Error("AI manual matching is disabled in Settings.");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000);
      try {
        const res = await projectsFetch("/api/manuals/ai-match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ manualIds }),
          credentials: "include",
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) {
          const errBody = await res.text();
          throw new Error(errBody || `Server error: ${res.status}`);
        }
        return await res.json();
      } catch (err: any) {
        clearTimeout(timeoutId);
        if (err.name === "AbortError") {
          throw new Error("Request timed out. The product library may be too large or unavailable.");
        }
        throw err;
      }
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      setSelectedManualIds(new Set());
      setAiMatchResults(data.results);
      toast({
        title: `AI matching complete`,
        description: `${data.matched} of ${data.total} manuals matched to products`,
      });
    },
    onError: (err: Error) => {
      console.error("AI match error:", err);
      toast({ title: "AI matching failed", description: err.message, variant: "destructive" });
    },
  });

  const linkToItemsMutation = useMutation({
    mutationFn: async () => {
      if (!manualMatchingEnabled) throw new Error("Manual matching is disabled in Settings.");
      const res = await projectsFetch("/api/manuals/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to link manuals to items");
      return await res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Manuals linked to items",
        description: data.message || `${data.matched} items linked across all projects`,
      });
    },
    onError: () => {
      toast({ title: "Failed to link manuals to items", variant: "destructive" });
    },
  });

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!manualUploadsEnabled) return;
    const files = Array.from(e.target.files || []);
    setSelectedFiles(prev => [...prev, ...files]);
  };

  const removeSelectedFile = (index: number) => {
    setSelectedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const handleUpload = () => {
    if (!manualUploadsEnabled || selectedFiles.length === 0) return;
    bulkUploadMutation.mutate(selectedFiles);
  };

  const toggleManualSelection = (id: string) => {
    setSelectedManualIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedManualIds.size === filteredManuals.length) {
      setSelectedManualIds(new Set());
    } else {
      setSelectedManualIds(new Set(filteredManuals.map(m => m.id)));
    }
  };

  const handleAiMatch = () => {
    const ids = Array.from(selectedManualIds);
    if (!aiManualMatchingEnabled || ids.length === 0) return;
    setAiMatchResults(null);
    aiMatchMutation.mutate(ids);
  };

  const searchedManuals = useMemo(() => manuals
    .filter((m) =>
      m.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      m.fileName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      m.matchName?.toLowerCase().includes(searchTerm.toLowerCase())
    )
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
  [manuals, searchTerm]);
  // Counts follow the search, so the filter row says how many of the found manuals are in each category.
  const categoryCounts = useMemo(() => {
    const counts = Object.fromEntries(MANUAL_CATEGORIES.map((c) => [c, 0])) as Record<ManualCategory, number>;
    for (const m of searchedManuals) counts[categoryOf(m)]++;
    return counts;
  }, [searchedManuals]);
  const filteredManuals = categoryFilter === "all" ? searchedManuals : searchedManuals.filter((m) => categoryOf(m) === categoryFilter);
  // Grouped by category in a fixed order, A–Z inside each group.
  const groups = MANUAL_CATEGORIES
    .map((category) => ({ category, manuals: filteredManuals.filter((m) => categoryOf(m) === category) }))
    .filter((g) => g.manuals.length > 0);
  const filterOptions: Array<{ value: CategoryFilter; label: string; count: number }> = [
    { value: "all", label: "All", count: searchedManuals.length },
    ...MANUAL_CATEGORIES
      .filter((c) => categoryCounts[c] > 0 || c === categoryFilter)
      .map((c) => ({ value: c as CategoryFilter, label: MANUAL_CATEGORY_LABELS[c], count: categoryCounts[c] })),
  ];

  const formatFileSize = (bytes: number | null) => {
    if (!bytes) return "Unknown";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getAiResult = (manualId: string) => {
    return aiMatchResults?.find(r => r.manualId === manualId);
  };

  const startEditing = (manual: ProductManual) => {
    setEditingManualId(manual.id);
    setEditingName(manual.name);
    setTimeout(() => editInputRef.current?.focus(), 50);
  };

  const submitRename = () => {
    if (!editingManualId || !editingName.trim()) return;
    renameMutation.mutate({ id: editingManualId, name: editingName.trim() });
  };

  const cancelEditing = () => {
    setEditingManualId(null);
    setEditingName("");
  };

  const editAction = "gap-1 md:rounded-full max-md:flex-1 max-md:min-w-0 max-md:min-h-11! max-md:flex-col max-md:gap-0.5 max-md:px-0 max-md:text-xs";

  return (
    <div className={cn("p-4 md:p-6 max-w-4xl mx-auto space-y-5", isEditMode ? "md:pb-44" : "md:pb-28")} data-testid="page-manuals">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-page-title">Product Manuals</h1>
        <p className="text-muted-foreground mt-1">
          Upload PDFs for project equipment. For exact catalog matches, name a file like “Brand - Model1, Model2 - Installation.pdf”.
        </p>
      </div>

      {!featureSettingsLoading && !manualUploadsEnabled && !bulkUploadMutation.isPending ? (
        <p role="status" className="rounded-xl bg-muted px-3 py-2 text-sm text-muted-foreground">Manual uploads are off. You can still browse the library.</p>
      ) : (
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Upload className="h-4 w-4" />
            Upload Manuals
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf"
              multiple
              onChange={handleFilesSelected}
              className="hidden"
              data-testid="input-manual-file"
            />
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1"
              disabled={featureSettingsLoading || !manualUploadsEnabled || bulkUploadMutation.isPending}
              data-testid="button-choose-files"
            >
              <FileText className="h-4 w-4 mr-2" />
              Choose PDFs
            </Button>
            <Button
              onClick={handleUpload}
              disabled={featureSettingsLoading || !manualUploadsEnabled || selectedFiles.length === 0 || bulkUploadMutation.isPending}
              className="shrink-0"
              data-testid="button-upload-manuals"
            >
              {bulkUploadMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Uploading...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4 mr-2" />
                  Upload {selectedFiles.length > 0 ? `(${selectedFiles.length})` : ""}
                </>
              )}
            </Button>
          </div>

          {canChangeCategory && !isLoading && !error && <GuideLinks manuals={manuals} refresh={() => void refetch()} allowLinks={manualMatchingEnabled} />}
          {selectedFiles.length > 0 && !bulkUploadMutation.isPending && (
            <div className="space-y-1.5">
              {canChangeCategory && manualMatchingEnabled && selectedFiles.some(f => manualCoverage(f.name)) &&
                <label className="flex items-center gap-2 py-2 text-sm">
                  <Checkbox checked={reuse} onCheckedChange={v => setReuse(v === true)} />
                  Reuse identical PDFs and prefix their filenames with the new model codes. Keep titles and project links.
                </label>}
              <p className="text-xs text-muted-foreground">
                {selectedFiles.length} file{selectedFiles.length !== 1 ? "s" : ""} selected — names will be taken from file names
              </p>
              <div className="flex flex-wrap gap-2">
                {selectedFiles.map((file, i) => (
                  <Badge key={i} variant="secondary" className="gap-1 pr-1">
                    <FileText className="h-3 w-3 text-red-500" />
                    <span className="max-w-[200px] truncate text-xs">{file.name}</span>
                    <button
                      onClick={() => removeSelectedFile(i)}
                      className="ml-0.5 rounded-full hover:bg-muted-foreground/20 p-0.5"
                      data-testid={`button-remove-file-${i}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {uploadProgress && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground truncate mr-2">
                  Uploading {uploadProgress.fileName}
                </span>
                <span className="text-muted-foreground shrink-0">
                  {uploadProgress.current} / {uploadProgress.total}
                </span>
              </div>
              <Progress value={(uploadProgress.current / uploadProgress.total) * 100} className="h-2" />
            </div>
          )}

          {canChangeCategory && (missingCount > 0 || restoreOpen) && (
            <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-sunk px-3 py-2.5 sm:flex-row sm:items-center" data-testid="panel-restore-manuals">
              <p className="flex-1 text-sm text-ink-muted" data-testid="text-manuals-missing">
                {missingCount === 1 ? "1 manual is" : `${missingCount} manuals are`} waiting for {missingCount === 1 ? "its" : "their"} PDF from the old Projects app.
              </p>
              <Button variant="outline" size="sm" className="shrink-0" onClick={() => setRestoreOpen(true)} data-testid="button-restore-manuals">
                <FileArchive className="h-4 w-4 mr-2" />
                Restore files from a zip
              </Button>
            </div>
          )}

          {autoMatchStatus && (
            <div className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{autoMatchStatus}</span>
            </div>
          )}
        </CardContent>
      </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 max-sm:basis-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            aria-label="Search manuals"
            placeholder="Search…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-9"
            data-testid="input-search-manuals"
          />
        </div>
        <Badge variant="secondary" data-testid="text-manual-count">
          {error ? "Unavailable" : isLoading ? "Loading…" : `${manuals.length} manual${manuals.length !== 1 ? "s" : ""}`}
        </Badge>
        {!isEditMode && manuals.length > 0 && (
          <Button size="sm" variant="ghost" className="text-primary" onClick={() => setIsEditMode(true)}>
            <EditIcon /> Edit
          </Button>
        )}
        {manuals.length > 0 && (
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 shrink-0"
            asChild
            data-testid="button-download-zip"
          >
            <a
              href="/api/projects/manuals/download-zip"
              download
              aria-label="Download all manuals as a zip"
              onClick={async (e) => {
                // ProTech OS: a library too big for one download is said here, not as a failed download.
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                const link = e.currentTarget;
                const res = await projectsFetch("/api/manuals/download-zip?check=1", { credentials: "include", headers: { Accept: "application/json" } }).catch(() => null);
                if (res && !res.ok) {
                  const body = await res.json().catch(() => null) as { message?: string } | null;
                  toast({ title: "Can't zip all manuals here", description: body?.message ?? "Please try again.", variant: "destructive" });
                  return;
                }
                const go = document.createElement("a");
                go.href = link.href;
                go.download = "";
                go.click();
              }}
            >
              <Download className="h-4 w-4" />
            </a>
          </Button>
        )}
      </div>

      {manuals.length > 0 && (
        <div className="no-scrollbar -mx-4 -mt-2 flex items-center gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="group" aria-label="Manual type" data-testid="filter-manual-category">
          {filterOptions.map((option) => {
            const active = categoryFilter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setCategoryFilter(option.value)}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-medium transition-colors",
                  active ? "bg-brand-soft text-brand-ink" : "bg-surface-sunk text-ink-muted hover:text-ink",
                )}
                data-testid={`filter-manual-category-${option.value}`}
              >
                {option.label}
                <span className={cn("tabular-nums font-normal", active ? "text-brand-ink/80" : "opacity-80")}>{option.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {isEditMode && filteredManuals.length > 0 && (
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Checkbox
              checked={selectedManualIds.size === filteredManuals.length && filteredManuals.length > 0}
              onCheckedChange={toggleSelectAll}
              data-testid="checkbox-select-all-manuals"
            />
            <span className="text-sm text-muted-foreground">
              {selectedManualIds.size > 0 ? `${selectedManualIds.size} selected` : "Select all"}
            </span>
          </div>
        </div>
      )}

      {aiMatchResults && (
        <Card className="border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/20">
          <CardContent className="py-3 px-4 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">AI Match Results</p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setAiMatchResults(null)}
                className="h-6 px-2 text-xs"
              >
                Dismiss
              </Button>
            </div>
            <div className="space-y-1">
              {aiMatchResults.map((result) => (
                <div key={result.manualId} className="flex items-center gap-2 text-sm">
                  {result.matched ? (
                    <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                  ) : (
                    <XCircle className="h-4 w-4 text-muted-foreground shrink-0" />
                  )}
                  <span className="truncate">
                    {result.matched ? (
                      <>
                        <span className="text-muted-foreground line-through">{result.oldName}</span>
                        {" → "}
                        <span className="font-medium text-green-700 dark:text-green-400">{result.newName}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">{result.oldName} — no match found</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {error ? <LoadError label="product manuals" error={error} retry={() => void refetch()} /> : isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : filteredManuals.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-10 text-center">
            <BookOpen className="h-6 w-6 text-muted-foreground/60 mb-3" />
            <h3 className="text-[15px] font-semibold">
              {searchTerm || categoryFilter !== "all" ? "No manuals found" : "No manuals uploaded yet"}
            </h3>
            <p className="text-sm text-muted-foreground mt-1">
              {searchTerm
                ? "Try a different search term"
                : categoryFilter !== "all"
                  ? `No manuals in ${MANUAL_CATEGORY_LABELS[categoryFilter]} yet.`
                  : "Upload product manuals above. They'll be automatically matched to items in your projects."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4" data-testid="list-manuals">
          {groups.map((group) => (
            <section key={group.category} className="min-w-0" data-testid={`group-manuals-${group.category}`}>
              <h2 className="flex items-baseline gap-1.5 px-1 pb-1.5 text-[13px] font-semibold leading-[18px] text-ink-muted">
                {MANUAL_CATEGORY_LABELS[group.category]}
                <span className="font-normal tabular-nums">{group.manuals.length}</span>
              </h2>
              <ul data-glass-off="" className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                {group.manuals.map((manual) => (
                  <ManualRow
                    key={manual.id}
                    manual={manual}
                    isEditMode={isEditMode}
                    selected={selectedManualIds.has(manual.id)}
                    onToggleSelected={() => toggleManualSelection(manual.id)}
                    editing={isEditMode && editingManualId === manual.id}
                    editingName={editingName}
                    setEditingName={setEditingName}
                    editInputRef={editInputRef}
                    onStartEditing={() => startEditing(manual)}
                    onSubmitRename={submitRename}
                    onCancelEditing={cancelEditing}
                    renamePending={renameMutation.isPending}
                    aiMatched={!!getAiResult(manual.id)?.matched}
                    sizeLabel={formatFileSize(manual.fileSize)}
                    canChangeCategory={canChangeCategory}
                    onChangeCategory={(category) => categoryMutation.mutate({ id: manual.id, category })}
                    onDelete={() => {
                      if (window.confirm('Delete “' + manual.name + '” from the library and all linked items?')) deleteMutation.mutate(manual.id);
                    }}
                    deletePending={deleteMutation.isPending}
                    onNotMoved={() => toast({ title: "File not moved yet", description: NOT_MOVED_NOTE })}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {/* On phones Done shares the accessory row so it can't overlap the selection actions. */}
      {createPortal(
        <div data-floating-bar="" className={isEditMode
          ? "fixed inset-x-3 bottom-[var(--shell-accessory-bottom)] z-[9999] mx-auto flex max-w-md items-center gap-1 rounded-2xl border bg-card/95 p-1 shadow-lg backdrop-blur-md md:contents"
          : "contents"}>
          {isEditMode && (
            <div className="contents md:fixed md:inset-x-0 md:bottom-[calc(6rem+var(--shell-bottom-inset))] md:z-[9999] md:mx-auto md:flex md:w-fit md:items-center md:gap-1.5 md:rounded-full md:border md:bg-card md:px-3 md:py-2 md:shadow-lg">
              <Button
                variant="ghost"
                size="sm"
                className={editAction}
                onClick={() => linkToItemsMutation.mutate()}
                disabled={featureSettingsLoading || !manualMatchingEnabled || linkToItemsMutation.isPending}
                title={manualMatchingEnabled ? "Link manuals to matching items" : "Manual matching is disabled in Settings"}
                aria-label="Link manuals to items"
                data-testid="button-link-to-items"
              >
                {linkToItemsMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="h-4 w-4" />
                )}
                <span>Link<span className="hidden md:inline"> to Items</span></span>
              </Button>
              {selectedManualIds.size > 0 && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(editAction, "text-destructive hover:text-destructive")}
                    onClick={() => {
                      if (window.confirm('Delete ' + selectedManualIds.size + ' selected manual(s) from the library and all linked items?')) {
                        bulkDeleteMutation.mutate(Array.from(selectedManualIds));
                      }
                    }}
                    disabled={bulkDeleteMutation.isPending}
                    aria-label={`Delete (${selectedManualIds.size})`}
                    data-testid="button-bulk-delete"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Trash2 className="h-4 w-4" />
                      <span className="tabular-nums md:hidden">{selectedManualIds.size}</span>
                    </span>
                    <span>Delete<span className="hidden md:inline"> ({selectedManualIds.size})</span></span>
                  </Button>
                  <Button
                    size="sm"
                    className={editAction}
                    onClick={handleAiMatch}
                    disabled={featureSettingsLoading || !aiManualMatchingEnabled || aiMatchMutation.isPending}
                    title={aiManualMatchingEnabled ? "Match selected manuals with AI" : "AI manual matching is disabled in Settings"}
                    data-testid="button-ai-match"
                  >
                    {aiMatchMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Matching...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        <span className="md:hidden">AI Match</span>
                        <span className="hidden md:inline">{aiManualMatchingEnabled ? `AI Match (${selectedManualIds.size})` : "AI matching disabled"}</span>
                      </>
                    )}
                  </Button>
                </>
              )}
            </div>
          )}
          <button
            className={cn(
              "fixed bottom-[calc(1.5rem+var(--shell-bottom-inset))] right-6 z-[9999] h-14 w-14 rounded-full shadow-lg flex items-center justify-center transition-transform active:scale-90",
              isEditMode
                ? "md:bg-green-600 md:text-white md:hover:bg-green-700 max-md:static max-md:h-11 max-md:w-auto max-md:flex-1 max-md:flex-col max-md:gap-0.5 max-md:text-xs max-md:font-semibold max-md:text-primary max-md:shadow-none"
                : "bg-primary text-primary-foreground hover:bg-primary/90"
            )}
            aria-label={isEditMode ? "Done" : "Edit manuals"}
            onClick={() => isEditMode ? exitEditMode() : setIsEditMode(true)}
            data-floating-action=""
            data-testid="button-toggle-edit-mode"
          >
            {isEditMode ? <><Check className="size-4 md:size-5" /><span className="md:hidden">Done</span></> : <EditIcon />}
          </button>
        </div>,
        document.body
      )}

      {canChangeCategory && (
        <ManualRestoreDialog
          open={restoreOpen}
          onOpenChange={setRestoreOpen}
          onAddAsNew={(files) => bulkUploadMutation.mutate(files)}
        />
      )}
    </div>
  );
}

interface ManualRowProps {
  manual: Manual;
  isEditMode: boolean;
  selected: boolean;
  onToggleSelected: () => void;
  editing: boolean;
  editingName: string;
  setEditingName: (name: string) => void;
  editInputRef: RefObject<HTMLInputElement | null>;
  onStartEditing: () => void;
  onSubmitRename: () => void;
  onCancelEditing: () => void;
  renamePending: boolean;
  aiMatched: boolean;
  sizeLabel: string;
  canChangeCategory: boolean;
  onChangeCategory: (category: ManualCategory) => void;
  onDelete: () => void;
  deletePending: boolean;
  onNotMoved: () => void;
}

/**
 * One manual as a compact list row (D-51): a plain 16px icon, the full name (wraps, never cut short), one meta line,
 * and one small icon button at the end. Tapping the name opens the PDF; a manual whose file has not been moved over
 * yet says so and does not link anywhere.
 */
function ManualRow({
  manual, isEditMode, selected, onToggleSelected, editing, editingName, setEditingName, editInputRef, onStartEditing,
  onSubmitRename, onCancelEditing, renamePending, aiMatched, sizeLabel, canChangeCategory, onChangeCategory, onDelete,
  deletePending, onNotMoved,
}: ManualRowProps) {
  const missing = manual.fileStatus === "missing";
  const isLink = manual.fileStatus === "link" || /^https?:\/\//i.test(manual.fileUrl);
  const href = missing ? undefined : projectsUrl(manual.fileUrl);
  const category = categoryOf(manual);
  const nameClass = "block break-words text-[15px] font-medium leading-5 text-ink [overflow-wrap:anywhere]";

  const name = editing ? (
    <div className="flex items-center gap-2">
      <Input
        ref={editInputRef}
        value={editingName}
        onChange={(e) => setEditingName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onSubmitRename();
          if (e.key === "Escape") onCancelEditing();
        }}
        className="h-8 text-sm"
        data-testid={`input-rename-manual-${manual.id}`}
      />
      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-ok" aria-label="Save manual name" onClick={onSubmitRename} disabled={renamePending} data-testid={`button-confirm-rename-${manual.id}`}>
        {renamePending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
      </Button>
      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Cancel rename" onClick={onCancelEditing} data-testid={`button-cancel-rename-${manual.id}`}>
        <X className="h-4 w-4" />
      </Button>
    </div>
  ) : isEditMode ? (
    <button type="button" data-tap="inline" className={cn(nameClass, "text-left hover:text-brand")} onClick={onStartEditing} title="Tap to rename" data-testid={`text-manual-name-${manual.id}`}>
      {manual.name}
    </button>
  ) : missing ? (
    <button type="button" data-tap="inline" className={cn(nameClass, "text-left")} onClick={onNotMoved} aria-disabled="true" data-testid={`text-manual-name-${manual.id}`}>
      {manual.name}
    </button>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" data-tap="inline" className={cn(nameClass, "hover:text-brand")} data-testid={`text-manual-name-${manual.id}`}>
      {manual.name}
    </a>
  );

  return (
    <li className="flex min-h-11 items-start gap-3 px-4 py-2.5" data-testid={`card-manual-${manual.id}`} data-category={category} data-file-status={manual.fileStatus ?? "stored"}>
      {isEditMode && (
        <Checkbox className="mt-0.5" checked={selected} onCheckedChange={onToggleSelected} aria-label={`Select ${manual.name}`} data-testid={`checkbox-manual-${manual.id}`} />
      )}
      {isLink ? (
        <ExternalLink aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-muted" />
      ) : (
        <FileText aria-hidden className={cn("mt-0.5 size-4 shrink-0", missing ? "text-ink-muted/60" : "text-ink-muted")} />
      )}
      <div className="min-w-0 flex-1">
        {name}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-[18px] text-ink-muted">
          {isLink ? <span>Link</span> : <span>{sizeLabel}</span>}
          {manual.createdAt && (
            <>
              <span aria-hidden>·</span>
              <span>{new Date(manual.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
            </>
          )}
          {aiMatched && (
            <>
              <span aria-hidden>·</span>
              <span className="text-ok">AI matched</span>
            </>
          )}
        </div>
        {missing && (
          <p className="mt-0.5 text-[13px] leading-[18px] text-warn" data-testid={`text-manual-not-moved-${manual.id}`}>File not moved yet</p>
        )}
      </div>
      {isEditMode ? (
        <IconButton
          icon={Trash2}
          tone="danger"
          aria-label={`Delete ${manual.name}`}
          onClick={onDelete}
          disabled={deletePending}
          className="-my-1 -mr-2"
          testId={`button-delete-manual-${manual.id}`}
        />
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton icon={MoreHorizontal} aria-label={`More for ${manual.name}`} className="-my-1 -mr-2" testId={`button-manual-menu-${manual.id}`} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {missing ? (
              <DropdownMenuItem disabled data-testid={`button-view-manual-${manual.id}`}>
                <FileText /> File not moved yet
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem asChild data-testid={`button-view-manual-${manual.id}`}>
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {isLink ? <ExternalLink /> : <FileText />} Open manual
                </a>
              </DropdownMenuItem>
            )}
            {canChangeCategory ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Category</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={category} onValueChange={(value) => isManualCategory(value) && value !== category && onChangeCategory(value)}>
                  {MANUAL_CATEGORIES.map((c) => (
                    <DropdownMenuRadioItem key={c} value={c} data-testid={`menu-manual-category-${c}`}>
                      {MANUAL_CATEGORY_LABELS[c]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            ) : (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{MANUAL_CATEGORY_LABELS[category]}</DropdownMenuLabel>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
