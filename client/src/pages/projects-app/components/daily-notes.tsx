import { useRef, useState } from "react";
import { Camera, ImagePlus, Link2, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { COMPANY_CAM_URL_MESSAGE, isCompanyCamUrl } from "@shared/projects/company-cam";
import type { Comment } from "@shared/projects/daily-checklist";
import { useAuth } from "../hooks/use-auth";
import { useFeatureSettings } from "../hooks/use-feature-settings";
import { projectsFetch, queryClient } from "../lib/queryClient";

type Props = {
  projectId: string;
  text: string;
  comments: Comment[];
  canEdit: boolean;
  onPost: (comment: Comment) => Promise<boolean>;
  onClose: () => void;
};

// Keep phone photos within the production function's request limit.
async function uploadPhoto(projectId: string, file: File): Promise<string> {
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image processing unavailable");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  } finally {
    image.close();
  }
  const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.83));
  if (!jpeg || jpeg.size > 4_000_000) throw new Error("Photo too large");
  const form = new FormData();
  form.append("file", jpeg, `checklist-${Date.now()}.jpg`);
  form.append("category", "Other");
  const response = await projectsFetch(`/api/projects/${projectId}/documents`, {
    method: "POST", body: form, credentials: "include",
  });
  if (!response.ok) throw new Error("Photo upload failed");
  const savedPhoto = await response.json();
  if (!savedPhoto.id) throw new Error("Missing document");
  void queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "documents"] });
  return savedPhoto.id;
}

export function DailyNotes({ projectId, text, comments, canEdit, onPost, onClose }: Props) {
  const { user } = useAuth();
  const { features } = useFeatureSettings();
  const canUpload = features?.project_documents && ["admin", "manager"].includes(user?.role?.toLowerCase() ?? "");
  const [body, setBody] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [file, setFile] = useState<File>();
  const uploaded = useRef<string | undefined>(undefined);
  const posting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const url = link?.trim();

  async function post() {
    if (posting.current || !canEdit || (!body.trim() && !url && !file)) return;
    if (url && !isCompanyCamUrl(url)) return setError(COMPANY_CAM_URL_MESSAGE);
    posting.current = true;
    setBusy(true);
    setError("");
    try {
      // A revision conflict should never cause the same photo to upload twice.
      if (file && !uploaded.current) uploaded.current = await uploadPhoto(projectId, file);
      const saved = await onPost({
        id: crypto.randomUUID(), author: user?.firstName || "Technician", at: new Date().toISOString(),
        text: body.trim(), link: url || undefined, documentId: uploaded.current,
      });
      if (!saved) {
        setError("Comment not posted. Review the latest checklist and try again.");
        return;
      }
      setBody("");
      setLink(null);
      setFile(undefined);
      uploaded.current = undefined;
    } catch {
      setError(file && !uploaded.current
        ? "Could not upload this photo. Try a smaller JPEG or PNG."
        : "Could not post your comment. Check your connection and try again.");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !posting.current) onClose(); }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" onOpenAutoFocus={event => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Comments</DialogTitle>
          <DialogDescription className="break-words">{text}</DialogDescription>
        </DialogHeader>
        <div aria-live="polite" className="max-h-[38dvh] divide-y overflow-y-auto overscroll-contain text-sm">
          {!comments.length && <p className="text-muted-foreground">No comments yet</p>}
          {[...comments].reverse().map(note => (
            <article key={note.id} className="space-y-1.5 py-3 first:pt-0 break-words">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <strong>{note.author}</strong>
                <time className="text-xs text-muted-foreground" dateTime={note.at}>
                  {new Date(note.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                </time>
              </div>
              {note.text && <p className="whitespace-pre-wrap">{note.text}</p>}
              {note.documentId && (
                <a className="block" href={`/api/projects/project-documents/${encodeURIComponent(note.documentId)}/file`} target="_blank" rel="noopener noreferrer">
                  <img className="max-h-44 rounded-lg object-contain" loading="lazy" alt="Open attached photo" src={`/api/projects/project-documents/${encodeURIComponent(note.documentId)}/file`} />
                </a>
              )}
              {note.link && isCompanyCamUrl(note.link) && <a href={note.link} target="_blank" rel="noopener noreferrer" className="text-primary underline">View in CompanyCam</a>}
            </article>
          ))}
        </div>
        {(canEdit || busy || body || file || link !== null) && (
          <fieldset disabled={busy || !canEdit} className="min-w-0 space-y-2">
            <Textarea aria-label="Add a comment" placeholder="Add a comment…" value={body} maxLength={4000} onChange={e => setBody(e.target.value)} />
            {link !== null && <Input autoFocus type="url" aria-label="CompanyCam link" placeholder="https://app.companycam.com/…" value={link} maxLength={2000} onChange={e => setLink(e.target.value)} />}
            {file && <div className="flex items-center gap-1 text-xs">
              <span className="min-w-0 truncate">{file.name}</span>
              <Button type="button" variant="ghost" size="icon" aria-label="Remove photo" onClick={() => { setFile(undefined); uploaded.current = undefined; }}><X className="size-4" /></Button>
            </div>}
            <div className="flex flex-wrap items-center gap-1">
              {canUpload && !file && ["Take photo", "Photo library"].map((label, i) => (
                <label key={label} title={label} className="relative grid size-10 cursor-pointer place-items-center rounded-lg border focus-within:ring-2">
                  {i === 0 ? <Camera className="size-4" /> : <ImagePlus className="size-4" />}
                  <input className="absolute inset-0 w-full cursor-pointer opacity-0" type="file" accept="image/jpeg,image/png,image/webp" capture={i === 0 ? "environment" : undefined} aria-label={label} onChange={e => {
                    const selected = e.target.files?.[0];
                    e.target.value = "";
                    if (!selected) return;
                    if (!/^image\/(jpeg|png|webp)$/.test(selected.type) || selected.size > 50 * 1024 * 1024) {
                      setError("Choose a JPEG, PNG or WebP under 50 MB.");
                      return;
                    }
                    setFile(selected);
                    setError("");
                  }} />
                </label>
              ))}
              <Button variant="outline" type="button" size="sm" aria-pressed={link !== null} onClick={() => setLink(link === null ? "" : null)}>
                <Link2 className="size-4" /> CompanyCam
              </Button>
              <Button type="button" className="ml-auto" onClick={post} disabled={busy || (!body.trim() && !file && !url)}>
                {busy && <Loader2 className="size-4 animate-spin" />} Post
              </Button>
            </div>
            {file && <p className="text-xs text-muted-foreground">{uploaded.current ? "Photo saved in project documents." : "Posting also saves the photo in project documents."}</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </fieldset>
        )}
      </DialogContent>
    </Dialog>
  );
}
