import { useId, useState } from "react";
import { format, parseISO } from "date-fns";
import { CalendarCheck, CheckCircle2, HeartPulse, MessageCircle, Sun, X } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { earliestPtoDate, LEAVE_DAY_MINUTES } from "@shared/timeclock/leave";
import {
  easternToday, leaveLabel, ptoDate, ptoDays, usePto, useRequestLeave,
  type LeaveType, type PtoBalance, type PtoRequest,
} from "@/pages/timeclock-app/hooks/use-pto";

const dayCount = (minutes: number) => `${ptoDays(minutes, 5)} ${minutes === LEAVE_DAY_MINUTES ? "day" : "days"}`;
const dateKey = (date: Date) => format(date, "yyyy-MM-dd");
const active = (request: PtoRequest) => request.status === "approved" || request.status === "pending";

function Balance({ type, balance }: { type: LeaveType; balance?: PtoBalance }) {
  const remaining = balance?.remainingMinutes ?? 0;
  const total = balance?.allowedMinutes ?? 0;
  const Icon = type === "pto" ? Sun : HeartPulse;
  return (
    <section className="min-w-0 flex-1" data-testid={`balance-${type}`}>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <Icon className={`size-[18px] ${type === "pto" ? "text-brand" : "text-ok"}`} aria-hidden />
        {leaveLabel(type)}
      </h3>
      <p className="mt-2 text-[13px] leading-5 text-ink-muted">
        <strong className="text-[32px] font-semibold leading-9 tracking-tight tabular-nums text-ink">{ptoDays(remaining, 5)}</strong>{" "}
        {remaining === LEAVE_DAY_MINUTES ? "day" : "days"} left
      </p>
      <div className="my-2 h-1.5 overflow-hidden rounded-full bg-ink/10" aria-hidden>
        <div className={`h-full rounded-full ${type === "pto" ? "bg-brand" : "bg-ok"}`}
          style={{ width: total ? `${Math.max(0, remaining / total) * 100}%` : 0 }} />
      </div>
      <p className="text-xs leading-[18px] text-ink-muted">{dayCount(total)} total</p>
      {!!balance?.pendingMinutes && <p className="text-xs leading-[18px] text-warn">{dayCount(balance.pendingMinutes)} pending</p>}
    </section>
  );
}

const statusColor = {
  approved: "bg-ok-soft text-ok", pending: "bg-warn-soft text-warn",
  cancelled: "bg-surface-sunk text-ink-muted", rejected: "bg-destructive/10 text-destructive",
};

function LeaveList({ title, records }: { title: string; records: PtoRequest[] }) {
  return (
    <section>
      <h3 className="mb-1 text-[15px] font-semibold">{title}</h3>
      <ul className="divide-y divide-line">
        {records.map(record => (
          <li key={record.id} className="flex items-start gap-3 py-2.5" data-testid={`pto-request-${record.id}`}>
            <time dateTime={record.date} className="grid w-11 shrink-0 justify-items-center rounded-lg bg-surface-sunk py-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{format(parseISO(record.date), "MMM")}</span>
              <span className="text-base font-semibold leading-5">{Number(record.date.slice(8))}</span>
              {!record.date.startsWith(easternToday().slice(0, 4)) && <span className="text-[10px] text-ink-muted">{record.date.slice(0, 4)}</span>}
            </time>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <p className="text-sm font-medium">{leaveLabel(record.leaveType)}</p>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${statusColor[record.status]}`}>{record.status}</span>
              </div>
              <p className="text-xs leading-5 text-ink-muted">{format(parseISO(record.date), "EEEE")} · {dayCount(record.minutes)}</p>
              {record.notes && <p className="mt-1 text-[13px] text-ink-muted">{record.notes}</p>}
              {record.reviewNote && <p className="mt-1 text-[13px]">Review: {record.reviewNote}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RequestDays({ today, balances, records, pending, onSubmit, error }: {
  today: string; balances: Record<number, PtoBalance | undefined>; records: PtoRequest[];
  pending: boolean; onSubmit: (dates: string[], notes: string) => void; error?: string;
}) {
  const earliest = earliestPtoDate(today);
  const [month, setMonth] = useState(() => parseISO(earliest));
  const [dates, setDates] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const notesId = useId();
  const year = month.getFullYear();
  const available = (y: number) => Math.floor((balances[y]?.remainingMinutes ?? 0) / LEAVE_DAY_MINUTES);
  const selectedByYear = new Map<number, number>();
  for (const key of dates) {
    const y = Number(key.slice(0, 4));
    selectedByYear.set(y, (selectedByYear.get(y) ?? 0) + 1);
  }
  const count = (y: number) => selectedByYear.get(y) ?? 0;
  const taken = new Set(records.filter(active).map(r => r.date));
  const invalid = dates.some(key => key < earliest || taken.has(key) || count(Number(key.slice(0, 4))) > available(Number(key.slice(0, 4))));
  return (
    <form className="grid gap-3" onSubmit={event => {
      event.preventDefault();
      if (!pending && dates.length && !invalid) onSubmit(dates, notes.trim());
    }}>
      <div className="rounded-xl bg-surface-sunk p-2">
        <Calendar mode="multiple" className="p-0" month={month} onMonthChange={setMonth}
          startMonth={parseISO(earliest)} endMonth={new Date(Number(today.slice(0, 4)) + 1, 11, 1)}
          showOutsideDays={false} today={parseISO(today)} selected={dates.map(key => parseISO(key))}
          disabled={day => pending || dateKey(day) < earliest || taken.has(dateKey(day)) ||
            (!dates.includes(dateKey(day)) && (count(year) >= available(year) || dates.length >= 366))}
          onSelect={days => setDates((days ?? []).map(dateKey).sort())}
          classNames={{
            month: "w-full space-y-1", month_caption: "h-10 flex items-center justify-center",
            nav: "absolute inset-x-0 top-0 flex justify-between pointer-events-none",
            button_previous: "grid size-10 place-items-center text-brand aria-disabled:opacity-30 pointer-events-auto",
            button_next: "grid size-10 place-items-center text-brand aria-disabled:opacity-30 pointer-events-auto",
            weekdays: "grid grid-cols-7", weekday: "text-xs font-medium text-ink-muted py-1",
            week: "grid grid-cols-7", day: "p-0 text-center",
            day_button: "w-full h-10 rounded-lg text-sm font-medium tabular-nums hover:enabled:underline focus-visible:ring-2 focus-visible:ring-brand",
            selected: "[&>button]:bg-primary [&>button]:text-primary-foreground",
            disabled: "text-ink-muted opacity-40", today: "",
          }} />
        <p className="mt-1 text-center text-xs leading-5 text-ink-muted" aria-live="polite">
          {available(year) > 0 ? `${count(year)} of ${available(year)} available days selected for ${year}` : `No full PTO days available for ${year}. Talk to Ben.`}
        </p>
      </div>
      {dates.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {dates.map(key => (
            <button type="button" className="flex items-center gap-1 rounded-lg bg-brand-soft px-2.5 py-2 text-xs font-medium text-brand-ink"
              key={key} disabled={pending} aria-label={`Remove ${ptoDate(key)}`} onClick={() => setDates(dates.filter(k => k !== key))}>
              {format(parseISO(key), "EEE, MMM d")} <X className="size-3.5" />
            </button>
          ))}
        </div>
      )}
      <div>
        <label htmlFor={notesId} className="text-[13px] font-medium">Note for Ben <span className="font-normal text-ink-muted">(optional)</span></label>
        <Textarea id={notesId} rows={2} maxLength={1000} className="mt-1 min-h-12 resize-none" value={notes} disabled={pending}
          onChange={event => setNotes(event.target.value)} data-testid="input-request-leave-notes" />
      </div>
      <p className="flex gap-2 text-[13px] leading-[18px] text-ink-muted">
        <MessageCircle className="mt-0.5 size-4 shrink-0 text-brand" />
        Please talk to Ben after submitting. Your days are reserved now and paid once approved.
      </p>
      {(invalid || error) && <p role="alert" className="text-sm text-destructive">{invalid ? "Your availability changed. Check the selected dates." : error}</p>}
      <Button type="submit" className="min-h-11" data-testid="button-submit-leave" disabled={pending || !dates.length || invalid}>
        {pending ? "Sending…" : dates.length ? `Request ${dayCount(dates.length * LEAVE_DAY_MINUTES)}` : "Select PTO days"}
      </Button>
    </form>
  );
}

export function PtoDialog({ userId, canRequestLeave = false, isAdmin = false, open, onOpenChange }: {
  userId: string; canRequestLeave?: boolean; isAdmin?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const today = easternToday();
  const year = Number(today.slice(0, 4));
  const [view, setView] = useState<LeaveType | "overview">("overview");
  const [message, setMessage] = useState("");
  const request = useRequestLeave();
  const current = usePto(year);
  const next = usePto(year + 1, canRequestLeave);
  const pto = current.data?.balances?.find(b => b.userId === userId);
  const sick = current.data?.sickBalances?.find(b => b.userId === userId);
  const records = [...(current.data?.requests ?? []), ...(next.data?.requests ?? [])].filter(r => r.userId === userId);
  const upcoming = records.filter(r => active(r) && r.date > today).sort((a, b) => a.date.localeCompare(b.date));
  const history = records.filter(r => !active(r) || r.date <= today).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const booked = records.find(r => r.date === today && active(r));
  const canReport = !booked && (sick?.remainingMinutes ?? 0) >= LEAVE_DAY_MINUTES;
  const changeView = (v: typeof view, notice = "") => {
    request.reset();
    setView(v);
    setMessage(notice);
  };

  return (
    <Dialog open={open} onOpenChange={value => { if (!request.isPending) onOpenChange(value); }}>
      <DialogContent className="max-w-md gap-4 p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-[21px] leading-7">
            {view === "overview" ? "Time off" : view === "pto" ? "Request PTO" : "Report a sick day"}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {view === "overview" && `${year} balances · 8 paid hours per day`}
            {view === "pto" && `Give 14 days’ notice. Select workdays from ${ptoDate(earliestPtoDate(today))} onward. Each pays 8 hours.`}
            {view === "sick" && `Today · ${ptoDate(today)} · Eastern time`}
          </DialogDescription>
        </DialogHeader>
        {current.isLoading ? <Skeleton className="h-40 w-full" /> : current.isError ? (
          <div role="alert" className="space-y-2 text-sm"><p className="text-destructive">{current.error.message}</p>
            <Button size="sm" variant="outline" onClick={() => { current.refetch(); if (next.isError) next.refetch(); }}>Retry leave history</Button></div>
        ) : view === "overview" ? (
          <>
            {message && <p role="status" className="flex items-start gap-2 rounded-lg bg-ok-soft p-3 text-sm text-ok">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" />{message}
            </p>}
            <div className="flex gap-3 rounded-xl bg-surface-sunk p-3 sm:gap-5 sm:p-4">
              <Balance type="pto" balance={pto} />
              <div className="w-px bg-line" />
              <Balance type="sick" balance={sick} />
            </div>
            {canRequestLeave && (
              <div className="grid gap-2">
                <div className="grid grid-cols-2 gap-2">
                  <Button className="min-h-11 px-1 text-[13px]" data-testid="button-request-pto" onClick={() => changeView("pto")}>Request PTO</Button>
                  <Button className="min-h-11 px-1 text-[13px]" variant="secondary" data-testid="button-sick-today" disabled={!canReport}
                    onClick={() => changeView("sick")}>Sick today</Button>
                </div>
                {booked ? <p className="text-xs text-ink-muted">{leaveLabel(booked.leaveType)} is {booked.status} for today.</p> :
                  !canReport && <p className="text-xs text-ink-muted">No full sick days left. Contact Ben if you’re sick today.</p>}
              </div>
            )}
            {isAdmin && <Button variant="secondary" asChild className="min-h-11">
              <Link href="/settings?section=leave">Manage team leave in Settings</Link>
            </Button>}
            {upcoming.length > 0 && <LeaveList title="Upcoming" records={upcoming} />}
            {history.length > 0 && <LeaveList title="Leave history" records={history} />}
            {!upcoming.length && !history.length && (
              <section className="flex items-center gap-3 border-t border-line pt-4 text-sm text-ink-muted">
                <CalendarCheck className="size-5" /> No time off recorded this year.
              </section>
            )}
            <p className="border-t border-line pt-3 text-xs leading-[18px] text-ink-muted">
              Full days only. Pending requests count against your balance. Unused days expire December 31.
            </p>
          </>
        ) : (
          <>
            {view === "pto" ? next.isLoading ? <Skeleton className="h-64" /> : (
              <RequestDays today={today} balances={{ [year]: pto, [year + 1]: next.data?.balances?.find(b => b.userId === userId) }}
                records={records} pending={request.isPending} error={request.error?.message}
                onSubmit={(dates, notes) => request.mutate({ leaveType: "pto", dates, ...(notes && { notes }) }, {
                  onSuccess: () => changeView("overview", "PTO sent for review. Please talk to Ben about your dates."),
                })} />
            ) : (
              <>
                <div className="flex items-center gap-3 rounded-xl bg-surface-sunk p-4">
                  <HeartPulse className="size-6 text-ok" aria-hidden />
                  <div><p className="text-base font-semibold">1 sick day · 8 paid hours</p>
                    <p className="text-[13px] text-ink-muted">{dayCount((sick?.remainingMinutes ?? 0) - LEAVE_DAY_MINUTES)} left after today</p>
                  </div>
                </div>
                <p className="text-sm leading-5">This goes straight to your timesheet and Ben’s Time Clock calendar. It counts as a full sick day even if you come in later.</p>
                {request.isError && <p role="alert" className="text-sm text-destructive">{request.error.message}</p>}
                <Button className="min-h-11" disabled={request.isPending || !canReport} data-testid="button-confirm-sick"
                  onClick={() => request.mutate({ leaveType: "sick", date: today }, {
                    onSuccess: () => changeView("overview", "Sick day recorded. Your timesheet includes 8 paid hours for today."),
                  })}>{request.isPending ? "Recording…" : "Confirm sick day"}</Button>
              </>
            )}
            <Button size="sm" variant="ghost" className="-mt-2 min-h-10" disabled={request.isPending} onClick={() => changeView("overview")}>Back to balances</Button>
          </>
        )}
        {!current.isError && view !== "sick" && next.isError && <div role="alert" className="text-xs text-ink-muted">
          Couldn’t load {year + 1} leave. <button className="text-brand underline" onClick={() => next.refetch()}>Try again</button>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
