import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, Mail, PackageSearch } from "lucide-react";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { formatDateEST } from "../lib/date-utils";
import { apiRequest, queryClient } from "../lib/queryClient";

export const REVIEW_URL = "/api/email/review";

const reasons = {
  portal: "Check the vendor’s order page for tracking.",
  missing: "No tracking number found in the email.",
  validation: "Check the tracking number or delivery status.",
  split: "Couldn’t match this Amazon notice to a specific package. Check the order before linking.",
  error: "Package Track couldn’t read this email.",
};

type ReviewItem = {
  id: string;
  source: string;
  order: string | null;
  reason: keyof typeof reasons;
  receivedAt: string;
  messageId: string;
};

type TrackingAlert = { id: string; name: string; reason: string; trackingNumber: string };

function ReviewRow({ item }: { item: ReviewItem }) {
  const { toast } = useToast();
  const [tracking, setTracking] = useState("");
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const resolve = useMutation({
    mutationFn: (action: { trackingNumber: string } | { dismiss: true }) =>
      apiRequest("POST", `${REVIEW_URL}/${encodeURIComponent(item.id)}`, action),
    onSuccess: async (_, action) => {
      toast({ title: "dismiss" in action ? "Email dismissed" : "Package linked" });
      await queryClient.invalidateQueries({ queryKey: [REVIEW_URL] });
    },
  });
  const label = [item.source, item.order].filter(Boolean).join(" · ");
  return (
    <li className="space-y-2 px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 break-words text-sm font-semibold">{label}</span>
            <time dateTime={item.receivedAt} className="shrink-0 text-xs text-muted-foreground">
              {formatDateEST(item.receivedAt, "MMM d")}
            </time>
          </div>
          {item.reason === "portal" && item.source === "UniFi" ? (
            <p className="text-xs text-muted-foreground">
              Check this order in the{" "}
              <a href={`/api/protrack/email/review/${encodeURIComponent(item.id)}/store`} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-8 items-center gap-1 font-medium text-brand underline underline-offset-2">
                UniFi Store <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </p>
          ) : <p className="text-xs text-muted-foreground">{reasons[item.reason]}</p>}
        </div>
        {/^[a-f0-9]+$/i.test(item.messageId) && (
          <Button asChild variant="ghost" size="sm" className="min-h-10 shrink-0 gap-1 px-1 text-brand">
            <a href={`https://mail.google.com/mail/u/0/#all/${item.messageId}`} target="_blank" rel="noopener noreferrer"
              aria-label={`Open ${label} in Gmail in a new tab`}>
              Gmail <ExternalLink aria-hidden="true" />
            </a>
          </Button>
        )}
      </div>
      {confirmDismiss ? (
        <div className="flex flex-wrap items-center justify-end gap-1 text-sm">
          <span className="mr-auto">Dismiss this email?</span>
          <Button size="sm" variant="ghost" className="min-h-10" disabled={resolve.isPending}
            onClick={() => setConfirmDismiss(false)}>Cancel</Button>
          <Button size="sm" variant="destructive" className="min-h-10" disabled={resolve.isPending}
            onClick={() => resolve.mutate({ dismiss: true })}>Dismiss</Button>
        </div>
      ) : (
        <form className="flex items-center gap-1.5" onSubmit={event => {
          event.preventDefault();
          if (tracking.trim() && !resolve.isPending) resolve.mutate({ trackingNumber: tracking.trim() });
        }}>
          <Input aria-label={`Tracking number for ${label}`} className="min-w-0 flex-1" placeholder="Tracking number"
            autoComplete="off" spellCheck={false} value={tracking} disabled={resolve.isPending}
            onChange={event => setTracking(event.target.value)} />
          <Button type="submit" size="sm" variant="secondary" className="min-h-10" disabled={!tracking.trim() || resolve.isPending}>
            Link
          </Button>
          <Button type="button" size="sm" variant="ghost" className="min-h-10 px-2 text-muted-foreground"
            disabled={resolve.isPending} onClick={() => setConfirmDismiss(true)}>Dismiss</Button>
        </form>
      )}
      {resolve.isError && <p role="alert" className="text-xs text-destructive">
        {resolve.variables && "dismiss" in resolve.variables
          ? "Couldn’t dismiss this email. Try again."
          : "Couldn’t link this package. Check the number and make sure the package is saved."}
      </p>}
    </li>
  );
}

function AlertRow({ alert, onOpen }: { alert: TrackingAlert; onOpen?: (id: string) => void }) {
  const summary = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
      <span className="text-sm font-medium">{alert.name || alert.trackingNumber}</span>
      {alert.name && alert.name !== alert.trackingNumber && (
        <span className="text-xs tabular-nums text-muted-foreground">{alert.trackingNumber}</span>
      )}
      <span className="text-xs text-muted-foreground">{alert.reason}</span>
    </span>
  );
  return (
    <li>
      {onOpen ? (
        <button type="button" className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left active:bg-muted"
          onClick={() => onOpen(alert.id)}>
          {summary}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      ) : <div className="px-3 py-2">{summary}</div>}
    </li>
  );
}

export function TrackingReview({ userId, onOpenPackage }: { userId: string; onOpenPackage?: (id: string) => void }) {
  const review = useQuery<{ items: ReviewItem[]; alerts?: TrackingAlert[] }>({
    queryKey: [REVIEW_URL, userId],
    queryFn: async () => (await apiRequest("GET", REVIEW_URL)).json(),
    staleTime: 0,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  if (review.isError) {
    return <LoadError label="tracking review" error={review.error} retry={() => void review.refetch()} />;
  }
  const { items = [], alerts = [] } = review.data ?? {};
  if (!items.length && !alerts.length) return null;
  return (
    <Collapsible className="overflow-hidden rounded-2xl border border-line bg-card">
      <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2 px-3 text-sm font-semibold">
        {alerts.length > 0 ? <PackageSearch aria-hidden="true" className="size-4 text-brand" />
          : <Mail aria-hidden="true" className="size-4 text-brand" />}
        {alerts.length ? "Tracking review" : "Needs tracking"}
        <span className="text-xs tabular-nums text-muted-foreground">{items.length + alerts.length}</span>
        <ChevronDown aria-hidden="true" className="ml-auto size-4 text-muted-foreground group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-[48dvh] overflow-y-auto">
          {alerts.length > 0 && (
            <>
              <h3 className="px-3 pb-1 text-xs font-semibold text-muted-foreground">Package alerts</h3>
              <ul className="divide-y divide-line border-t border-line">
                {alerts.map(alert => <AlertRow key={alert.id} alert={alert} onOpen={onOpenPackage} />)}
              </ul>
            </>
          )}
          {items.length > 0 && (
            <>
              {alerts.length > 0 && <h3 className="border-t border-line px-3 py-2 text-xs font-semibold text-muted-foreground">Needs tracking</h3>}
              <p className="px-3 pb-2 text-xs text-muted-foreground">
                Open the email to check tracking. For a new shipment, use Add package first, then link it here.
              </p>
              <ul className="divide-y divide-line border-t border-line">
                {items.map(item => <ReviewRow key={item.id} item={item} />)}
              </ul>
            </>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
