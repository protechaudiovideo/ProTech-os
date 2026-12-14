// New manual PDFs over 4 MB go from the browser straight to private Blob (Vercel requests stop at about 4.5 MB):
// the server hands out a token for one fresh key, then adds the manual once the PDF has arrived
// (server/projects/manual-restore.ts). On local storage the server says "server" and the caller uses the normal upload.
import { projectsFetch } from "./queryClient";

/** Bigger files than this skip the normal upload, which passes through the server. */
export const MANUAL_DIRECT_UPLOAD_OVER = 4 * 1024 * 1024;

type Plan =
  | { mode: "server" }
  | { mode: "direct"; pathname: string; clientToken: string; file: string; completeUrl: string };

async function failure(res: Response) {
  const body = await res.json().catch(() => null) as { message?: string } | null;
  return new Error(body?.message ?? `Upload failed (${res.status}).`);
}

/** Uploads one manual PDF straight to storage; null when this storage takes uploads through the server instead. */
export async function uploadManualDirect(file: File, name: string, onProgress?: (fraction: number) => void): Promise<{ id: string } | null> {
  const res = await projectsFetch("/api/manuals/upload-plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ name, fileName: file.name, size: file.size, contentType: "application/pdf" }),
  });
  if (!res.ok) throw await failure(res);
  const plan = await res.json() as Plan;
  if (plan.mode !== "direct") return null;
  const { put } = await import("@vercel/blob/client");
  await put(plan.pathname, file, {
    access: "private", token: plan.clientToken, contentType: "application/pdf", multipart: file.size > 64 * 1024 * 1024,
    onUploadProgress: (e) => onProgress?.(e.percentage / 100),
  });
  const done = await projectsFetch(plan.completeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ file: plan.file, name, fileName: file.name }),
  });
  if (!done.ok) throw await failure(done);
  return await done.json() as { id: string };
}
