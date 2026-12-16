import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { timeclockFetch } from "../lib/queryClient";
const formatDuration = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + " hr", minutes % 60 && minutes % 60 + " min"].filter(Boolean).join(" ") || "0 min";
};

type Employee = {
  id: string;
  name: string;
  regularMinutes: number;
  overtimeMinutes: number;
  days: { date: string; overtimeMinutes: number }[];
  issues: string[];
};

type Review = {
  wiseName?: string;
  grok?: { mode: "copy" | "webhook" | "blocked"; message: string; command?: string };
  start: string;
  end: string;
  closed: boolean;
  employees: Employee[];
  version: string;
  approved: boolean;
  approvedAt: string | null;
  syncStatus: "off" | "pending" | "sent" | "review" | "ready";
  blockers: string[];
};

const endpoint = "/api/admin/overtime-review";
const syncMessages = {
  off: "QuickBooks sync is off. Approval saves these hours in ProTech OS only.",
  ready: "QuickBooks is ready to receive approved overtime as time entries.",
  pending: "Overtime is waiting to sync with QuickBooks.",
  review: "Check the QuickBooks sync before entering hours manually.",
  sent: "Time entries sent to QuickBooks. Verify the hours in Run payroll.",
};

async function readReview(response: Response): Promise<Review> {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.version) throw new Error(data?.message || "Unable to retrieve overtime. Please refresh.");
  return data;
}

function EmployeeHours({ employee }: { employee: Employee }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const hours = (employee.overtimeMinutes / 60).toFixed(2);
  const days = employee.days.filter(day => day.overtimeMinutes > 0);

  async function copyHours() {
    try {
      await navigator.clipboard.writeText(hours);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  return (
    <li className="space-y-1 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{employee.name}</p>
          <p className="text-xs text-muted-foreground">{formatDuration(employee.regularMinutes)} regular</p>
        </div>
        <Button type="button" size="sm" variant="secondary" className="min-h-10 shrink-0 tabular-nums"
          onClick={copyHours} aria-label={`Copy ${hours} overtime hours for ${employee.name}`}>
          {copy === "copied" ? <Check /> : <Copy />}
          <span aria-live="polite">{copy === "copied" ? "Copied " : ""}{hours} OT</span>
        </Button>
      </div>
      {copy === "manual" && (
        <p role="status" className="text-xs">Select and copy OT hours manually <strong className="select-all">{hours}</strong></p>
      )}
      {days.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {days.map(day => `${day.date.slice(5).replace("-", "/")} · ${formatDuration(day.overtimeMinutes)}`).join("  /  ")}
        </p>
      )}
      {employee.issues.map((issue, i) => <p className="text-sm text-destructive" key={i}>{issue}</p>)}
    </li>
  );
}

function GrokbotCommand({ command }: { command: string }) {
  const details = useRef<HTMLDetailsElement>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command);
      setCopy("copied");
    } catch {
      if (details.current) details.current.open = true;
      setCopy("manual");
    }
  }

  return (
    <section className="min-w-0 space-y-2">
      <Button type="button" className="min-h-11 w-full whitespace-normal" onClick={copyCommand}>
        {copy === "copied" ? <Check /> : <Copy />}
        <span aria-live="polite">{copy === "copied" ? "Command copied" : "Copy Grokbot command"}</span>
      </Button>
      <p className="text-xs text-muted-foreground">Share only in your private Grokbot chat. Check the draft before submitting payroll.</p>
      {copy === "manual" && <p role="status">Select and copy the command below.</p>}
      <details ref={details} className="rounded-xl bg-muted px-3">
        <summary className="cursor-pointer py-3 font-medium">Review command</summary>
        <p className="select-text whitespace-pre-wrap pb-3 [overflow-wrap:anywhere]">{command}</p>
      </details>
    </section>
  );
}

function PeriodReview({ start }: { start: string }) {
  const client = useQueryClient();
  const key = [endpoint, start];
  const [confirmedVersion, setConfirmedVersion] = useState<string | null>(null);
  const review = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => readReview(await timeclockFetch(`${endpoint}?start=${encodeURIComponent(start)}`, { signal, cache: "no-store" })),
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const approval = useMutation({
    gcTime: 0,
    mutationFn: async (version: string) => readReview(await timeclockFetch(`${endpoint}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start, version }),
    })),
    retry: false,
    onSuccess: data => {
      setConfirmedVersion(null);
      client.setQueryData(key, data);
    },
  });

  const data = review.data;
  const mode = data?.grok?.mode;
  const issues = data?.employees.some(employee => employee.issues.length > 0);
  const refresh = () => {
    setConfirmedVersion(null);
    approval.reset();
    void review.refetch();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Review Overtime</DialogTitle>
        <DialogDescription>{start}{data && ` – ${data.end}`} · {data?.wiseName ? "QuickBooks overtime" : "All employees"}</DialogDescription>
      </DialogHeader>
      {review.isFetching ? <p role="status">Loading overtime…</p> : review.isError ? (
        <p role="alert" className="text-destructive">{review.error.message}</p>
      ) : data && (
        <div className="space-y-3 [overflow-wrap:anywhere]">
          <div role="status" className="space-y-1 rounded-xl bg-muted p-3 text-sm">
            <p className="font-semibold">
              {data.approved
                ? `Approved${data.approvedAt ? " · " + new Date(data.approvedAt).toLocaleString() : ""}`
                : data.closed ? "Pay period closed" : "This period is still open. Approve after it closes."}
            </p>
            <p>{data.grok?.message ?? syncMessages[data.syncStatus]}</p>
            {data.wiseName && <p>{data.wiseName} is reviewed separately under Paychecks → Weekly via Wise.</p>}
            {data.blockers.map((blocker, i) => <p key={i} className="font-medium">{blocker}</p>)}
          </div>
          {data.approved && data.grok?.mode === "copy" && data.grok.command && (
            <GrokbotCommand key={data.version} command={data.grok.command} />
          )}
          {data.employees.length === 0 ? <p>No employees to review.</p> : (
            <>
              <p className="text-xs text-muted-foreground">Tap an OT amount to copy decimal hours. Daily totals show exact minutes.</p>
              <ul className="divide-y" data-glass-off="">
                {data.employees.map(employee => <EmployeeHours key={employee.id + data.version} employee={employee} />)}
              </ul>
            </>
          )}
          {issues && <p className="text-destructive">Resolve employee issues and refresh before approval.</p>}
          {approval.isError && <p role="alert" className="text-destructive">{approval.error.message} Refresh before trying again.</p>}
          {data.closed && !data.approved && mode !== "blocked" && (data.syncStatus === "off" || data.syncStatus === "ready") &&
            data.employees.length > 0 && !issues && !approval.isError && (
            <div className="space-y-2 border-t pt-2">
              <p className="text-sm text-muted-foreground">
                {mode === "copy"
                  ? "After approval, copy the command into your private Grokbot chat. You control when to send it."
                  : mode === "webhook"
                  ? "This asks Grokbot to enter overtime in the QuickBooks payroll draft only. You review and submit payroll."
                  : data.syncStatus === "ready"
                  ? "Only the overtime hours listed above will be sent to QuickBooks. Verify Run payroll before submitting."
                  : "Approval does not run payroll."}
              </p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <Checkbox checked={confirmedVersion === data.version} disabled={approval.isPending}
                  onCheckedChange={checked => setConfirmedVersion(checked === true ? data.version : null)} />
                I reviewed the overtime for this closed pay period.
              </label>
              <Button type="button" className="min-h-11 w-full whitespace-normal" onClick={() => approval.mutate(data.version)}
                disabled={confirmedVersion !== data.version || approval.isPending}>
                {approval.isPending ? "Saving…"
                  : mode === "copy" ? "Approve and prepare command"
                  : mode === "webhook" ? "Approve and send to Grokbot"
                  : data.syncStatus === "ready" ? "Approve and send overtime" : "Approve overtime"}
              </Button>
            </div>
          )}
        </div>
      )}
      <Button type="button" size="sm" variant="outline" disabled={review.isFetching || approval.isPending} onClick={refresh}>Refresh</Button>
    </>
  );
}

export default function OvertimeReview({ start }: { start: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" data-testid="button-review-overtime"><Clock />Review Overtime</Button>
      </DialogTrigger>
      <DialogContent className="gap-3 overflow-x-hidden p-4 text-sm sm:p-5 [&>*]:min-w-0">
        <PeriodReview key={start} start={start} />
      </DialogContent>
    </Dialog>
  );
}
