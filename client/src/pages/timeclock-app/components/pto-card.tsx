import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { easternToday, leaveLabel, ptoDate, ptoDays, ptoHours, usePto, useRequestLeave, type LeaveType, type PtoBalance } from "@/pages/timeclock-app/hooks/use-pto";

export function PtoBalanceSummary({ balance, unit = "hours" }: { balance?: PtoBalance; unit?: "hours" | "days" }) {
  const remaining = (balance?.allowedMinutes ?? 0) - (balance?.approvedMinutes ?? 0) - (balance?.pendingMinutes ?? 0);
  return (
    <details className="rounded-lg bg-surface-sunk px-3 py-2 text-sm">
      <summary className="cursor-pointer py-1">Remaining <strong className="text-primary">{unit === 'days' ? ptoDays(remaining, 5) + ' days' : ptoHours(remaining) + ' hrs · ' + ptoDays(remaining) + ' days'}</strong></summary>
      <dl className="mt-2 grid grid-cols-3 gap-2">
      {[
        ["Allowance", balance?.allowedMinutes ?? 0],
        ["Approved", balance?.approvedMinutes ?? 0],
        ["Pending", balance?.pendingMinutes ?? 0],
      ].map(([label, minutes]) => (
        <div key={label} className={label === "Remaining" ? "font-semibold text-primary" : ""}>
          <dt className="text-[11px] leading-4 text-muted-foreground">{label}</dt>
          <dd className="tabular-nums [overflow-wrap:anywhere]">{unit === "days" ? `${ptoDays(Number(minutes), 5)} days` : <>{ptoHours(Number(minutes))} hrs{label === "Remaining" && <span className="text-xs font-normal text-muted-foreground"> · {ptoDays(Number(minutes))} days</span>}</>}</dd>
        </div>
      ))}
      </dl>
    </details>
  );
}

export function PtoYearSelect({ year, onChange }: { year: number; onChange: (year: number) => void }) {
  const id = useId();
  const current = Number(easternToday().slice(0, 4));
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-sm">Year</label>
      <select id={id} value={year} onChange={e => onChange(Number(e.target.value))}
        className="h-9 rounded-md border border-input bg-background px-3 text-sm" data-testid="select-pto-year">
        {[current + 1, current, current - 1, current - 2].map(y => <option key={y} value={y}>{y}</option>)}
      </select>
    </div>
  );
}

/** Balances and history stay read-only. Only employee technicians may request leave. */
export function PtoDialog({ userId, canRequestLeave = false, open, onOpenChange }: {
  userId: string; canRequestLeave?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const [year, setYear] = useState(Number(easternToday().slice(0, 4)));
  const [leaveType, setLeaveType] = useState<LeaveType>("pto");
  const [date, setDate] = useState(easternToday);
  const [days, setDays] = useState("");
  const [notes, setNotes] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const requestId = useId();
  const requestLeave = useRequestLeave();
  const query = usePto(year);
  const requests = [...(query.data?.requests ?? [])].filter(r => r.userId === userId)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  return (
    <Dialog open={open} onOpenChange={next => { if (!requestLeave.isPending) onOpenChange(next); }}>
      <DialogContent className="tc-datetime-fields min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>PTO / Sick</DialogTitle>
          <DialogDescription>Leave requires admin approval and is paid only once approved. Pending requests reserve the selected leave balance. This does not start or change a shift.</DialogDescription>
        </DialogHeader>
        {submitted && <p role="status" className="text-sm text-primary">Request sent. Awaiting admin approval.</p>}
        {canRequestLeave && <form className="min-w-0 space-y-4" onSubmit={event => {
            event.preventDefault();
            const amount = Number(days);
            if (requestLeave.isPending || !date || !Number.isFinite(amount) || amount < 0.25 || amount > 1 || !Number.isInteger(amount * 4)) return;
            setSubmitted(false);
            requestLeave.mutate({ leaveType, date, hours: amount * 8, ...(notes.trim() ? { notes: notes.trim() } : {}) }, {
              onSuccess: () => {
                setYear(Number(date.slice(0, 4)));
                setSubmitted(true);
                setDate(easternToday());
                setDays("");
                setNotes("");
              },
            });
          }}>
            <div className="space-y-2">
              <Label htmlFor={`${requestId}-type`}>Leave type</Label>
              <select id={`${requestId}-type`} value={leaveType} onChange={event => { setLeaveType(event.target.value as LeaveType); requestLeave.reset(); setSubmitted(false); }}
                disabled={requestLeave.isPending} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" data-testid="select-request-leave-type">
                <option value="pto">PTO</option>
                <option value="sick">Sick leave</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${requestId}-date`}>Date</Label>
              <Input id={`${requestId}-date`} type="date" required value={date} onChange={event => setDate(event.target.value)} disabled={requestLeave.isPending} className="min-w-0 max-w-full" data-testid="input-request-leave-date" />
              <p className="text-xs text-muted-foreground">Calendar date in Eastern Time. Submit a separate request for each date.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${requestId}-days`}>Days</Label>
              <Input id={`${requestId}-days`} type="number" inputMode="decimal" min="0.25" max="1" step="0.25" required value={days} onChange={event => setDays(event.target.value)} disabled={requestLeave.isPending} aria-describedby={`${requestId}-days-help`} data-testid="input-request-leave-days" />
              <p id={`${requestId}-days-help`} className="text-xs text-muted-foreground">Enter 0.25–1 day in quarter-day steps. 1 day = 8 paid hours; 0.5 day = 4 paid hours.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${requestId}-notes`}>Notes (optional)</Label>
              <Textarea id={`${requestId}-notes`} value={notes} onChange={event => setNotes(event.target.value)} disabled={requestLeave.isPending} data-testid="input-request-leave-notes" />
            </div>
            {requestLeave.isError && <p role="alert" className="text-sm text-destructive">{requestLeave.error.message}</p>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={requestLeave.isPending}>Cancel</Button>
              <Button type="submit" disabled={requestLeave.isPending} data-testid="button-submit-leave">{requestLeave.isPending ? "Submitting request…" : "Request admin approval"}</Button>
            </div>
          </form>}
          <h2 className="border-t pt-4 text-sm font-semibold">Balances & history</h2>
          <p className="text-xs text-muted-foreground">PTO and sick leave are paid at straight time, separate from worked hours and overtime. Contact an administrator for changes.</p>
          <PtoYearSelect year={year} onChange={setYear} />
          {query.isLoading ? <Skeleton className="h-40 w-full" /> : query.isError ? (
            <div role="alert" className="space-y-2 text-sm"><p className="text-destructive">{query.error.message}</p><Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry leave history</Button></div>
          ) : (
            <>
              {(["pto", "sick"] as const).map(type => {
                const balance = (type === "pto" ? query.data?.balances : query.data?.sickBalances)?.find(b => b.userId === userId);
                return <section key={type} className="space-y-2"><h3 className="text-sm font-medium">{leaveLabel(type)}</h3>{balance ? <PtoBalanceSummary balance={balance} unit="days" /> : <p className="text-sm text-muted-foreground">No allowance set for {year}.</p>}</section>;
              })}
              <p className="text-xs text-muted-foreground">Calendar year in Eastern Time. No rollover. Pending requests reserve balance. Balances and history use 1 day = 8 paid hours.</p>
              <section className="space-y-2">
                <h3 className="text-sm font-medium">Leave history ({requests.length})</h3>
                {requests.length === 0 && <div className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">No leave recorded for {year}.</div>}
                {requests.map(request => (
                  <div key={request.id} className="rounded-md border p-3 space-y-2" data-testid={`pto-request-${request.id}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm"><p className="font-medium">{leaveLabel(request.leaveType)} · {ptoDate(request.date)}</p><p>{ptoDays(request.minutes, 5)} days</p></div>
                      <Badge variant={request.status === "approved" ? "default" : "secondary"} className="capitalize">{request.status}</Badge>
                    </div>
                    {request.notes && <p className="break-words text-xs text-muted-foreground">{request.notes}</p>}
                    {request.reviewNote && <p className="break-words text-xs">Review: {request.reviewNote}</p>}
                  </div>
                ))}
              </section>
            </>
          )}
        </DialogContent>
    </Dialog>
  );
}
