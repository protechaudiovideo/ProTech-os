import { Input } from '@/components/ui/input';
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { timeclockFetch } from "../lib/queryClient";

type Routing = {
  configured: boolean;
  canConfigure: boolean;
  wiseWorkerId?: string;
  quickbooks: string[];
  wiseName: string | null;
  connected: boolean;
  recipientName: string | null;
  firstWeek: string | null;
};
type Week = {
  workerId: string;
  name: string;
  start: string;
  end: string;
  closed: boolean;
  regularMinutes: number;
  overtimeMinutes: number;
  ptoMinutes: number;
  totalPay: number | null;
  issues: string[];
};
type Quote = {
  sourceAmount: number;
  targetAmount: number;
  fee: number;
  method: string;
  currency: string;
  recipientName: string;
};

const routingPath = "/api/admin/payroll-routing";
const weekPath = "/api/admin/wise/week";
const fresh = { staleTime: 0, gcTime: 0, retry: false } as const;

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await timeclockFetch(path, { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Unable to load payroll details.");
  return res.json();
}

async function post(path: string, body: object) {
  const res = await timeclockFetch(path, {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("Unable to process payroll request.");
  return res;
}

function Matches({ route }: { route: Routing }) {
  return (
    <div className="space-y-1">
      <p><span className="text-muted-foreground">QuickBooks route · </span>{route.quickbooks.join(", ") || "None"}</p>
      <p><span className="text-muted-foreground">Weekly via Wise · </span>{route.wiseName || "None"}</p>
      {route.wiseName && (
        <p className="text-xs text-muted-foreground">
          {route.connected ? `Recipient · ${route.recipientName || "Unmatched"}` : "Wise is disconnected"}
          {route.firstWeek && ` · Starting ${route.firstWeek}`}
        </p>
      )}
    </div>
  );
}

function Setup() {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState<{ payload: object; route: Routing } | null>(null);
  const action = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (file: File | null) => {
      if (file) {
        if (file.size > 1024 * 1024) throw new Error("File too large");
        const payload = JSON.parse(await file.text());
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid file");
        const route: Routing = await (await post(routingPath + "/preview", payload)).json();
        setReview({ payload, route });
      } else if (review) {
        await post(routingPath, review.payload);
        setReview(null);
        await Promise.all([routingPath, "/api/admin/overtime-review"].map(path =>
          client.invalidateQueries({ queryKey: [path] })));
      }
    },
  });

  return (
    <div className="space-y-2">
      {review ? (
        <>
          <Matches route={review.route} />
          <p className="text-xs text-muted-foreground">Confirm each match. You can only set up routing here once.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={action.isPending} onClick={() => action.mutate(null)}>
              {action.isPending ? "Saving…" : "Save routing"}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={action.isPending}
              onClick={() => { setReview(null); action.reset(); }}>Cancel</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Choose the employee mapping JSON to review QuickBooks and Wise matches.</p>
          <Input type="file" hidden ref={input} accept=".json,application/json" aria-label="Payroll routing JSON"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) action.mutate(file);
            }} />
          <Button type="button" size="sm" variant="outline" disabled={action.isPending} onClick={() => input.current?.click()}>
            {action.isPending ? "Reviewing…" : "Review routing file"}
          </Button>
        </>
      )}
      {action.isError && <p role="alert" className="text-destructive">{review
        ? "Couldn’t save routing. Refresh to check the current matches."
        : "Couldn’t review the file. Check the mapping JSON and try again."}</p>}
    </div>
  );
}

function money(amount: number, currency = "USD") {
  return amount.toLocaleString("en-US", { style: "currency", currency, currencyDisplay: "code" });
}

function QuotePreview({ start, totalPay }: { start: string; totalPay: number }) {
  const quote = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (): Promise<Quote> => (await post(weekPath + "/quote", { start, totalPay })).json(),
  });
  const q = quote.data;
  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" size="sm" disabled={quote.isPending} onClick={() => quote.mutate()}>
        {quote.isPending ? "Getting quote…" : "Preview Wise quote"}
      </Button>
      {quote.isError && <p role="alert" className="text-destructive">Couldn’t get a quote. Refresh and check the weekly pay.</p>}
      {q && <div role="status" className="space-y-1 rounded-lg bg-muted p-3 tabular-nums">
        <p>{q.recipientName} would receive <strong>{money(q.targetAmount, q.currency)}</strong></p>
        <p className="text-xs">Source {money(q.sourceAmount)} · Fee {money(q.fee)} · {q.method}</p>
      </div>}
    </div>
  );
}

function shiftWeek(start: string, days: number) {
  const date = new Date(start + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function WeeklyReview({ route }: { route: Routing }) {
  const [start, setStart] = useState<string>();
  const week = useQuery({
    ...fresh,
    queryKey: [weekPath, start],
    queryFn: ({ signal }) => read<Week>(start ? weekPath + "?start=" + encodeURIComponent(start) : weekPath, signal),
  });
  if (week.isError) return <Retry onClick={() => week.refetch()} />;
  const w = week.data;
  if (!w) return <p role="status">Loading week…</p>;
  const previous = shiftWeek(w.start, -7);
  return (
    <section className="space-y-2 border-t pt-3">
      <p className="font-medium">{w.name} · {w.start} – {w.end}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!!route.firstWeek && previous < route.firstWeek}
          onClick={() => setStart(previous)}>Previous week</Button>
        <Button type="button" variant="outline" size="sm" disabled={!w.closed}
          onClick={() => setStart(shiftWeek(w.start, 7))}>Next week</Button>
      </div>
      <dl className="grid grid-cols-3 gap-2 tabular-nums">
        {([["Regular", w.regularMinutes], ["Overtime", w.overtimeMinutes], ["PTO", w.ptoMinutes]] as const).map(([label, mins]) =>
          <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd>{Math.floor(mins / 60)}h {mins % 60}m</dd></div>)}
      </dl>
      {!w.closed && <p>This week is still open.</p>}
      {w.issues.map(issue => <p key={issue} className="text-destructive">{issue}</p>)}
      {w.totalPay != null && <p>Gross pay · <strong>{money(w.totalPay)}</strong></p>}
      {route.connected && route.recipientName && w.closed && !w.issues.length && w.totalPay != null && w.totalPay > 0 &&
        <QuotePreview key={[w.start, w.totalPay, route.recipientName].join(":")} start={w.start} totalPay={w.totalPay} />}
      <p className="text-xs text-muted-foreground">Quotes only. No money is sent.{" "}
        <a href="https://wise.com/" target="_blank" rel="noopener noreferrer" className="text-primary underline">Open Wise</a>
      </p>
    </section>
  );
}

function Retry({ onClick }: { onClick: () => void }) {
  return <p role="alert">Couldn’t load payroll details. <Button variant="link" size="inline" type="button" className="underline" onClick={onClick}>Retry</Button></p>;
}

export function usePayrollRoute() {
  return useQuery({
    ...fresh,
    queryKey: [routingPath],
    queryFn: ({ signal }) => read<Routing>(routingPath, signal),
  });
}

export default function PayrollRouting() {
  const route = usePayrollRoute();
  return (
    <Card className="min-w-0 space-y-3 break-words p-4 text-sm">
      <h2 className="font-semibold">Payroll routing</h2>
      {route.isError ? <Retry onClick={() => route.refetch()} /> : !route.data ? <p role="status">Loading routing…</p>
        : route.data.configured ? <>
          <Matches route={route.data} />
          {route.data.wiseName && <WeeklyReview route={route.data} />}
        </> : route.data.canConfigure ? <Setup /> : <p>Ask an administrator to configure payroll routing.</p>}
    </Card>
  );
}
