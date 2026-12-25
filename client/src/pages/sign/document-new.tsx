import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useCreateDocument, useRequestUploadUrl, getListDocumentsQueryKey, getGetDashboardQueryKey } from "@/pages/sign/lib/api";
import { FileUp, Loader2, X } from "lucide-react";
import { IconButton } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { FieldStack } from "@/components/ui/field-stack";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/pages/sign/components/states";
import { errorMessage } from "@/pages/sign/lib/helpers";
import { cn } from "@/lib/utils";

const MAX = 20 * 1024 * 1024;
const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export default function DocumentNew() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"idle" | "uploading" | "creating">("idle");
  const [drag, setDrag] = useState(false);
  const requestUrl = useRequestUploadUrl();
  const create = useCreateDocument();

  const pick = (f?: File | null) => {
    setError(null);
    if (!f) return;
    const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
    if (!TYPES[ext]) return setError("Only PDF and Word (.docx) files are accepted.");
    if (f.size > MAX) return setError("That file is larger than 20 MB.");
    setFile(f);
    if (!title) setTitle(f.name.replace(/\.(pdf|docx)$/i, "").slice(0, 200));
  };

  const clearFile = () => {
    setFile(null);
    // A second choice of the same file must still fire the native change event.
    if (inputRef.current) inputRef.current.value = "";
  };

  const submit = async () => {
    if (!file || !title.trim()) return;
    setError(null);
    try {
      setStage("uploading");
      const ext = file.name.split(".").pop()!.toLowerCase();
      const contentType = file.type || TYPES[ext];
      const up = await requestUrl.mutateAsync({ data: { name: file.name, size: file.size, contentType } });
      if (up.mode === "blob") {
        // Straight to private storage (files can be up to 20 MB; server requests stop near 4.5 MB).
        const { put } = await import("@vercel/blob/client");
        await put(up.pathname, file, { access: "private", token: up.clientToken, contentType });
      } else {
        const put = await fetch(up.url, { method: "PUT", body: file, credentials: "same-origin", headers: { "Content-Type": "application/octet-stream" } });
        if (!put.ok) throw new Error(`Upload failed (${put.status}). Please try again.`);
      }
      setStage("creating");
      const doc = await create.mutateAsync({ data: { title: title.trim(), uploadId: up.uploadId } });
      qc.invalidateQueries({ queryKey: getListDocumentsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
      setLocation(`/sign/documents/${doc.id}`);
    } catch (e) {
      setError(errorMessage(e, "Upload failed."));
      setStage("idle");
    }
  };

  const busy = stage !== "idle";
  return (
    <div className="max-w-2xl">
      <PageHeader title="New document" description="PDF or Word, up to 20 MB and 100 pages. Word files are converted to PDF for signing." />
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}
        onClick={(e) => { if (!busy && e.target !== inputRef.current) inputRef.current?.click(); }}
        className={cn("flex cursor-pointer flex-col items-center rounded-xl border-[1.5px] border-dashed bg-surface px-5 py-9 text-center transition-colors", drag ? "border-primary bg-primary/5" : "hover:border-primary/40")}
        data-testid="dropzone-upload">
        <input ref={inputRef} type="file" accept=".pdf,.docx,application/pdf" className="hidden" onChange={(e) => pick(e.target.files?.[0])} data-testid="input-file" />
        <FileUp className="size-5 text-primary" />
        {file ? (
          <div className="mt-3 flex min-w-0 max-w-full items-center gap-3 [overflow-wrap:anywhere]">
            <div><div className="break-words text-sm font-medium">{file.name}</div><div className="font-mono text-xs text-muted-foreground">{(file.size / 1024 / 1024).toFixed(2)} MB</div></div>
            {!busy && <IconButton icon={X} onClick={(e) => { e.stopPropagation(); clearFile(); }} aria-label="Remove selected file" className="size-10" testId="button-remove-file" />}
          </div>
        ) : (
          <>
            <Button type="button" disabled={busy} className="mt-3">
              Choose a file
            </Button>
            <p className="mt-2 hidden text-xs text-ink-muted sm:block">Or drop your file here</p>
            <p className="mt-0.5 text-xs text-ink-muted">.pdf or .docx</p>
          </>
        )}
      </div>
      <FieldStack className="mt-5">
        <Label htmlFor="title">Document title</Label>
        <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Theater installation" data-testid="input-title" />
      </FieldStack>
      {error && <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-small text-destructive" data-testid="text-error">{error}</p>}
      <div className="mt-5 flex gap-2">
        <Button onClick={submit} disabled={!file || !title.trim() || busy} data-testid="button-upload">
          {busy && <Loader2 className="animate-spin" />}
          {stage === "uploading" ? "Uploading…" : stage === "creating" ? "Preparing document…" : "Upload and prepare"}
        </Button>
        <Button variant="ghost" onClick={() => setLocation("/sign/documents")} disabled={busy}>Cancel</Button>
      </div>
    </div>
  );
}
