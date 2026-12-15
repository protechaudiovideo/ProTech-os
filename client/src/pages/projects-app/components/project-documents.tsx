import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertCircle, Download, Eye, File, FileImage, FileSpreadsheet, FileText, ChevronRight, Loader2, Trash2, Upload, X } from "lucide-react";
import type { ProjectDocument, ProjectDocumentCategory } from "@shared/schema/projects";
import { PROJECT_DOCUMENT_CATEGORIES } from "@shared/schema/projects";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, projectsFetch } from "@/pages/projects-app/lib/queryClient";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";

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

export function ProjectDocuments({ projectId }: { projectId: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading, isError: featureSettingsError } = useFeatureSettings();
  const inputRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<ProjectDocumentCategory>("Other");
  const [documentsOpen, setDocumentsOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [preview, setPreview] = useState<ProjectDocument | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectDocument | null>(null);
  const projectDocumentsEnabled = Boolean(features?.project_documents);
  const canManage = ["admin", "manager"].includes(String(user?.role ?? "").toLowerCase())
    && !featureSettingsLoading
    && !featureSettingsError
    && projectDocumentsEnabled;

  const { data: documents = [], isLoading, isError, refetch } = useQuery<ProjectDocument[]>({
    queryKey: ["/api/projects", projectId, "documents"],
    enabled: Boolean(projectId),
  });

  const uploadMutation = useMutation({
    mutationFn: async (files: File[]) => {
      if (!projectDocumentsEnabled) throw new Error("Project documents are disabled in Settings.");
      const errors: string[] = [];
      let uploaded = 0;
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setUploadProgress({ current: index + 1, total: files.length, fileName: file.name });
        if (file.size > MAX_FILE_SIZE) {
          errors.push(`${file.name} is larger than 50 MB`);
          continue;
        }
        if (!ALLOWED_EXTENSIONS.test(file.name)) {
          errors.push(`${file.name} is not a supported file type`);
          continue;
        }
        try {
          const form = new FormData();
          form.append("file", file);
          form.append("category", category);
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
          uploaded += 1;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Upload failed";
          errors.push(`${file.name}: ${message}`);
        }
      }
      return { uploaded, errors };
    },
    onSuccess: ({ uploaded, errors }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "documents"] });
      setSelectedFiles([]);
      setUploadProgress(null);
      if (inputRef.current) inputRef.current.value = "";
      if (errors.length) {
        toast({ title: uploaded ? `${uploaded} file${uploaded === 1 ? "" : "s"} uploaded` : "Upload failed", description: errors.join("; "), variant: "destructive" });
      } else {
        toast({ title: `${uploaded} document${uploaded === 1 ? "" : "s"} uploaded` });
      }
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
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "documents"] });
      setDeleteTarget(null);
      toast({ title: "Document deleted" });
    },
    onError: () => toast({ title: "Could not delete document", description: "Try again in a moment.", variant: "destructive" }),
  });

  const grouped = useMemo(() => PROJECT_DOCUMENT_CATEGORIES.map((name) => ({
    name,
    documents: documents.filter((document) => document.category === name),
  })), [documents]);

  const chooseFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSelectedFiles((current) => [...current, ...Array.from(event.target.files ?? [])]);
    event.target.value = "";
  };

  return (
    <>
      {/* D-51: a row in the job's grouped summary; the documents open in their dialog as before. */}
      <button
        type="button"
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left md:min-h-11 md:gap-3 md:px-4 hover:bg-muted/40 active:bg-muted/60"
        onClick={() => setDocumentsOpen(true)}
        data-testid="button-project-documents"
      >
        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[13px] font-medium md:text-[15px] md:leading-[22px]">Documents</span>
        <span className="text-[13px] md:text-[15px] tabular-nums text-muted-foreground">{documents.length}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      <Dialog open={documentsOpen} onOpenChange={setDocumentsOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-4xl overflow-y-auto p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>Project documents</DialogTitle>
            <DialogDescription>View and manage files attached to this project.</DialogDescription>
          </DialogHeader>
          <Card className="overflow-hidden border-0 shadow-none" data-testid="section-project-documents">
      <CardHeader className="border-b bg-muted/20 px-4 py-4 md:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-primary" /> Documents
              <Badge variant="secondary" className="font-normal">{documents.length}</Badge>
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">Project files available to the crew on site</p>
            {!featureSettingsLoading && !featureSettingsError && !projectDocumentsEnabled && (
              <p className="mt-1 text-xs text-muted-foreground">
                Document management is disabled. Existing files remain available to view and download.
              </p>
            )}
          </div>
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={category} onValueChange={(value) => setCategory(value as ProjectDocumentCategory)}>
                <SelectTrigger className="h-9 w-[132px]" aria-label="Document category"><SelectValue /></SelectTrigger>
                <SelectContent>{PROJECT_DOCUMENT_CATEGORIES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
              </Select>
              <input ref={inputRef} type="file" multiple className="hidden" accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt,.rtf" onChange={chooseFiles} />
              <Button size="sm" onClick={() => inputRef.current?.click()} disabled={uploadMutation.isPending}>
                <Upload className="mr-2 h-4 w-4" /> Add files
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-4 md:p-5">
        {canManage && selectedFiles.length > 0 && (
          <div className="mb-4 rounded-md border border-primary/20 bg-primary/[.035] p-3">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{selectedFiles.length} file{selectedFiles.length === 1 ? "" : "s"} ready for {category}</span>
              <Button variant="ghost" size="sm" className="h-7" onClick={() => setSelectedFiles([])} disabled={uploadMutation.isPending}>Clear</Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selectedFiles.map((file, index) => (
                <Badge key={`${file.name}-${index}`} variant="outline" className="max-w-full gap-1 pr-1 font-normal">
                  <span className="max-w-[190px] truncate">{file.name}</span>
                  <button type="button" className="rounded-sm p-0.5 hover:bg-muted" aria-label={`Remove ${file.name}`} onClick={() => setSelectedFiles((current) => current.filter((_, i) => i !== index))}><X className="h-3 w-3" /></button>
                </Badge>
              ))}
            </div>
            {uploadProgress && (
              <div className="mt-3 space-y-1.5" aria-live="polite">
                <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                  <span className="truncate">Uploading {uploadProgress.fileName}</span>
                  <span className="shrink-0 tabular-nums">{uploadProgress.current} of {uploadProgress.total}</span>
                </div>
                <Progress value={(uploadProgress.current / uploadProgress.total) * 100} className="h-1.5" aria-label={`Uploading file ${uploadProgress.current} of ${uploadProgress.total}`} />
              </div>
            )}
            <Button className="mt-3" size="sm" onClick={() => uploadMutation.mutate(selectedFiles)} disabled={uploadMutation.isPending}>
              {uploadMutation.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Uploading…</> : <><Upload className="mr-2 h-4 w-4" /> Upload {selectedFiles.length} file{selectedFiles.length === 1 ? "" : "s"}</>}
            </Button>
          </div>
        )}
        {isLoading ? <div className="space-y-2">{[1, 2, 3].map((item) => <Skeleton key={item} className="h-14 w-full" />)}</div> :
          isError ? <div className="flex flex-col items-center gap-2 py-8 text-center"><AlertCircle className="h-8 w-8 text-destructive" /><p className="text-sm font-medium">Documents could not be loaded</p><Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button></div> :
          documents.length === 0 ? <div className="rounded-md border border-dashed py-10 text-center"><FileText className="mx-auto mb-3 h-8 w-8 text-muted-foreground/50" /><p className="text-sm font-medium">No project documents yet</p><p className="mt-1 text-xs text-muted-foreground">{canManage ? "Add floor plans, proposals, and other files for the install team." : "Documents added for this project will appear here."}</p></div> :
          <div className="space-y-5">{grouped.filter((group) => group.documents.length > 0).map((group) => <section key={group.name} aria-labelledby={`documents-${group.name}`}>
            <div className="mb-2 flex items-center gap-2"><h3 id={`documents-${group.name}`} className="text-xs font-semibold text-muted-foreground">{group.name}</h3><div className="h-px flex-1 bg-border" /></div>
            <div className="divide-y rounded-md border">{group.documents.map((document) => {
              const Icon = fileIcon(document.mimeType);
              const fileUrl = `/api/projects/project-documents/${document.id}/file`;
              return <div key={document.id} className="group flex flex-wrap items-center gap-3 px-3 py-3 transition-colors hover:bg-muted/30" data-testid={`document-row-${document.id}`}>
                <div className="mt-0.5 flex shrink-0 self-start text-primary"><Icon className="h-4 w-4" /></div>
                <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium [overflow-wrap:anywhere]">{document.fileName}</p><p className="truncate text-xs text-muted-foreground"><span className="font-medium text-foreground/70">{fileTypeLabel(document.mimeType, document.fileName)}</span> · {formatSize(document.fileSize)} · {document.uploadedByName || "Team"} · {document.createdAt ? new Date(document.createdAt).toLocaleDateString() : "Recently"}</p></div>
                <div className="flex shrink-0 items-center gap-1 max-md:w-full max-md:flex-wrap max-md:[&>*]:h-11 max-md:[&>*]:w-auto max-md:[&>*]:px-2 md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:focus-within:opacity-100">
                  {document.mimeType === "application/pdf" && <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Preview ${document.fileName}`} onClick={() => setPreview(document)}><Eye className="h-4 w-4" /><span className="md:hidden text-xs">Preview</span></Button>}
                  <Button variant="ghost" size="icon" className="h-8 w-8" asChild aria-label={`Download ${document.fileName}`}><a href={`${fileUrl}?download=1`}><Download className="h-4 w-4" /><span className="md:hidden text-xs">Download</span></a></Button>
                  {canManage && <Button variant="ghost" size="icon" className="h-8 w-8 max-md:ml-auto text-destructive hover:text-destructive" aria-label={`Delete ${document.fileName}`} onClick={() => setDeleteTarget(document)}><Trash2 className="h-4 w-4" /><span className="md:hidden text-xs">Delete</span></Button>}
                </div>
              </div>;
            })}</div>
          </section>)}</div>}
      </CardContent>
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete this document?</AlertDialogTitle><AlertDialogDescription>{deleteTarget?.fileName} will be permanently removed from this project.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)} disabled={deleteMutation.isPending}>{deleteMutation.isPending ? "Deleting…" : "Delete document"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
      <Dialog open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="flex h-[92dvh] w-[calc(100%-1.5rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="flex shrink-0 flex-row items-center justify-between gap-3 border-b px-4 py-3 pr-12">
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm font-medium">{preview?.fileName}</DialogTitle>
              <DialogDescription className="sr-only">
                Preview this PDF document. Use the download button to save a copy.
              </DialogDescription>
            </div>
            {preview && <Button variant="ghost" size="icon" className="h-8 w-8" asChild aria-label="Download document"><a href={`/api/projects/project-documents/${preview.id}/file?download=1`}><Download className="h-4 w-4" /></a></Button>}
          </DialogHeader>
          {preview && <iframe title={`PDF preview of ${preview.fileName}`} src={`/api/projects/project-documents/${preview.id}/file`} className="min-h-0 flex-1 bg-muted/20" />}
        </DialogContent>
      </Dialog>
          </Card>
        </DialogContent>
      </Dialog>
    </>
  );
}