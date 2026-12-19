import { useState } from "react";
import { FileUp, X } from "lucide-react";
import type { Project } from "@shared/schema/timeclock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type WorkerIdentity,
  isSubcontractor,
  workerName,
} from "../lib/workers";
import {
  parseInvoice,
  parseInvoiceText,
  type InvoiceRow,
  type ParsedInvoice,
} from "../lib/invoice-parser";
import { timeclockFetch } from "../lib/queryClient";
import { ProjectSelector, canSelect } from "./project-selector";

type Worker = WorkerIdentity & { id: string };
type Hint = {
  start: string | null;
  projectId: string | null;
  basis: string;
  conflict: boolean;
};
type Draft = InvoiceRow & {
  hint: Hint;
  projectId: string;
  original?: string;
  start: string;
};
const field =
  "w-full h-10 rounded-md border border-line bg-background px-2 text-sm";
const duration = (minutes: number) =>
  Math.floor(minutes / 60) +
  "h" +
  (minutes % 60 ? " " + (minutes % 60) + "m" : "");
function finish(row: Draft) {
  if (!row.start) return "";
  const [hours, minutes] = row.start.split(":").map(Number);
  const total = hours * 60 + minutes + row.minutes;
  if (total >= 1440) return "";
  const hour = Math.floor(total / 60);
  return `${hour % 12 || 12}:${String(total % 60).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}
async function request(path: string, body: unknown) {
  const response = await timeclockFetch("/api/admin/invoice-hours" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.message || "Could not import hours.");
  return result;
}

export function InvoiceHours({
  workers,
  selected,
  projects,
  onSaved,
}: {
  workers: Worker[];
  selected: string;
  projects: Project[];
  onSaved: (userId: string, date: string, count: number) => void;
}) {
  const contractors = workers.filter(isSubcontractor);
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState("");
  const [reference, setReference] = useState("");
  const [text, setText] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [rows, setRows] = useState<Draft[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const worker = contractors.find((w) => w.id === userId);
  function reset() {
    setRows([]);
    setWarnings([]);
    setError("");
    setText("");
    setReference("");
    setReviewed(false);
  }
  function change(index: number, patch: Partial<Draft>) {
    setReviewed(false);
    setError("");
    setRows((current) =>
      current.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }
  async function preview(read: () => Promise<ParsedInvoice> | ParsedInvoice) {
    setBusy(true);
    setError("");
    setWarnings([]);
    try {
      const parsed = await read();
      setWarnings(parsed.warnings);
      if (!parsed.rows.length)
        throw new Error(
          "No daily hours found. Paste a date and hours on each line.",
        );
      const hints: Hint[] = await request("/preview", {
        userId,
        rows: parsed.rows,
      });
      if (hints.length !== parsed.rows.length)
        throw new Error("The preview is incomplete. Try again.");
      setRows(
        parsed.rows.map((row, i) => ({
          ...row,
          hint: hints[i],
          original: row.start,
          start: row.start || hints[i].start || "",
          projectId: hints[i].projectId || "",
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the invoice.");
    } finally {
      setBusy(false);
    }
  }
  const ready =
    !!worker &&
    !!reference.trim() &&
    rows.length > 0 &&
    rows.every(
      (r) =>
        !r.hint.conflict &&
        finish(r) &&
        projects.some((p) => canSelect(p) && p.id === r.projectId),
    );
  async function save() {
    if (!ready || !reviewed || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request("", {
        userId,
        reference,
        rows: rows.map((r) => ({
          date: r.date,
          minutes: r.minutes,
          projectId: r.projectId,
          start: r.start,
          source:
            r.start === r.original
              ? "invoice"
              : !r.original && r.start === r.hint.start
                ? "crew"
                : "adjusted",
        })),
      });
      setOpen(false);
      onSaved(userId, rows[0].date, result.count);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Check the report before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!contractors.length) return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5"
        data-testid="invoice-open"
        onClick={() => {
          reset();
          const preferred =
            contractors.find((w) => w.id === selected) ||
            contractors.find((w) =>
              /^(alman|almond|almon|almand)\b/i.test(workerName(w)),
            );
          setUserId(
            preferred?.id ||
              (contractors.length === 1 ? contractors[0].id : ""),
          );
          setOpen(true);
        }}
      >
        <FileUp className="size-4" />
        Import invoice
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
      >
        <DialogContent
          data-glass-off=""
          className="w-[calc(100vw-1.5rem)] max-w-xl max-h-[90dvh] overflow-y-auto grid-cols-[minmax(0,1fr)] gap-4 rounded-xl p-4 sm:p-5"
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader className="text-left pr-6">
            <DialogTitle>
              {rows.length ? "Check invoice hours" : "Import invoice hours"}
            </DialogTitle>
            <DialogDescription>
              1099 labor only. This adds project hours without creating a
              paycheck or payment.
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
            <div className="grid min-w-0 grid-cols-2 gap-2">
              <label className="min-w-0 space-y-1">
                <span>Subcontractor</span>
                <select
                  data-testid="invoice-worker"
                  className={field}
                  value={userId}
                  disabled={!!rows.length}
                  onChange={(e) => setUserId(e.target.value)}
                >
                  <option value="">Choose…</option>
                  {contractors.map((w) => (
                    <option key={w.id} value={w.id}>
                      {workerName(w)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0 space-y-1">
                <span>Invoice reference</span>
                <Input
                  maxLength={100}
                  className="h-10"
                  placeholder="Number or week"
                  value={reference}
                  data-testid="invoice-ref"
                  onChange={(e) => {
                    setReference(e.target.value);
                    setReviewed(false);
                  }}
                />
              </label>
            </div>
            {!rows.length && (
              <>
                <label className="group relative flex flex-col items-center gap-1 rounded-lg border border-dashed border-line bg-muted/30 px-2 py-5 text-center focus-within:ring-2">
                  <FileUp className="mb-1 size-6 text-brand" />
                  <span className="font-medium">
                    {busy ? "Reading invoice…" : "Choose a file"}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Text PDF, XLSX, CSV, TSV or TXT · up to 10 MB
                  </span>
                  <input
                    aria-label="Invoice file"
                    data-testid="invoice-file"
                    className="absolute inset-0 w-full cursor-pointer opacity-0"
                    disabled={!worker}
                    type="file"
                    accept=".pdf,.xlsx,.csv,.txt,.tsv"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) {
                        if (!reference)
                          setReference(
                            file.name.replace(/\.[^.]+$/, "").slice(0, 100),
                          );
                        void preview(() => parseInvoice(file));
                      }
                    }}
                  />
                </label>
                <label className="block space-y-1">
                  Or paste daily hours
                  <textarea
                    className="block w-full rounded-lg border border-line bg-background p-3 text-sm"
                    rows={3}
                    value={text}
                    placeholder={"12/14/2026, 7.5\n12/15/2026, 8"}
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  Use MM/DD/YYYY or YYYY-MM-DD. For a scan, paste the dates and
                  hours. The file stays on this device.
                </p>
                <Button
                  className="w-full"
                  disabled={!worker || !text.trim()}
                  onClick={() => preview(() => parseInvoiceText(text))}
                >
                  Preview pasted hours
                </Button>
              </>
            )}
            {warnings.length > 0 && (
              <div
                role="status"
                className="max-h-32 overflow-auto rounded-lg bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-300"
              >
                {warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            )}
            {!!rows.length && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <strong>
                    {rows.length} {rows.length === 1 ? "line" : "lines"} ·{" "}
                    {duration(rows.reduce((sum, r) => sum + r.minutes, 0))}
                  </strong>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={reset}
                  >
                    Start over
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Eastern time. Each end time uses the invoiced duration. Check
                  suggested projects and starts against the invoice.
                </p>
                {rows.map((row, i) => (
                  <section
                    className="min-w-0 space-y-2 rounded-lg border border-line p-3"
                    key={i}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong>
                        {row.date} · {duration(row.minutes)}
                      </strong>
                      <button
                        className="p-1.5"
                        aria-label={"Remove " + row.date}
                        onClick={() => {
                          setRows(rows.filter((_, j) => i !== j));
                          setReviewed(false);
                          setError("");
                        }}
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                    {row.hint.conflict ? (
                      <p className="text-destructive">
                        Time already exists on this date. Remove the line and
                        check the report.
                      </p>
                    ) : (
                      <>
                        {row.project && (
                          <p className="text-xs text-muted-foreground break-words">
                            Invoice project · {row.project}
                          </p>
                        )}
                        <ProjectSelector
                          compact
                          testIdPrefix={"invoice-site-" + i}
                          value={row.projectId}
                          projects={projects}
                          onValueChange={(projectId) =>
                            change(i, { projectId })
                          }
                          triggerTestId={"invoice-project-" + i}
                          placeholder="Choose project"
                          className="w-full"
                        />
                        <div className="grid grid-cols-2 items-end gap-3">
                          <label className="min-w-0 text-xs">
                            Start
                            <Input
                              type="time"
                              className="mt-1 h-10 min-w-0 w-full"
                              data-testid={"invoice-start-" + i}
                              value={row.start}
                              onChange={(e) =>
                                change(i, { start: e.target.value })
                              }
                            />
                          </label>
                          <div className="text-xs">
                            End
                            <div className="mt-1 flex h-10 items-center rounded-md bg-muted px-3 text-sm tabular-nums">
                              {finish(row) || "—"}
                            </div>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {!row.start
                            ? "Enter a start time."
                            : !finish(row)
                              ? "Choose an earlier start to finish the same day."
                              : row.start === row.original
                                ? "Times from invoice"
                                : !row.original && row.start === row.hint.start
                                  ? "Estimated from " + row.hint.basis
                                  : "Admin estimate"}
                        </p>
                      </>
                    )}
                  </section>
                ))}
                <label className="flex items-start gap-2">
                  <input
                    className="mt-0.5 size-4 shrink-0"
                    type="checkbox"
                    checked={reviewed}
                    onChange={(e) => setReviewed(e.target.checked)}
                  />
                  I checked the dates, hours, estimates and projects for{" "}
                  {worker && workerName(worker)}.
                </label>
                {!reference.trim() && (
                  <p className="text-xs">
                    Enter an invoice reference to prevent duplicates.
                  </p>
                )}
                <Button
                  className="w-full"
                  disabled={!ready || !reviewed}
                  data-testid="invoice-save"
                  onClick={save}
                >
                  {busy ? "Saving…" : "Add hours to Reports"}
                </Button>
              </>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
