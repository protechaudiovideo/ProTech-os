import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CalendarDays, ChevronDown, ChevronRight, RefreshCw, Settings2 } from "lucide-react";
import type { LedgerEntry, PayDashboard, PayPeriod, PayRun } from "@shared/timeclock/pay-run";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { EmptyState, PageHeader, Segmented, StatusBadge, type StatusTone } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { fieldLabelClass, nativeSelectClass } from "@/components/ui/kit-styles";
import { Skeleton } from "@/components/ui/skeleton";
import { timeclockFetch } from "../../lib/queryClient";
import {
  ConfirmationDialog, Handoff, ReviewDialog, dateLabel, hoursLabel, money, payPath,
  periodLabel, providerName, settingsPath,
} from "../../components/pay-run-actions";

type View = "upcoming" | "ledger";
type Status = PayRun["state"] | LedgerEntry["status"];
const labels: Record<Status, [string, StatusTone]> = {
  open: ["In progress", "info"], ready: ["Ready", "info"], approved: ["Approved", "warn"],
  blocked: ["Needs review", "warn"], changed: ["Changed", "danger"], recorded: ["Recorded", "neutral"],
  submitted: ["Submitted", "info"], paid: ["Paid", "ok"], failed: ["Failed", "danger"],
  unverified: ["Unverified", "warn"], adjustment: ["Adjustment", "neutral"],
};

function StatusTag({ status }: { status: Status }) {
  const [label, tone] = labels[status];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

function periods<T extends PayPeriod>(records: T[]) {
  const groups = new Map<string, T[]>();
  for (const entry of records) {
    const key = entry.start + "/" + entry.end;
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return Array.from(groups.entries()).sort(([, a], [, b]) =>
    b[0].end.localeCompare(a[0].end) || b[0].start.localeCompare(a[0].start));
}

function RunRow({ run, today, openLedger }: {
  run: PayRun; today: string; openLedger: () => void;
}) {
  const [open, setOpen] = useState(false);
  const profile = run.profile;
  const key = run.userId + "-" + run.start;
  const recorded = run.state === "approved" || run.state === "recorded" || run.state === "changed";
  return (
    <li data-testid={"pay-run-" + key}>
      <button type="button" className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-3 text-left transition-colors hover:bg-surface-sunk/60 focus-visible:outline-offset-[-2px] sm:gap-4 sm:px-5"
        data-testid={"review-pay-" + key} onClick={() => recorded ? openLedger() : setOpen(true)}>
        <span className="min-w-0 space-y-1">
          <span className="block text-[15px] font-semibold [overflow-wrap:anywhere]">{run.name}</span>
          <span className="block text-xs text-ink-muted">
            {profile ? providerName[profile.provider] + " · " + profile.frequency + " · " + profile.basis : "Set up pay in Settings"}
          </span>
          <span className="block text-xs text-ink-muted tabular-nums sm:text-[13px]">{hoursLabel(run)}</span>
          {run.state === "changed" ? (
            <span className="block text-xs font-medium text-danger">Changed since approval. Check the ledger.</span>
          ) : run.issues.length > 0 && <span className="block text-xs font-medium text-warn">
            {run.issues[0]}{run.issues.length > 1 && " +" + (run.issues.length - 1)}
          </span>}
        </span>
        <span className="flex flex-col items-end gap-1.5">
          <span className="text-[15px] font-semibold tabular-nums">{profile ? money(run.grossCents) : "—"}</span>
          <StatusTag status={run.state} />
        </span>
        <ChevronRight className="size-4 text-ink-muted" />
      </button>
      {open && <ReviewDialog run={run} today={today} close={() => setOpen(false)} approved={openLedger} />}
    </li>
  );
}

function LedgerRow({ entry, today, expanded }: { entry: LedgerEntry; today: string; expanded: boolean }) {
  const [adding, setAdding] = useState(false);
  const summary = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded) summary.current?.scrollIntoView({ block: "center" });
  }, [expanded]);
  const paid = entry.status === "paid";
  const adjustment = entry.status === "adjustment";
  const approved = entry.status === "approved";
  return (
    <li data-testid={"ledger-" + entry.id}>
      <details className="group" open={expanded || undefined}>
        <summary ref={summary} className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-3 hover:bg-surface-sunk/60 sm:gap-4 sm:px-5 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 space-y-1">
            <span className="block text-[15px] font-semibold [overflow-wrap:anywhere]">{entry.name}</span>
            <span className="block text-xs text-ink-muted">{providerName[entry.provider]}
              {entry.payDate && " · " + dateLabel(entry.payDate)}
              {entry.legacy && " · Legacy"}{entry.archived && " · Archived"}
            </span>
            {entry.status === "changed" && <span className="block text-xs text-danger">Reconcile with Grok before making changes.</span>}
            {entry.status === "unverified" && <span className="block text-xs text-warn">Check the provider for proof of payment.</span>}
            {approved && <span className="block text-xs text-warn">Payment unconfirmed</span>}
          </span>
          <span className="flex flex-col items-end gap-1">
            <span className="text-[15px] font-semibold tabular-nums">{money(entry.grossCents)}</span>
            <StatusTag status={entry.status} />
          </span>
          <ChevronDown className="size-4 text-ink-muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-3 px-3 pb-4 text-[13px] [overflow-wrap:anywhere] sm:px-5">
          <dl className="grid grid-cols-3 gap-2 rounded-lg bg-surface-sunk p-3 tabular-nums">
            {([["Gross", entry.grossCents], ["Deductions", entry.deductionsCents], ["Net", entry.netCents]] as const).map(([label, value]) => (
              <div key={label}><dt className="text-xs text-ink-muted">{label}</dt><dd className="font-semibold">{money(value)}</dd></div>
            ))}
          </dl>
          {!adjustment && <p>{hoursLabel(entry)}</p>}
          {entry.approvedAt && <p>Approved {dateLabel(getPayrollDateKey(entry.approvedAt))}</p>}
          {entry.reference && <p>Provider reference · <span className="select-all font-medium">{entry.reference}</span></p>}
          {entry.parentId && <p>Original record · {entry.parentId}</p>}
          {entry.note && <p className="whitespace-pre-wrap text-ink-muted">{entry.note}</p>}
          {approved && entry.handoff && !entry.archived && <Handoff text={entry.handoff} approved />}
          {!entry.archived && !adjustment && (
            <Button size="sm" variant="secondary" className="min-h-10" data-testid={"confirm-pay-" + entry.id} onClick={() => setAdding(true)}>
              {paid ? "Record adjustment" : "Add provider confirmation"}
            </Button>
          )}
        </div>
      </details>
      {adding && !entry.archived && <ConfirmationDialog entry={entry} today={today} close={() => setAdding(false)} />}
    </li>
  );
}

export default function AdminPaychecks() {
  const [view, setView] = useState<View>("upcoming");
  const [worker, setWorker] = useState("");
  const [date, setDate] = useState("");
  const [focus, setFocus] = useState("");
  const ledger = view === "ledger";
  const query = useQuery<PayDashboard>({
    queryKey: [payPath, date],
    queryFn: async ({ signal }) => {
      const response = await timeclockFetch(payPath + (date ? "?date=" + encodeURIComponent(date) : ""), { cache: "no-store", signal });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.runs) || !Array.isArray(data?.ledger)) {
        throw new Error(data?.message || "Couldn’t load payroll. Check your connection and try again.");
      }
      return data;
    },
    gcTime: 0, staleTime: 0, refetchOnWindowFocus: true, retry: false,
  });

  const today = query.data?.today ?? getPayrollDateKey(new Date());
  const employees = new Map<string, string>();
  const history = query.data?.ledger ?? [];
  const archived = new Set(history.filter(row => row.archived).map(row => row.userId));
  const upcoming = query.data?.runs.filter(run => !archived.has(run.userId)) ?? [];
  for (const row of history) {
    if (!archived.has(row.userId)) employees.set(row.userId, row.name);
  }
  for (const row of upcoming) employees.set(row.userId, row.name);
  // A refresh can archive the selected worker while this page is open.
  const selectionArchived = archived.has(worker);
  useEffect(() => {
    if (selectionArchived) { setWorker(""); setFocus(""); }
  }, [selectionArchived]);
  const matches = (item: PayPeriod & { userId: string }) =>
    (!worker || worker === item.userId) && (!date || (item.start <= date && item.end >= date));
  const runs = upcoming.filter(matches);
  const entries = history.filter(matches);
  const ready = runs.filter(run => run.state === "ready");
  const unresolved = entries.filter(e => !["paid", "adjustment"].includes(e.status));
  const filtered = !!date || !!worker;
  const reset = () => { setDate(""); setWorker(""); setFocus(""); };
  const openLedger = (run: PayRun) => {
    setFocus(run.userId + "/" + run.start);
    setView("ledger");
  };
  return (
    <div className="mx-auto max-w-5xl space-y-4 px-3 pt-3 pb-12 sm:px-5 md:p-6" data-testid="paychecks-page">
      <PageHeader title="Paychecks" className="mb-3"
        actions={<>
          <Button size="icon" variant="ghost" onClick={() => void query.refetch()} disabled={query.isFetching} aria-label="Refresh paychecks">
            <RefreshCw className={query.isFetching ? "animate-spin" : ""} />
          </Button>
          <Button asChild size="sm" variant="outline" className="min-h-9">
            <Link href={settingsPath(employees.has(worker) ? worker : "")} data-testid="link-pay-settings">
              <Settings2 /><span className="max-sm:sr-only">Pay settings</span>
            </Link>
          </Button>
        </>}
      />
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <Segmented<View> aria-label="Paychecks" value={view} className="shrink-0"
          options={[{ value: "upcoming", label: "Upcoming", testId: "tab-upcoming" }, { value: "ledger", label: "Ledger", testId: "tab-ledger" }]}
          onChange={next => { setView(next); setFocus(""); }} />
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 md:w-[24rem]">
          <label className={fieldLabelClass + " text-xs font-medium text-ink-muted"}>Employee
            <select className={nativeSelectClass + " w-full truncate text-ink"} value={worker}
              data-testid="filter-pay-worker" onChange={e => { setWorker(e.target.value); setFocus(""); }}>
              <option value="">All employees</option>
              {worker && !selectionArchived && !employees.has(worker) && <option value={worker}>Selected employee</option>}
              {[...employees].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className={fieldLabelClass + " text-xs font-medium text-ink-muted"}>Date in period
            <Input type="date" min="2000-01-01" max={today} value={date} data-testid="filter-pay-date"
              className="px-2 text-ink" onChange={e => {
                if (e.target.validity.valid) { setDate(e.target.value); setFocus(""); }
              }} />
          </label>
        </div>
      </div>
      {query.isLoading ? <Skeleton className="h-40" /> : query.isError ? (
        <Card className="flex flex-wrap items-center justify-between gap-2 p-4">
          <p role="alert" className="text-sm text-danger">{query.error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Try again</Button>
          {filtered && <Button size="sm" variant="ghost" onClick={reset}>Clear filters</Button>}
        </Card>
      ) : (ledger ? entries : runs).length === 0 ? (
        <Card><EmptyState title={filtered ? "No matching pay periods" : ledger ? "No ledger entries yet" : "No upcoming paychecks"}
          description={filtered ? "Try another employee or a date inside the pay period." : ledger
            ? "Approved paychecks and provider confirmations will appear here." : "Set up each employee’s pay schedule in Settings."}
          onClearFilter={filtered ? reset : undefined} /></Card>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 text-[13px] text-ink-muted" aria-live="polite">
            <p>{ledger
              ? unresolved.length + " awaiting confirmation or review"
              : ready.length + " ready for review · " + money(ready.reduce((sum, run) => sum + run.grossCents, 0)) + " gross"}
            </p>
            {filtered && <Button variant="link" size="inline" className="shrink-0" type="button" onClick={reset}>Clear filters</Button>}
          </div>
          {ledger ? periods(entries).map(([key, group]) => (
            <section className="space-y-2" key={key}>
              <h2 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-ink-muted" />{periodLabel(group[0])}</h2>
              <Card><ul className="divide-y divide-line" data-glass-off="">
                {group.map(entry => (
                  <LedgerRow key={entry.id + entry.status} entry={entry} today={today}
                    expanded={!entry.parentId && focus === entry.userId + "/" + entry.start} />
                ))}
              </ul></Card>
            </section>
          )) : periods(runs).map(([key, group]) => {
            const period = group[0];
            const open = period.end >= today;
            return (
              <section className="space-y-2" key={key}>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <h2 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-ink-muted" />{periodLabel(period)}</h2>
                  <p className="text-xs text-ink-muted">{open ? "Estimated gross" : "Closed · Gross pay"}</p>
                </div>
                <Card><ul className="divide-y divide-line" data-glass-off="">
                  {group.map(run => <RunRow key={run.userId + run.version + run.state} run={run} today={today}
                    openLedger={() => openLedger(run)} />)}
                </ul></Card>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
