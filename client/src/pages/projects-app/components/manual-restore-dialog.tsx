// "Restore files from a zip" on Product Manuals (admins and managers). The manual rows copied from the old Projects
// app point at PDFs that were never moved; this reads a zip of those PDFs in the browser (entry by entry, never the
// whole file at once), matches each PDF to its manual (shared/projects/manual-restore.ts) and sends it straight to
// file storage at the key the row already points to, three at a time. Running it again skips what is already there.
import { Input } from '@/components/ui/input';
import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, FileArchive, Loader2 } from "lucide-react";
import { projectsFetch, projectsUrl, queryClient } from "@/pages/projects-app/lib/queryClient";
import { readZipEntries, readZipEntry, type ZipEntry } from "@/pages/projects-app/lib/zip-reader";
import { MANUAL_RESTORE_MAX_BYTES, planManualRestore, zipBaseName, type RestoreManual, type RestorePlan } from "@shared/projects/manual-restore";

type Plan = RestorePlan<ZipEntry>;
type UploadPlan =
  | { mode: "direct"; pathname: string; clientToken: string; completeUrl: string }
  | { mode: "server"; url: string };

interface Outcome {
  restored: number;
  present: number;
  failed: Array<{ name: string; reason: string }>;
  stopped: boolean;
}

type Step =
  | { kind: "pick" }
  | { kind: "reading" }
  | { kind: "ready"; zip: File; plan: Plan; manuals: Map<string, RestoreManual> }
  | { kind: "running"; zip: File; plan: Plan; manuals: Map<string, RestoreManual> }
  | { kind: "done"; zip: File; plan: Plan; manuals: Map<string, RestoreManual>; outcome: Outcome };

const CONCURRENCY = 3;
const MB = 1024 * 1024;
const mb = (bytes: number) => (bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

class AlreadyThere extends Error {}

async function errorMessage(res: Response) {
  const body = await res.json().catch(() => null) as { message?: string; code?: string } | null;
  return { message: body?.message ?? `Upload failed (${res.status}).`, code: body?.code };
}

function sendThroughServer(url: string, blob: Blob, onLoaded: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", projectsUrl(url));
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onLoaded(e.loaded);
    xhr.onload = () => {
      let body: { message?: string; code?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* keep the status */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      if (body.code === "already_stored") return reject(new AlreadyThere());
      reject(new Error(body.message ?? `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error("The connection dropped."));
    xhr.send(blob);
  });
}

/** Sends one PDF from the zip to the manual's storage key. */
async function restoreOne(zip: File, entry: ZipEntry, manualId: string, onLoaded: (bytes: number) => void) {
  if (entry.size > MANUAL_RESTORE_MAX_BYTES) throw new Error("It is over 100 MB.");
  const pdf = await readZipEntry(zip, entry, "application/pdf");
  const head = new TextDecoder("latin1").decode(await pdf.slice(0, 1024).arrayBuffer());
  if (!head.includes("%PDF-")) throw new Error("It is not a PDF.");
  const res = await projectsFetch(`/api/manuals/${manualId}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ size: pdf.size, contentType: "application/pdf" }),
  });
  if (!res.ok) {
    const err = await errorMessage(res);
    if (err.code === "already_stored") throw new AlreadyThere();
    throw new Error(err.message);
  }
  const plan = await res.json() as UploadPlan;
  if (plan.mode === "direct") {
    const { put } = await import("@vercel/blob/client");
    await put(plan.pathname, pdf, {
      access: "private", token: plan.clientToken, contentType: "application/pdf", multipart: pdf.size > 64 * MB,
      onUploadProgress: (e) => onLoaded(e.loaded),
    });
    const done = await projectsFetch(plan.completeUrl, { method: "POST", credentials: "include" });
    if (!done.ok) throw new Error((await errorMessage(done)).message);
  } else {
    await sendThroughServer(plan.url, pdf, onLoaded);
  }
  onLoaded(pdf.size);
}

export function ManualRestoreDialog({ open, onOpenChange, onAddAsNew }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Adds PDFs that matched no manual as new manuals (the page's normal upload). */
  onAddAsNew?: (files: File[]) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ files: 0, bytes: 0, startedAt: 0, current: [] as string[] });
  const [adding, setAdding] = useState(false);
  const stopRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setStep({ kind: "pick" });
    setError(null);
    setAdding(false);
    if (inputRef.current) inputRef.current.value = "";
  };

  const choose = async (zip: File) => {
    setError(null);
    setStep({ kind: "reading" });
    try {
      const entries = await readZipEntries(zip);
      // A fresh list, so a second run skips what the first one restored.
      const res = await projectsFetch("/api/manuals", { credentials: "include" });
      if (!res.ok) throw new Error("The manual list could not be loaded.");
      const list = await res.json() as RestoreManual[];
      const plan = planManualRestore(list, entries);
      setStep({ kind: "ready", zip, plan, manuals: new Map(list.map((m) => [m.id, m])) });
    } catch (err) {
      setError((err as Error).message || "That zip could not be read.");
      setStep({ kind: "pick" });
    }
  };

  const run = async () => {
    if (step.kind !== "ready") return;
    const { zip, plan, manuals } = step;
    stopRef.current = false;
    setStep({ kind: "running", zip, plan, manuals });
    const loaded = new Map<number, number>();
    const finished = { files: 0, bytes: 0 };
    const current = new Map<number, string>();
    const startedAt = Date.now();
    const report = () => {
      let inFlight = 0;
      for (const n of loaded.values()) inFlight += n;
      setProgress({ files: finished.files, bytes: finished.bytes + inFlight, startedAt, current: [...current.values()] });
    };
    report();
    const outcome: Outcome = { restored: 0, present: 0, failed: [], stopped: false };
    let next = 0;
    const worker = async () => {
      for (;;) {
        if (stopRef.current) { outcome.stopped = true; return; }
        const i = next++;
        const job = plan.restore[i];
        if (!job) return;
        const name = zipBaseName(job.entry.path);
        current.set(i, name);
        loaded.set(i, 0);
        report();
        try {
          await restoreOne(zip, job.entry, job.manualId, (bytes) => { loaded.set(i, Math.min(bytes, job.entry.size)); report(); });
          outcome.restored++;
        } catch (err) {
          if (err instanceof AlreadyThere) outcome.present++;
          else outcome.failed.push({ name: manuals.get(job.manualId)?.name ?? name, reason: (err as Error).message || "Upload failed." });
        }
        loaded.delete(i);
        current.delete(i);
        finished.files++;
        finished.bytes += job.entry.size;
        report();
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
    setStep({ kind: "done", zip, plan, manuals, outcome });
  };

  const addAsNew = async () => {
    if (step.kind !== "done" || !onAddAsNew) return;
    setAdding(true);
    try {
      const files: File[] = [];
      for (const entry of step.plan.unmatched) {
        const blob = await readZipEntry(step.zip, entry, "application/pdf");
        files.push(new File([blob], zipBaseName(entry.path), { type: "application/pdf" }));
      }
      onAddAsNew(files);
      onOpenChange(false);
      reset();
    } catch (err) {
      setError((err as Error).message);
      setAdding(false);
    }
  };

  const running = step.kind === "running";
  const changeOpen = (next: boolean) => {
    if (running) return; // Stop first; closing mid-upload would leave files half sent.
    onOpenChange(next);
    if (!next) reset();
  };

  const elapsed = (Date.now() - progress.startedAt) / 1000;
  const restoreBytes = "plan" in step ? step.plan.restore.reduce((sum, r) => sum + r.entry.size, 0) : 0;
  const minutesLeft = elapsed >= 5 && progress.bytes > 0
    ? Math.round(((restoreBytes - progress.bytes) / (progress.bytes / elapsed)) / 60)
    : null;
  const manualName = (id: string) => ("manuals" in step ? step.manuals.get(id)?.name : undefined) ?? "Untitled manual";

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className={running ? "sm:max-w-lg [&>button:last-child]:hidden" : "sm:max-w-lg"} data-testid="dialog-restore-manuals">
        <DialogHeader>
          <DialogTitle>Restore files from a zip</DialogTitle>
          <DialogDescription>
            Choose the zip of manual PDFs from the old Projects app (its “Download all manuals” file). Each PDF goes back to
            its manual; nothing else about the manuals changes.
          </DialogDescription>
        </DialogHeader>

        <Input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); }}
          data-testid="input-restore-zip"
        />

        {error && <p className="text-sm text-danger" role="alert" data-testid="text-restore-error">{error}</p>}

        {step.kind === "pick" && (
          <p className="text-sm text-ink-muted">
            Works best on a computer. A large zip (hundreds of MB) takes several minutes; keep this window open until it finishes.
          </p>
        )}

        {step.kind === "reading" && (
          <p className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="h-4 w-4 animate-spin" /> Reading the zip…</p>
        )}

        {step.kind === "ready" && (
          <div className="space-y-1 text-sm" data-testid="restore-plan">
            <p className="font-medium" data-testid="text-restore-plan">
              {step.plan.restore.length > 0
                ? `${plural(step.plan.restore.length, "PDF")} to restore (${mb(restoreBytes)} MB).`
                : "Nothing to restore from this zip."}
            </p>
            <p className="text-ink-muted">
              {plural(step.plan.present.length, "manual")} already {step.plan.present.length === 1 ? "has its" : "have their"} file
              {" · "}{plural(step.plan.unmatched.length, "PDF")} with no matching manual
              {" · "}{plural(step.plan.stillMissing.length, "manual")} not in this zip
            </p>
          </div>
        )}

        {step.kind === "running" && (
          <div className="min-w-0 space-y-2" data-testid="restore-progress">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm tabular-nums">
              <span>{progress.files} of {step.plan.restore.length} files</span>
              <span className="text-ink-muted">{mb(progress.bytes)} of {mb(restoreBytes)} MB</span>
            </div>
            <Progress value={restoreBytes ? (progress.bytes / restoreBytes) * 100 : 0} className="h-2" />
            {minutesLeft !== null && (
              <p className="text-xs text-ink-muted">{minutesLeft >= 1 ? `About ${plural(minutesLeft, "minute")} left` : "Under a minute left"}</p>
            )}
            {progress.current.length ? (
              <details className="group text-sm" data-testid="restore-filenames">
                <summary className="cursor-pointer py-2">
                  Sending {plural(progress.current.length, "file")}
                  <span className="mt-1 block truncate text-xs text-ink-muted group-open:hidden">{progress.current.join(", ")}</span>
                </summary>
                <ul className="max-h-36 space-y-1 overflow-y-auto text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {progress.current.map((name, i) => <li key={i}>{name}</li>)}
                </ul>
              </details>
            ) : <p className="text-xs text-ink-muted">Finishing…</p>}
          </div>
        )}

        {step.kind === "done" && (
          <div className="space-y-3 text-sm" data-testid="restore-summary">
            <ul className="space-y-1">
              <li className="flex items-center gap-2" data-testid="text-restore-restored">
                <CheckCircle2 className="h-4 w-4 text-ok" /> {plural(step.outcome.restored, "file")} restored
              </li>
              <li data-testid="text-restore-present">{plural(step.plan.present.length + step.outcome.present, "file")} already there</li>
              {step.outcome.failed.length > 0 && (
                <li className="text-danger" data-testid="text-restore-failed">{plural(step.outcome.failed.length, "file")} could not be sent (run it again to retry)</li>
              )}
              <li data-testid="text-restore-unmatched">{plural(step.plan.unmatched.length, "PDF")} in the zip with no matching manual</li>
              <li data-testid="text-restore-still-missing">
                {plural(step.plan.stillMissing.length + step.outcome.failed.length, "manual")} still missing {step.outcome.failed.length + step.plan.stillMissing.length === 1 ? "its" : "their"} file
              </li>
            </ul>
            {step.outcome.stopped && <p className="text-ink-muted">Stopped. Run it again with the same zip to continue.</p>}
            {step.outcome.failed.length > 0 && (
              <details>
                <summary className="cursor-pointer text-ink-muted">Not sent</summary>
                <ul className="mt-1 max-h-32 overflow-y-auto pl-4 text-xs">
                  {step.outcome.failed.map((f, i) => <li key={i}>{f.name}: {f.reason}</li>)}
                </ul>
              </details>
            )}
            {step.plan.unmatched.length > 0 && (
              <details data-testid="list-restore-unmatched">
                <summary className="cursor-pointer text-ink-muted">PDFs with no matching manual</summary>
                <ul className="mt-1 max-h-40 overflow-y-auto pl-4 text-xs">
                  {step.plan.unmatched.map((e) => <li key={e.path} className="break-all">{zipBaseName(e.path)} ({mb(e.size)} MB)</li>)}
                </ul>
                {onAddAsNew && (
                  <Button variant="outline" size="sm" className="mt-2 max-w-full whitespace-normal" onClick={addAsNew} disabled={adding} data-testid="button-restore-add-unmatched">
                    {adding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Add {plural(step.plan.unmatched.length, "PDF")} as new manuals
                  </Button>
                )}
              </details>
            )}
            {step.plan.stillMissing.length > 0 && (
              <details data-testid="list-restore-still-missing">
                <summary className="cursor-pointer text-ink-muted">Manuals not in this zip</summary>
                <ul className="mt-1 max-h-40 overflow-y-auto pl-4 text-xs">
                  {step.plan.stillMissing.map((id) => <li key={id}>{manualName(id)}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}

        <DialogFooter>
          {step.kind === "pick" && (
            <Button onClick={() => inputRef.current?.click()} data-testid="button-restore-choose-zip">
              <FileArchive className="mr-2 h-4 w-4" /> Choose zip
            </Button>
          )}
          {step.kind === "ready" && (
            <>
              <Button variant="outline" onClick={reset}>Choose another zip</Button>
              {step.plan.restore.length > 0 && (
                <Button onClick={run} data-testid="button-restore-start">Restore {plural(step.plan.restore.length, "file")}</Button>
              )}
            </>
          )}
          {running && (
            <Button variant="outline" onClick={() => { stopRef.current = true; }} data-testid="button-restore-stop">Stop after these files</Button>
          )}
          {step.kind === "done" && (
            <Button onClick={() => changeOpen(false)} data-testid="button-restore-close">Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
