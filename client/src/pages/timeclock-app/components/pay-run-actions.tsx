import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Check, Copy, Settings2 } from "lucide-react";
import type { LedgerEntry, PayMinutes, PayPeriod, PayRun } from "@shared/timeclock/pay-run";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fieldLabelClass, nativeSelectClass } from "@/components/ui/kit-styles";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { timeclockFetch } from "../lib/queryClient";

export const payPath = "/api/admin/pay-runs";
export const providerName = { wise: "Wise", quickbooks: "QuickBooks", unknown: "Provider unknown" };
export const settingsPath = (id: string) => "/settings?section=payroll" + (id ? "&worker=" + encodeURIComponent(id) : "");
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = (cents: number | null) => cents === null ? "—" : usd.format(cents / 100);
export function duration(minutes: number) {
  if (minutes > 0 && minutes < 60) return minutes + "m";
  const remainder = minutes % 60;
  return Math.floor(minutes / 60) + "h" + (remainder ? " " + remainder + "m" : "");
}

export function dateLabel(day: string, year = true) {
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC", month: "short", day: "numeric", year: year ? "numeric" : undefined,
  });
}
export function periodLabel({ start, end }: PayPeriod) {
  return dateLabel(start, start.slice(0, 4) !== end.slice(0, 4)) + " – " + dateLabel(end);
}

function usePayAction(action: "approve" | "receipt", onDone: () => void) {
  const client = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (body: object) => {
      const response = await timeclockFetch(payPath + "/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.ok !== true) throw new Error(data?.message || "Couldn’t verify the update.");
    },
    onSettled: async () => {
      await Promise.all([payPath, "/api/admin/pay-settings"].map(path => client.invalidateQueries({ queryKey: [path] })));
    },
    onSuccess: () => {
      toast({ title: action === "approve" ? "Approved for Grok" : "Ledger updated",
        description: action === "approve" ? "The handoff is available to Grok. Payment is still unconfirmed." : undefined });
      onDone();
    },
  });
}

export function Handoff({ text, approved = false }: { text: string; approved?: boolean }) {
  const [copy, setCopy] = useState<"idle" | "done" | "manual">("idle");
  return (
    <div className="space-y-2 rounded-lg bg-surface-sunk p-3 text-[13px]">
      <h3 className="font-semibold">{approved ? "Approved Grok handoff" : "Grok handoff preview"}</h3>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
      {approved && <>
        <Button variant="secondary" size="sm" className="min-h-10" data-testid="copy-pay-handoff" onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopy("done");
          } catch { setCopy("manual"); }
        }}>
          {copy === "done" ? <Check /> : <Copy />}{copy === "done" ? "Copied" : "Copy for Grok"}
        </Button>
        <p role="status" className="text-xs text-ink-muted">
          {copy === "manual" && "Select and copy the handoff above. "}
          Check Grok’s history before sharing. Hand off each period only once.
        </p>
      </>}
    </div>
  );
}

export function hoursLabel(hours: Omit<PayMinutes, "excludedDriveMinutes" | "sickMinutes"> & { sickMinutes: number | null }) {
  return [
    duration(hours.regularMinutes) + " regular",
    hours.overtimeMinutes && duration(hours.overtimeMinutes) + " OT",
    hours.ptoMinutes && duration(hours.ptoMinutes) + (hours.sickMinutes === null ? " leave" : " PTO"),
    hours.sickMinutes && duration(hours.sickMinutes) + " sick",
  ].filter(Boolean).join(" · ");
}

export function ReviewDialog({ run, today, close, approved }: {
  run: PayRun; today: string; close: () => void; approved: () => void;
}) {
  const [reviewed, setReviewed] = useState(false);
  const approval = usePayAction("approve", approved);
  const profile = run.profile;
  const canApprove = profile && run.state === "ready" && run.end < today && !run.issues.length && !!run.handoff;
  const items = [
    [profile?.basis === "salary" ? "Salary" : "Regular", duration(run.regularMinutes), money(run.baseCents)],
    ["Overtime", duration(run.overtimeMinutes), money(run.overtimeCents)],
    ["Paid leave", duration(run.ptoMinutes + run.sickMinutes), money(run.leaveCents)],
  ];
  return (
    <Dialog open onOpenChange={open => { if (!open && !approval.isPending) close(); }}>
      <DialogContent className="gap-3 overflow-x-hidden p-4 text-sm sm:p-5">
        <DialogHeader>
          <DialogTitle>{run.name}</DialogTitle>
          <DialogDescription>{periodLabel(run)}{profile && " · " + providerName[profile.provider]}</DialogDescription>
        </DialogHeader>
        {profile && <div className="flex flex-wrap items-center justify-between gap-1 text-[13px]">
          <span>{money(profile.amountCents)} per {profile.unit === "biweekly" ? "two weeks" : profile.unit}
            {profile.overtimeRateCents && " · " + money(profile.overtimeRateCents) + "/h OT"}</span>
          <Link className="inline-flex min-h-8 items-center gap-1 font-medium text-brand" href={settingsPath(run.userId)}>
            <Settings2 className="size-3.5" /> Pay settings
          </Link>
        </div>}
        {run.issues.length > 0 && <ul className="space-y-1 rounded-lg bg-warn-soft p-3 text-sm text-warn">
          {run.issues.map(issue => <li key={issue}>{issue}</li>)}
        </ul>}
        {!profile ? (
          <Button asChild variant="secondary"><Link href={settingsPath(run.userId)}>Set up employee pay</Link></Button>
        ) : (
          <>
            <div className="divide-y divide-line border-y border-line tabular-nums">
              {items.map(([label, time, amount]) => (
                <div key={label} className="grid grid-cols-[1fr_auto_minmax(5.75rem,auto)] gap-2 py-2">
                  <span>{label}</span><span className="text-ink-muted">{time}</span><span className="text-right">{amount}</span>
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-1 py-2 font-semibold">
                {run.state === "open" ? "Estimated gross" : "Gross pay"}<span className="text-base">{money(run.grossCents)}</span>
              </div>
            </div>
            <p className="text-[13px] text-ink-muted">
              {duration(run.ptoMinutes)} PTO · {duration(run.sickMinutes)} sick · {duration(run.excludedDriveMinutes)} unpaid drive
            </p>
            {run.weeks.length > 1 && (
              <details className="text-[13px]">
                <summary className="cursor-pointer font-medium text-brand">Weekly breakdown</summary>
                {run.weeks.map(week => <div key={week.start} className="mt-2">
                  <p className="font-medium">{periodLabel(week)}</p>
                  <p className="text-ink-muted">{hoursLabel(week)} · {duration(week.excludedDriveMinutes)} unpaid drive</p>
                </div>)}
              </details>
            )}
          </>
        )}
        {run.state === "open" && <p className="text-ink-muted">Review for approval after {dateLabel(run.end)}.</p>}
        {run.state === "changed" && <p className="text-danger">The approved figures have changed. Reconcile with Grok before making changes.</p>}
        {run.handoff && (run.state === "ready" || run.state === "open") && <Handoff text={run.handoff} />}
        {canApprove && (
          <label className="flex cursor-pointer items-start gap-2.5 py-1 leading-5">
            <Checkbox className="mt-0.5" checked={reviewed} disabled={approval.isPending}
              onCheckedChange={checked => setReviewed(checked === true)} />
            I reviewed this pay period and gross amount. Grok handles payment separately.
          </label>
        )}
        {approval.isError && <p role="alert" className="text-danger">{approval.error.message} Check the ledger before trying again.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={approval.isPending}>{canApprove ? "Cancel" : "Done"}</Button>
          {canApprove && <Button disabled={!reviewed || approval.isPending || approval.isError}
            data-testid="approve-pay-run"
            onClick={() => approval.mutate({ userId: run.userId, start: run.start, version: run.version })}>
            {approval.isPending ? "Approving…" : "Approve for Grok"}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Parse currency as text so extra decimal places can never be silently rounded.
function cents(value: string, signed: boolean) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match || (match[1] && !signed)) return null;
  const amount = Number(match[2] + (match[3] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? (match[1] ? -amount : amount) : null;
}

export function ConfirmationDialog({ entry, today, close }: { entry: LedgerEntry; today: string; close: () => void }) {
  const adjustment = entry.status === "paid";
  const [provider, setProvider] = useState(entry.provider === "unknown" ? "" : entry.provider);
  const [status, setStatus] = useState(adjustment ? "adjustment" : "");
  const [reference, setReference] = useState(adjustment ? "" : entry.reference ?? "");
  const [payDate, setPayDate] = useState("");
  const [amounts, setAmounts] = useState({ gross: "", net: "", deductions: "" });
  const [note, setNote] = useState("");
  const receipt = usePayAction("receipt", close);
  const grossCents = cents(amounts.gross, adjustment);
  const netCents = cents(amounts.net, adjustment);
  const deductionsCents = cents(amounts.deductions, adjustment);
  const mismatch = grossCents !== null && grossCents !== entry.grossCents;
  const explain = mismatch || adjustment || entry.status === "changed";
  const unbalanced = grossCents !== null && netCents !== null
    && deductionsCents !== null && grossCents !== netCents + deductionsCents;
  const zero = (status === "paid" || adjustment) && grossCents === 0 && netCents === 0;
  const repeated = adjustment && reference.trim().toLowerCase() === entry.reference?.toLowerCase();
  const valid = provider && status && payDate >= entry.start && (status === "submitted" || payDate <= today)
    && reference.trim().length >= 2 && !zero && !repeated
    && grossCents !== null && netCents !== null && deductionsCents !== null && !unbalanced
    && (!explain || note.trim());

  return (
    <Dialog open onOpenChange={open => { if (!open && !receipt.isPending) close(); }}>
      <DialogContent className="tc-datetime-fields gap-3 overflow-x-hidden p-4 text-sm sm:p-5">
        <DialogHeader>
          <DialogTitle>{adjustment ? "Record adjustment" : "Add provider confirmation"}</DialogTitle>
          <DialogDescription>{entry.name} · {periodLabel(entry)} · {money(entry.grossCents)} gross</DialogDescription>
        </DialogHeader>
        <p className="text-[13px] leading-[18px] text-ink-muted">
          {adjustment ? "Enter the signed difference and a new provider reference. The original record stays unchanged."
            : "Use the figures on the provider’s receipt. Saving records the result without sending money."}
        </p>
        <form className="min-w-0 space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!valid || receipt.isPending) return;
          receipt.mutate({ id: entry.id, provider, status, reference: reference.trim(), payDate,
            grossCents, netCents, deductionsCents, note: note.trim() || undefined });
        }}>
          <fieldset className="grid min-w-0 grid-cols-2 gap-3 [&_label]:font-medium" disabled={receipt.isPending}>
            <label className={fieldLabelClass + (adjustment ? " col-span-2" : "")}>Provider
              <select className={nativeSelectClass + " w-full"} required value={provider} onChange={e => setProvider(e.target.value)} disabled={entry.provider !== "unknown"}>
                <option value="">Choose</option><option value="quickbooks">QuickBooks</option><option value="wise">Wise</option>
              </select>
            </label>
            {!adjustment && <label className={fieldLabelClass}>Result
              <select className={nativeSelectClass + " w-full"} required value={status} onChange={e => setStatus(e.target.value)}>
                <option value="">Choose</option><option value="paid">Paid</option>
                {entry.status !== "submitted" && <option value="submitted">Submitted</option>}
                {entry.status !== "failed" && <option value="failed">Failed</option>}
              </select>
            </label>}
            <label className={fieldLabelClass + " col-span-2"}>Provider reference
              <Input required minLength={2} maxLength={120} value={reference} readOnly={!!entry.reference && !adjustment && entry.status !== "failed"}
                onChange={e => setReference(e.target.value)} />
            </label>
            {repeated && (
              <p role="alert" className="col-span-2 text-danger">Use a new reference for this adjustment.</p>
            )}
            <label className={fieldLabelClass + " col-span-2"}>Pay date
              <Input type="date" required min={entry.start} max={status === "submitted" ? undefined : today} value={payDate} onChange={e => setPayDate(e.target.value)} />
            </label>
            <div className="col-span-2 grid grid-cols-3 gap-2">
              {(["gross", "net", "deductions"] as const).map((field, i) => (
                <label key={field} className={fieldLabelClass + " text-[13px]"}>{["Gross", "Net", "Deductions"][i]}
                  <Input inputMode={adjustment ? "text" : "decimal"} placeholder="0.00" required value={amounts[field]}
                    className="px-2 tabular-nums" onChange={e => setAmounts({ ...amounts, [field]: e.target.value })} />
                </label>
              ))}
            </div>
            {Object.values(amounts).some(value => value && cents(value, adjustment) === null) && (
              <p role="alert" className="col-span-2 text-danger">Enter USD with up to two decimal places{!adjustment && " and no negative amounts"}.</p>
            )}
            {zero && <p role="alert" className="col-span-2 text-danger">Enter the amount shown on the confirmation.</p>}
            {unbalanced && <p role="alert" className="col-span-2 text-danger">Gross must equal net plus deductions.</p>}
            <label className={fieldLabelClass + " col-span-2"}>{adjustment ? "Reason for adjustment" : mismatch ? "Reason gross pay differs" : entry.status === "changed" ? "What did you reconcile with Grok?" : "Note (optional)"}
              <Textarea rows={2} className="min-h-14" value={note} maxLength={500} required={explain} onChange={e => setNote(e.target.value)} />
            </label>
          </fieldset>
          {receipt.isError && <p role="alert" className="text-danger">{receipt.error.message} Check the ledger before trying again.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={receipt.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={receipt.isPending || !valid} data-testid="save-pay-confirmation">
              {receipt.isPending ? "Saving…" : adjustment ? "Save adjustment" : "Save confirmation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
