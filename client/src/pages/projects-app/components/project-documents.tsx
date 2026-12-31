import { LayoutRow } from '@/components/ui/layout-stack';
import { useIsPhone } from "@/components/ds/use-phone";
import { Input } from '@/components/ui/input';
import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertCircle, Download, Eye, File, FileImage, FileSpreadsheet, FileText, Loader2, Pencil, Trash2, Upload } from "lucide-react";
import type { ProjectDocument } from "@shared/schema/projects";
import type { AuthState } from "@/lib/types";
import { queryClient as osClient } from "@/lib/queryClient";
import { CategoryPicker, crewCategories, destination, filingIssue, pendingFile, PendingDocument, type PendingFile, type UploadCategory } from "./document-upload";
import { DocumentRename } from "./document-rename";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, projectsFetch } from "@/pages/projects-app/lib/queryClient";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { ProjectPdfPreview } from "./project-pdf-preview";

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_EXTENSIONS = /\.(pdf|doc|docx|xls|xlsx|csv|ppt|pptx|png|jpe?g|webp|txt|rtf)$/i;

function formatSize(bytes: number | null) {
  if (!bytes) return "Size unavailable";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileIcon(mimeType: string) {
  if (mimeType.includes("pdf") || mimeType.includes("word") || mimeType.includes("text")) return FileText;
  if (mimeType.includes("sheet") || mimeType.includes("excel") || mimeType.includes("csv")) return FileSpreadsheet;
  if (mimeType.startsWith("image/")) return FileImage;
  return File;
}

function fileTypeLabel(mimeType: string, fileName: string) {
  const extension = fileName.split(".").pop()?.toLowerCase();
  if (mimeType.includes("pdf") || extension === "pdf") return "PDF";
  if (mimeType.includes("word") || extension === "doc" || extension === "docx") return "Word";
  if (mimeType.includes("sheet") || mimeType.includes("excel") || extension === "xls" || extension === "xlsx") return "Excel";
  if (mimeType.includes("presentation") || mimeType.includes("powerpoint") || extension === "ppt" || extension === "pptx") return "PowerPoint";
  if (mimeType.includes("csv") || extension === "csv") return "CSV";
  if (mimeType.startsWith("image/")) return "Image";
  if (mimeType.includes("text") || extension === "txt" || extension === "rtf") return "Text";
  return "File";
}

export function ProjectDocuments({ projectId, open, onClose }: { projectId: string; open: boolean; onClose: () => void }) {
  const phone = useIsPhone();
  // Phone rows have captions. Only desktop controls are icon-only squares.
  const action = phone ? { surface: "caption" as const } : { variant: "ghost" as const, size: "lg" as const, iconOnly: "always" as const };
  const { user } = useAuth();
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading, isError: featureSettingsError } = useFeatureSettings();
  const inputRef = useRef<HTMLInputElement>(null);
  const { data: auth } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, osClient);
  const access = auth?.user?.access;
  const choices: UploadCategory[] = [...crewCategories];
  if (auth?.user?.kind !== "device" && auth?.user?.isAdmin && access?.purchasing && access.purchasing !== "none") choices.push("Vendor Quote");
  if (auth?.user?.kind !== "device" && access?.rackbuilder && access.rackbuilder !== "none") choices.push("Rack Design");
  const [category, setCategory] = useState<UploadCategory>("Other");
  const [selectedFiles, setSelectedFiles] = useState<PendingFile[]>([]);
  const [renameTarget, setRenameTarget] = useState<ProjectDocument | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [preview, setPreview] = useState<ProjectDocument | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectDocument | null>(null);
  const projectDocumentsEnabled = Boolean(features?.project_documents);
  const canManage = ["admin", "manager"].includes(String(user?.role ?? "").toLowerCase())
    && !featureSettingsLoading
    && !featureSettingsError
    && projectDocumentsEnabled;

  const { data: allDocuments = [], isLoading, isError, refetch } = useQuery<ProjectDocument[]>({
    queryKey: ["/api/projects", projectId, "documents"],
    enabled: Boolean(projectId),
  });

  const documents = useMemo(() => allDocuments.filter(doc => crewCategories.some(category => category === doc.category)), [allDocuments]);

  function refreshDocuments() {
    void queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "documents"] });
    void osClient.invalidateQueries({ queryKey: ["/api/projects/file-library"] });
  }

  const uploadMutation = useMutation({
    mutationFn: async (files: PendingFile[]) => {
      if (!projectDocumentsEnabled) throw new Error("Project documents are disabled in Settings.");
      const failed: PendingFile[] = [];
      const destinations = new Set<string>();
      for (const [index, row] of files.entries()) {
        const { file, category, displayName } = row;
        setUploadProgress({ current: index + 1, total: files.length, fileName: displayName });
        try {
          if (file.size > MAX_FILE_SIZE) throw new Error("Choose a file smaller than 50 MB.");
          if (!ALLOWED_EXTENSIONS.test(file.name)) throw new Error("This file type is unsupported.");
          const issue = filingIssue(row, choices);
          if (issue) throw new Error(issue);
          const form = new FormData();
          form.append("file", file);
          form.append("category", category);
          form.append("displayName", displayName.trim());
          const response = await projectsFetch(`/api/projects/${projectId}/documents`, {
            method: "POST",
            body: form,
            credentials: "include",
          });
          if (!response.ok) {
            const contentType = response.headers.get("content-type") || "";
            let message = "";
            if (contentType.includes("application/json")) {
              const body = await response.json().catch(() => null) as { message?: string; error?: string } | null;
              message = body?.message || body?.error || "";
            } else {
              message = await response.text();
            }
            throw new Error(message || `Upload failed (${response.status})`);
          }
          // A named signed proposal may be reclassified by the server even under Other.
          const saved = await response.json().catch(() => null);
          destinations.add(saved?.category === "Proposal" ? "Proposals" : destination[category]);
        } catch (error) {
          failed.push({ ...row, error: error instanceof Error ? error.message : "Upload failed" });
        }
      }
      return { uploaded: files.length - failed.length, failed, destinations };
    },
    onSuccess: ({ uploaded, failed, destinations }) => {
      refreshDocuments();
      if (destinations.has("Proposals")) {
        void queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId], exact: true });
      }
      setSelectedFiles(failed);
      setUploadProgress(null);
      if (!failed.length) setCategory("Other");
      if (uploaded) toast({
        title: `${uploaded} file${uploaded === 1 ? "" : "s"} uploaded`,
        description: `Saved in ${[...destinations].join(", ")}.`,
      });
    },
    onError: () => {
      setUploadProgress(null);
      toast({ title: "Upload failed", description: "The selected files could not be uploaded. Try again.", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (documentId: string) => {
      if (!projectDocumentsEnabled) throw new Error("Project document management is disabled in Settings.");
      return apiRequest("DELETE", `/api/project-documents/${documentId}`);
    },
    onSuccess: () => {
      refreshDocuments();
      setDeleteTarget(null);
      toast({ title: "Document deleted" });
    },
    onError: () => toast({ title: "Could not delete document", description: "Try again in a moment.", variant: "destructive" }),
  });

  const grouped = useMemo(() => crewCategories.map((name) => ({
    name,
    documents: documents.filter((document) => document.category === name),
  })), [documents]);

  const chooseFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [], file => pendingFile(file, category, choices));
    setSelectedFiles(current => [...current, ...files]);
    event.target.value = "";
  };

  return (
    <>
      <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
        <DialogContent viewport="dynamic" inset="none" className="w-[calc(100%-1.5rem)] max-w-4xl overflow-y-auto">
          <DialogHeader className="sr-only">
            <DialogTitle>Project documents</DialogTitle>
            <DialogDescription>View and manage files attached to this project.</DialogDescription>
          </DialogHeader>
          <Card variant="quiet" className="overflow-hidden" data-testid="section-project-documents">
      <CardHeader className="border-b bg-muted/20 px-4 py-4 pr-12 max-sm:pr-4 md:pl-5 md:pr-14">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base max-sm:pr-8">
              <FileText className="h-4 w-4 text-primary" /> Documents
              <Badge variant="secondary">{documents.length}</Badge>
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">Plans and files for the crew</p>
            {!featureSettingsLoading && !featureSettingsError && !projectDocumentsEnabled && (
              <p className="mt-1 text-xs text-muted-foreground">
                Document management is disabled. Existing files remain available to view and download.
              </p>
            )}
          </div>
          {canManage && (
            <LayoutRow>
              {!selectedFiles.length && <CategoryPicker choices={choices} value={category} onChange={setCategory} disabled={uploadMutation.isPending} />}
              <Input ref={inputRef} type="file" multiple hidden accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt,.rtf" onChange={chooseFiles} />
              <Button variant={selectedFiles.length ? "outline" : "default"} size="sm" onClick={() => inputRef.current?.click()} disabled={uploadMutation.isPending}>
                <Upload /> Add files
              </Button>
            </LayoutRow>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-4 md:p-5">
        {canManage && selectedFiles.length > 0 && (
          <div className="mb-4 space-y-2 border-b border-line pb-3">
            {selectedFiles.length > 1 && <div className="flex items-center justify-between gap-2">
              <span className="text-control font-semibold">Review file names</span>
              <Button variant="ghost" size="sm" onClick={() => setSelectedFiles([])} disabled={uploadMutation.isPending}>Clear</Button>
            </div>}
            {selectedFiles.map((row, index) => (
              <PendingDocument row={row} key={`${row.file.name}-${index}`} choices={choices} disabled={uploadMutation.isPending}
                update={next => setSelectedFiles(current => current.map((item, i) => i === index ? next : item))}
                remove={() => setSelectedFiles(current => current.filter((_, i) => i !== index))} />
            ))}
            {uploadProgress && (
              <div className="mt-3 space-y-1.5" aria-live="polite">
                <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                  <span className="truncate">Uploading {uploadProgress.fileName}</span>
                  <span className="shrink-0 tabular-nums">{uploadProgress.current} of {uploadProgress.total}</span>
                </div>
                <Progress value={(uploadProgress.current / uploadProgress.total) * 100} className="h-1.5" aria-label={`Uploading file ${uploadProgress.current} of ${uploadProgress.total}`} />
              </div>
            )}
            <Button size="sm" onClick={() => uploadMutation.mutate(selectedFiles)}
              disabled={uploadMutation.isPending || selectedFiles.some(row => !!filingIssue(row, choices))}>
              {uploadMutation.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Uploading…</> : <><Upload className="mr-2 h-4 w-4" /> Upload {selectedFiles.length} file{selectedFiles.length === 1 ? "" : "s"}</>}
            </Button>
          </div>
        )}
        {isLoading ? <div className="space-y-2">{[1, 2, 3].map((item) => <Skeleton key={item} className="h-14 w-full" />)}</div> :
          isError ? <div className="flex flex-col items-center gap-2 py-8 text-center"><AlertCircle className="h-8 w-8 text-destructive" /><p className="text-sm font-medium">Documents could not be loaded</p><Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button></div> :
          documents.length === 0 ? <div className="rounded-md border border-dashed py-10 text-center"><FileText className="mx-auto mb-3 h-8 w-8 text-muted-foreground/50" /><p className="text-sm font-medium">No project documents yet</p><p className="mt-1 text-xs text-muted-foreground">{canManage ? "Add floor plans and other files for the install team." : "Documents added for this project will appear here."}</p></div> :
          <div className="space-y-5">{grouped.filter((group) => group.documents.length > 0).map((group) => <section key={group.name} aria-labelledby={`documents-${group.name}`}>
            <div className="mb-2 flex items-center gap-2"><h3 id={`documents-${group.name}`} className="text-xs font-semibold text-muted-foreground">{group.name}</h3><div className="h-px flex-1 bg-border" /></div>
            <div className="divide-y rounded-md border">{group.documents.map((document) => {
              const Icon = fileIcon(document.mimeType);
              const fileUrl = `/api/projects/project-documents/${document.id}/file`;
              return <div key={document.id} className="group flex flex-wrap items-center gap-3 px-2 py-3 md:px-3 transition-colors hover:bg-muted/30" data-testid={`document-row-${document.id}`}>
                <div className="mt-0.5 flex shrink-0 self-start text-primary"><Icon className="h-4 w-4" /></div>
                <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium [overflow-wrap:anywhere]">{document.fileName}</p><p className="truncate text-xs text-muted-foreground"><span className="font-medium text-foreground/70">{fileTypeLabel(document.mimeType, document.fileName)}</span> · {formatSize(document.fileSize)} · {document.uploadedByName || "Team"} · {document.createdAt ? new Date(document.createdAt).toLocaleDateString() : "Recently"}</p></div>
                <div className="flex shrink-0 items-center gap-1 max-md:w-full max-md:gap-0 max-md:[&>*]:flex-1">
                  {document.mimeType === "application/pdf" && <Button {...action} aria-label={`Preview ${document.fileName}`} onClick={() => setPreview(document)}><Eye className="h-4 w-4" /><span className="md:hidden">Preview</span></Button>}
                  <Button {...action} asChild aria-label={`Download ${document.fileName}`}><a href={`${fileUrl}?download=1`}><Download className="h-4 w-4" /><span className="md:hidden">Download</span></a></Button>
                  {canManage && <Button {...action} aria-label={`Rename ${document.fileName}`} title="Rename" onClick={() => setRenameTarget(document)}><Pencil /><span className="md:hidden">Rename</span></Button>}
                  {canManage && <Button {...action} tone="destructive" aria-label={`Delete ${document.fileName}`} onClick={() => setDeleteTarget(document)}><Trash2 className="size-icon text-danger" /><span className="md:hidden text-danger">Delete</span></Button>}
                </div>
              </div>;
            })}</div>
          </section>)}</div>}
      </CardContent>
      {canManage && renameTarget && <DocumentRename document={renameTarget}
        close={() => setRenameTarget(null)} saved={() => { refreshDocuments(); setRenameTarget(null); toast({ title: "Document renamed" }); }} />}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete this document?</AlertDialogTitle><AlertDialogDescription>{deleteTarget?.fileName} will be permanently removed from this project.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)} disabled={deleteMutation.isPending}>{deleteMutation.isPending ? "Deleting…" : "Delete document"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
      <ProjectPdfPreview document={preview} onClose={() => setPreview(null)} />
          </Card>
        </DialogContent>
      </Dialog>
    </>
  );
}