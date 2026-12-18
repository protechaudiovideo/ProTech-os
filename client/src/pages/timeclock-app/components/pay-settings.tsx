import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, ChevronDown, History } from "lucide-react";
import { payProfileSchema, payRates, type PayProfile, type PaySettings, type WorkerPay } from "@shared/timeclock/pay-run";
import { getAnchoredPayrollPeriod, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { EditIcon } from "@/components/ds/edit-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fieldClass } from "@/components/ui/kit-styles";
import { useToast } from "@/hooks/use-toast";
import { timeclockFetch } from "../lib/queryClient";

const path = "/api/admin/pay-settings";
const frequencies = { weekly: "Weekly", biweekly: "Biweekly", monthly: "Monthly" };
const salaryUnits = { year: "Year", month: "Month", biweekly: "Two weeks", week: "Week" };
const providers = { quickbooks: "QuickBooks", wise: "Wise" };
const classifications = { w2: "W-2", "1099": "1099" };
const schedules = { "full-time": "Full time", "part-time": "Part time" };
const maxAmount = 10_000_000;
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const displayDate = (key: string) => date.format(new Date(key));
const usd = (cents: number) => money.format(cents / 100);
const dollars = (cents?: number | null) => cents == null ? "" : (cents / 100).toFixed(2);
const cents = (input: string) => /^\d+(\.\d{1,2})?$/.test(input) ? Math.round(Number(input) * 100) : 0;

function rate(profile: PayProfile) {
  return usd(profile.amountCents) + (profile.unit === "hour" ? "/hr" : " per " + salaryUnits[profile.unit].toLowerCase());
}

async function payrollRequest(url: string, options: RequestInit) {
  const response = await timeclockFetch(url, { ...options, cache: "no-store" });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message || "Couldn’t access pay settings. Try again.");
  return data;
}

function Choice<T extends string>({ id, label, options, value, change }: {
  id: string; label: string; options: Record<T, string>; value?: T; change: (value: T) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <select id={id} data-testid={id} required value={value ?? ""} onChange={e => change(e.target.value as T)}
        className={fieldClass + " h-10 w-full min-w-0 bg-surface px-2 dark:[color-scheme:dark]"}>
        <option value="" disabled>Choose…</option>
        {Object.entries<string>(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
  );
}

function MoneyField({ id, label, value, change, maximum }: {
  id: string; label: string; value: string; change: (value: string) => void; maximum: number;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
        <Input id={id} data-testid={id} type="number" inputMode="decimal" required min="0.01" max={maximum} step="0.01" placeholder="0.00"
          className="h-10 pl-7 tabular-nums" value={value} onChange={e => change(e.target.value)} />
      </div>
    </div>
  );
}

function ProfileHistory({ profiles, today }: { profiles: PayProfile[]; today: string }) {
  return (
    <details className="group rounded-lg bg-surface-sunk px-3 text-sm">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium">
        <History className="size-4" />Pay history ({profiles.length})
        <ChevronDown className="ml-auto size-4 text-muted-foreground group-open:rotate-180" />
      </summary>
      <ol className="divide-y divide-line">
        {profiles.map(p => (
          <li key={p.effective} className="space-y-1 py-2 text-xs text-muted-foreground">
            <p className="flex flex-wrap justify-between gap-x-2 font-semibold text-foreground">
              <span>{p.effective > today && "Scheduled · "}{displayDate(p.effective)}</span><span>{rate(p)}</span>
            </p>
            <p>{classifications[p.classification]} · {schedules[p.schedule]} · {frequencies[p.frequency]} · {providers[p.provider]}</p>
            <p>{p.overtimeRateCents == null ? "No overtime" : `Overtime ${usd(p.overtimeRateCents)}/hr`}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

function dateIssue(profile: Partial<PayProfile>, previous: PayProfile | undefined, today: string) {
  const { effective, frequency, provider } = profile;
  if (!effective || !frequency) return;
  const start = new Date(effective);
  if (!Number.isFinite(+start) || effective < "2000-01-01" || effective > "2100-12-31") return "Choose a valid pay period start.";
  if (previous) {
    if (effective < previous.effective) return "Choose the latest effective date or a later pay period.";
    const days = (+start - +new Date(previous.effective)) / 86400000;
    if (previous.frequency === "monthly" ? start.getUTCDate() !== 1 : days % (previous.frequency === "weekly" ? 7 : 14)) {
      return `Choose a full period start on the existing ${frequencies[previous.frequency].toLowerCase()} schedule.`;
    }
  }
  const cutoff = new Date(start);
  if (frequency === "monthly") cutoff.setUTCMonth(cutoff.getUTCMonth() + 2, 1);
  else cutoff.setUTCDate(cutoff.getUTCDate() + (frequency === "weekly" ? 14 : 28));
  if (+cutoff <= +new Date(today) || +start > +new Date(today) + 366 * 86400000)
    return "Start with the last completed pay period, this period or a future one within a year.";
  if (frequency === "monthly" && start.getUTCDate() !== 1) return "Monthly pay starts on the first of the month.";
  if (frequency === "weekly" && start.getUTCDay() !== 0) return "Weekly pay starts on Sunday.";
  if (frequency === "biweekly" && provider === "quickbooks") {
    const period = getAnchoredPayrollPeriod(new Date(effective + "T12:00:00Z"));
    if (getPayrollDateKey(period.start) !== effective) return `Choose a QuickBooks period start such as ${displayDate(getPayrollDateKey(period.start))}.`;
  }
}

function PayEditor({ worker, today, close }: { worker: WorkerPay; today: string; close: () => void }) {
  const client = useQueryClient();
  const { toast } = useToast();
  // Pin the exact version used to populate the form, even if a refetch runs while editing.
  const [original] = useState(worker);
  const latest = original.profiles[0];
  const initial = latest ?? original.suggestion ?? {};
  const [details, setDetails] = useState<Partial<PayProfile>>(initial);
  const [amount, setAmount] = useState(dollars(initial.amountCents));
  const [eligible, setEligible] = useState<"yes" | "no">(initial.overtimeRateCents === null ? "no" : "yes");
  const unit = details.basis === "hourly" ? "hour" : details.unit;
  const amountCents = cents(amount);
  const validAmount = amountCents > 0 && amountCents <= maxAmount * 100;
  const rates = unit && validAmount ? payRates(amountCents, unit) : undefined;
  const overtimeRateCents = eligible === "yes" ? rates?.overtimeRateCents : null;
  const rateIssue = amount && !validAmount ? "Enter a positive USD amount up to $10,000,000 with at most two decimal places."
    : rates && !rates.hourlyRateCents ? "Enter a salary equivalent to at least $0.01 per hour."
    : undefined;
  const [error, setError] = useState("");
  const change = (fields: Partial<PayProfile>) => setDetails(old => ({ ...old, ...fields }));
  const save = useMutation({
    retry: false, gcTime: 0,
    mutationFn: (profile: PayProfile) => payrollRequest(path + "/" + encodeURIComponent(original.userId), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, version: original.version }),
    }),
    onError: () => client.invalidateQueries({ queryKey: [path] }),
    onSuccess: async () => {
      await Promise.all([path, "/api/admin/pay-runs"].map(key => client.invalidateQueries({ queryKey: [key] })));
      close();
      toast({ title: "Pay settings saved", description: original.name });
    },
  });
  const stale = original.version !== worker.version && !save.isPending;
  const problem = rateIssue ?? dateIssue(details, latest, today);
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) close(); }}>
      <DialogContent data-glass-off="" className="tc-datetime-fields max-h-[92dvh] max-w-lg grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-4 sm:p-5"
        onOpenAutoFocus={event => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{original.name}</DialogTitle>
          <DialogDescription>Saving these settings won’t send a payment or contact Grok.</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-col gap-3" onChange={() => { setError(""); if (save.isError) save.reset(); }}
          onSubmit={event => {
            event.preventDefault();
            if (save.isPending || problem || stale) return;
            const profile = payProfileSchema.safeParse({ ...details, unit, amountCents, overtimeRateCents });
            if (!profile.success) { setError("Complete all required pay settings before saving."); return; }
            save.mutate(profile.data);
          }}>
          <fieldset disabled={save.isPending} className="min-h-0 min-w-0 space-y-4 overflow-y-auto overscroll-contain px-1 pb-1">
            {original.profiles.length > 0 && <ProfileHistory profiles={original.profiles} today={today} />}
            {!latest && original.suggestion && <p className="text-xs text-muted-foreground">Review the suggested values before saving this first pay schedule.</p>}
            <div className="grid min-w-0 gap-3 min-[370px]:grid-cols-2">
              <Choice id="pay-basis" label="Pay type" options={{ hourly: "Hourly", salary: "Salary" }} value={details.basis}
                change={basis => { setAmount(""); change({ basis, unit: basis === "hourly" ? "hour" : undefined }); }} />
              {details.basis === "salary" && <Choice id="pay-unit" label="Salary period" options={salaryUnits}
                value={details.unit === "hour" ? undefined : details.unit} change={unit => change({ unit })} />}
              {details.basis && <MoneyField id="pay-amount" label={details.basis === "salary" ? "Salary (USD)" : "Hourly rate (USD)"} value={amount} change={setAmount} maximum={maxAmount} />}
              <Choice id="pay-frequency" label="Pay frequency" options={frequencies} value={details.frequency} change={frequency => change({ frequency })} />
              <Choice id="pay-eligible" label="Overtime eligible" options={{ yes: "Yes", no: "No" }} value={eligible} change={setEligible} />
              {(details.basis === "salary" || (details.basis === "hourly" && eligible === "yes")) && (
                <div className="col-span-full space-y-1.5 rounded-lg bg-surface-sunk px-3 py-2.5 text-xs text-muted-foreground" aria-live="polite">
                  {details.basis === "salary" && (
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <label htmlFor="pay-equivalent">Hourly equivalent</label>
                      <output id="pay-equivalent" data-testid="pay-equivalent" className="text-sm font-semibold tabular-nums text-foreground">
                        {rates && !rateIssue ? usd(rates.hourlyRateCents) + "/hr" : "—"}
                      </output>
                    </div>
                  )}
                  {eligible === "yes" && (
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <label htmlFor="pay-overtime">Overtime (1.5×)</label>
                      <output id="pay-overtime" data-testid="pay-overtime" className="text-sm font-semibold tabular-nums text-foreground">
                        {rates && !rateIssue ? usd(rates.overtimeRateCents) + "/hr" : "—"}
                      </output>
                    </div>
                  )}
                  {details.basis === "salary" && <p>Based on 40 hours per week, 52 weeks per year.</p>}
                </div>
              )}
            </div>
            <div className="grid min-w-0 gap-3 border-t border-line pt-3 min-[370px]:grid-cols-2">
              <Choice id="pay-classification" label="Tax form" options={classifications} value={details.classification} change={classification => change({ classification })} />
              <Choice id="pay-schedule" label="Work schedule" options={schedules} value={details.schedule} change={schedule => change({ schedule })} />
              <Choice id="pay-provider" label="Grok destination" options={providers} value={details.provider} change={provider => change({ provider })} />
              <div className="min-w-0 space-y-1">
                <Label htmlFor="pay-effective">Effective date</Label>
                <Input required className="h-10 px-2 dark:[color-scheme:dark]" type="date" id="pay-effective" data-testid="pay-effective"
                  min={latest?.effective ?? "2000-01-01"} max="2100-12-31" value={details.effective ?? ""}
                  onChange={event => change({ effective: event.target.value })} aria-describedby="pay-start-help" aria-invalid={!!problem} />
              </div>
              <p id="pay-start-help" className="text-xs leading-4 text-muted-foreground min-[370px]:col-span-2">
                Use the first day of a full pay period in Eastern time. {latest && (details.effective === latest.effective
                  ? "Saving on this date updates that period’s settings. Choose a later start to keep the current rate." : "Earlier pay periods keep their previous settings.")}
              </p>
            </div>
          </fieldset>
          {(stale || problem || error || save.isError) && <p role="alert" className="text-sm text-destructive">
            {stale ? "These settings changed while you were editing. Close and reopen to review." : problem || error || save.error?.message}
          </p>}
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <Button type="button" variant="outline" className="flex-auto" disabled={save.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" className="flex-auto" data-testid="save-pay-settings" disabled={save.isPending || !!problem || stale}>
              {save.isPending ? "Saving…" : "Save settings"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PayRoster({ workerId }: { workerId: string | null }) {
  const [selected, select] = useState(workerId);
  const query = useQuery<PaySettings>({
    queryKey: [path], queryFn: ({ signal }) => payrollRequest(path, { signal }),
    staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
  });
  if (query.isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading pay settings…</p>;
  if (query.isError || !query.data || !Array.isArray(query.data.employees)) return <div role="alert" className="space-y-2 text-sm">
    <p>{query.error?.message || "Couldn’t load pay settings."}</p>
    <Button variant="outline" size="sm" onClick={() => query.refetch()}>Retry</Button>
  </div>;
  const { employees, today } = query.data;
  const editing = employees.find(w => w.userId === selected);
  return (
    <>
      {selected && !editing && <p role="alert" className="text-sm text-muted-foreground">This worker is no longer available for payroll.</p>}
      {employees.length === 0 && <p className="text-sm text-muted-foreground">No active workers available.</p>}
      <ul className="divide-y divide-line">
        {employees.map(worker => {
          const current = worker.profiles.find(p => p.effective <= today);
          const next = worker.profiles.findLast(p => p.effective > today);
          return (
            <li key={worker.userId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0" data-testid={`pay-worker-${worker.userId}`}>
              <div className="min-w-0 flex-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                <p className="text-sm font-semibold text-foreground">{worker.name}</p>
                {current ? <>
                  <p>{rate(current)} · {frequencies[current.frequency]} · {providers[current.provider]}</p>
                  <p>{classifications[current.classification]} · {schedules[current.schedule]} · {current.overtimeRateCents == null ? "No overtime" : `OT ${usd(current.overtimeRateCents)}/hr`}</p>
                </> : !next && <p>Not set up{worker.hourlyRate ? ` · Previous rate ${money.format(worker.hourlyRate)}/hr` : ""}</p>}
                {next && <p className="text-brand">From {displayDate(next.effective)} · {rate(next)} · {frequencies[next.frequency]} · {providers[next.provider]}</p>}
              </div>
              <Button type="button" variant="outline" size="sm" className="min-h-10 shrink-0 gap-1.5"
                aria-label={`${worker.profiles.length ? "Edit" : "Set up"} pay for ${worker.name}`}
                data-testid={`edit-pay-${worker.userId}`} onClick={() => select(worker.userId)}>
                <EditIcon />{worker.profiles.length ? "Edit" : "Set up"}
              </Button>
            </li>
          );
        })}
      </ul>
      {editing && <PayEditor key={editing.userId} worker={editing} today={today} close={() => select(null)} />}
    </>
  );
}

export function PaySettingsCard({ defaultOpen, workerId }: { defaultOpen: boolean; workerId: string | null }) {
  return (
    <Card data-testid="card-pay-settings">
      <Collapsible defaultOpen={defaultOpen}>
        <CollapsibleTrigger data-testid="toggle-pay-settings"
          className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left font-semibold tracking-tight hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
          <Banknote className="size-4 shrink-0" />Payroll
          <span className="ml-auto text-right text-xs font-medium tracking-normal text-muted-foreground">Rates & schedules</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent asChild>
          <CardContent className="space-y-3 px-4 sm:px-5">
            <PayRoster workerId={workerId} />
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
