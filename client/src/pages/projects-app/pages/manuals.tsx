import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/projects-app/components/ui/card";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import { Progress } from "@/pages/projects-app/components/ui/progress";
import { Checkbox } from "@/pages/projects-app/components/ui/checkbox";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { apiRequest, queryClient, projectsFetch, projectsUrl } from "@/pages/projects-app/lib/queryClient";
import { Upload, Trash2, FileText, Search, BookOpen, X, Loader2, Sparkles, CheckCircle2, XCircle, Pencil, Check, Link2, Download } from "lucide-react";
import type { ProductManual } from "@shared/schema/projects";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { FeatureUnavailable } from "@/pages/projects-app/components/feature-gate";

export default function Manuals() {
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const manualUploadsEnabled = Boolean(features?.manual_uploads);
  const manualMatchingEnabled = Boolean(features?.manual_matching);
  const aiManualMatchingEnabled = Boolean(features?.ai_manual_matching);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [selectedManualIds, setSelectedManualIds] = useState<Set<string>>(new Set());
  const [aiMatchResults, setAiMatchResults] = useState<Array<{ manualId: string; oldName: string; newName: string; matched: boolean }> | null>(null);
  const [editingManualId, setEditingManualId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [isEditMode, setIsEditMode] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: manuals = [], isLoading } = useQuery<ProductManual[]>({
    queryKey: ["/api/manuals"],
  });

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
      const results: { success: number; failed: number; errors: string[]; uploadedIds: string[] } = { success: 0, failed: 0, errors: [], uploadedIds: [] };

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const name = file.name.replace(/\.pdf$/i, "");
        setUploadProgress({ current: i + 1, total: files.length, fileName: file.name });

        try {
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
          const uploaded = await res.json();
          results.uploadedIds.push(uploaded.id);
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

      if (results.failed === 0) {
        toast({ title: `${results.success} manual${results.success !== 1 ? "s" : ""} uploaded successfully` });
      } else {
        toast({
          title: `${results.success} uploaded, ${results.failed} failed`,
          description: results.errors.join("; "),
          variant: "destructive",
        });
      }

      if (results.uploadedIds.length > 0 && aiManualMatchingEnabled) {
        setAutoMatchStatus("Matching manuals to D-Tools products...");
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
                description: "Manuals were renamed to match D-Tools products",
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
          throw new Error("Request timed out. The D-Tools product library may be too large or unavailable.");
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
        description: `${data.matched} of ${data.total} manuals matched to D-Tools products`,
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

  const filteredManuals = manuals
    .filter((m) =>
      m.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      m.fileName.toLowerCase().includes(searchTerm.toLowerCase())
    )
    .sort((a, b) => a.name.localeCompare(b.name));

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

  const showFloatingBar = isEditMode;
  const [isBarActive, setIsBarActive] = useState(false);
  useEffect(() => {
    if (showFloatingBar) {
      requestAnimationFrame(() => setIsBarActive(true));
    } else {
      setIsBarActive(false);
    }
  }, [showFloatingBar]);

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-page-title">Product Manuals</h1>
        <p className="text-muted-foreground mt-1">
          Upload product manuals and PDFs. They will be automatically matched to items when projects are created or imported.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Upload className="h-4 w-4" />
            Upload Manuals
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!featureSettingsLoading && !manualUploadsEnabled && (
            <FeatureUnavailable
              featureLabel="Manual uploads"
              description="Manual uploads are disabled. Existing manuals remain available to view and edit."
            />
          )}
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

          {selectedFiles.length > 0 && !bulkUploadMutation.isPending && (
            <div className="space-y-1.5">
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

          {autoMatchStatus && (
            <div className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{autoMatchStatus}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search manuals..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-9"
            data-testid="input-search-manuals"
          />
        </div>
        <Badge variant="secondary" data-testid="text-manual-count">
          {manuals.length} manual{manuals.length !== 1 ? "s" : ""}
        </Badge>
        {manuals.length > 0 && (
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 shrink-0"
            asChild
            data-testid="button-download-zip"
          >
            <a href="/api/projects/manuals/download-zip" download>
              <Download className="h-4 w-4" />
            </a>
          </Button>
        )}
      </div>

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

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : filteredManuals.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <BookOpen className="h-12 w-12 text-muted-foreground/50 mb-4" />
            <h3 className="text-lg font-medium">
              {searchTerm ? "No manuals found" : "No manuals uploaded yet"}
            </h3>
            <p className="text-sm text-muted-foreground mt-1">
              {searchTerm
                ? "Try a different search term"
                : "Upload product manuals above. They'll be automatically matched to items in your projects."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {filteredManuals.map((manual) => {
            const aiResult = getAiResult(manual.id);
            return (
              <Card key={manual.id} className="group" data-testid={`card-manual-${manual.id}`}>
                <CardContent className="flex items-center gap-4 py-3 px-4">
                  {isEditMode && (
                    <Checkbox
                      checked={selectedManualIds.has(manual.id)}
                      onCheckedChange={() => toggleManualSelection(manual.id)}
                      data-testid={`checkbox-manual-${manual.id}`}
                    />
                  )}
                  <div className="bg-red-100 dark:bg-red-900/30 rounded-lg p-2 shrink-0">
                    <FileText className="h-5 w-5 text-red-600 dark:text-red-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    {isEditMode && editingManualId === manual.id ? (
                      <div className="flex items-center gap-2">
                        <Input
                          ref={editInputRef}
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") submitRename();
                            if (e.key === "Escape") cancelEditing();
                          }}
                          className="h-7 text-sm"
                          data-testid={`input-rename-manual-${manual.id}`}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0 text-green-600"
                          onClick={submitRename}
                          disabled={renameMutation.isPending}
                          data-testid={`button-confirm-rename-${manual.id}`}
                        >
                          {renameMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0"
                          onClick={cancelEditing}
                          data-testid={`button-cancel-rename-${manual.id}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <p
                          className={`font-medium truncate ${isEditMode ? "cursor-pointer hover:text-primary" : ""}`}
                          onClick={() => isEditMode && startEditing(manual)}
                          title={isEditMode ? "Click to rename" : undefined}
                          data-testid={`text-manual-name-${manual.id}`}
                        >
                          {manual.name}
                        </p>
                        {isEditMode && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity"
                            onClick={() => startEditing(manual)}
                            data-testid={`button-edit-manual-${manual.id}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                        )}
                        {aiResult?.matched && (
                          <Badge variant="outline" className="text-green-600 border-green-300 shrink-0 text-[10px] px-1.5 py-0">
                            AI matched
                          </Badge>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{formatFileSize(manual.fileSize)}</span>
                      {manual.createdAt && (
                        <>
                          <span>·</span>
                          <span>{new Date(manual.createdAt).toLocaleDateString()}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      asChild
                      data-testid={`button-view-manual-${manual.id}`}
                    >
                      <a href={projectsUrl(manual.fileUrl)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
                        <FileText className="h-4 w-4" />
                      </a>
                    </Button>
                    {isEditMode && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive"
                        onClick={() => deleteMutation.mutate(manual.id)}
                        disabled={deleteMutation.isPending}
                        data-testid={`button-delete-manual-${manual.id}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {isEditMode && createPortal(
        <div className={`fixed left-1/2 -translate-x-1/2 z-[9999] flex items-center gap-2 transition-all duration-300 ease-out ${isBarActive ? "bottom-10 opacity-100" : "-bottom-20 opacity-0"}`}>
          <div className="flex items-center gap-1.5 bg-card border shadow-lg rounded-full px-3 py-2">
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full gap-1"
              onClick={() => linkToItemsMutation.mutate()}
              disabled={featureSettingsLoading || !manualMatchingEnabled || linkToItemsMutation.isPending}
              title={manualMatchingEnabled ? "Link selected manuals to matching items" : "Manual matching is disabled in Settings"}
              data-testid="button-link-to-items"
            >
              {linkToItemsMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Link2 className="h-4 w-4" />
              )}
              Link to Items
            </Button>
            {selectedManualIds.size > 0 && (
              <>
              <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-full text-destructive hover:text-destructive gap-1"
                  onClick={() => bulkDeleteMutation.mutate(Array.from(selectedManualIds))}
                  disabled={bulkDeleteMutation.isPending}
                  data-testid="button-bulk-delete"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete ({selectedManualIds.size})
                </Button>
                <Button
                  size="sm"
                  className="rounded-full gap-1"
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
                      {aiManualMatchingEnabled ? `AI Match (${selectedManualIds.size})` : "AI matching disabled"}
                    </>
                  )}
                </Button>
              </>
            )}
          </div>
        </div>,
        document.body
      )}

      {createPortal(
        <button
          className={`fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-6 z-[9999] h-14 w-14 rounded-full shadow-lg flex items-center justify-center transition-all animate-in fade-in zoom-in-75 duration-200 active:scale-90 ${
            isEditMode
              ? "bg-green-600 text-white hover:bg-green-700"
              : "bg-primary text-primary-foreground hover:bg-primary/90"
          }`}
          onClick={() => isEditMode ? exitEditMode() : setIsEditMode(true)}
          data-testid="button-toggle-edit-mode"
        >
          {isEditMode ? <Check className="h-5 w-5" /> : <Pencil className="h-5 w-5" />}
        </button>,
        document.body
      )}
    </div>
  );
}
