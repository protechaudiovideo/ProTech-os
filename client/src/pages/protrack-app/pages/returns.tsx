import { Button } from '@/components/ui/button';
import { PageTools } from "@/shell/PageTools";
import { PageHeader } from "@/components/page-chrome";
import { useTemporaryArchive } from "../contexts/temporary-archive";
import { TrackingReview } from "../components/tracking-review";
import { useAuth } from "../hooks/useAuth";
import { packageTitle } from "../lib/package-title";
import { packageLocationText } from "../lib/package-location";
import { Input } from "@/components/ui/input";
import { ReturnRequests } from '../components/return-requests';
import { LoadError } from '@/components/load-error';
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Search, Undo2 } from "lucide-react";
import { StatusBadge, type StatusTone } from "@/components/ds";
import type { Package } from "@shared/schema/protrack";
import { CarrierIcon } from "@/pages/protrack-app/components/carrier-icon";
import { PackageDetail } from "@/pages/protrack-app/components/package-detail";

interface ReturnRow extends Package {
  purchaseReturn: {
    id: string; itemName: string; quantity: number; vendor: string | null; rmaNumber: string | null; status: string; orderId: string | null;
    shippedAt: string | null; deliveredAt: string | null; refundChecked: boolean;
  } | null;
  daysSinceDropOff: number | null;
}

const CARRIER_STEP: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  unknown: { label: "Awaiting tracking", tone: "neutral" },
  in_transit: { label: "In transit", tone: "info" },
  out_for_delivery: { label: "In transit", tone: "info" },
  delivered: { label: "Delivered", tone: "neutral" },
  exception: { label: "Carrier problem", tone: "danger" },
};

function carrierStep(pkg: ReturnRow) {
  const r = pkg.purchaseReturn;
  if (pkg.status === "pending" && (r?.shippedAt || r?.status === "label_ready")) {
    return { label: "Label created", tone: "neutral" as const };
  }
  if (pkg.status === "delivered" && r?.shippedAt && r.deliveredAt && new Date(r.deliveredAt) >= new Date(r.shippedAt)) {
    return { label: "Delivered to vendor", tone: "ok" as const };
  }
  return CARRIER_STEP[pkg.status] ?? CARRIER_STEP.unknown;
}

const REFUND: Record<string, string> = {
  requested: "Waiting for the label", open: "Return to do", label_ready: "Label ready", sent: "Sent back", refund_pending: "Waiting for refund",
  refunded: "Refunded", closed: "Closed", failed: "No label yet",
};

export default function ReturnsPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const { data, isLoading, error, refetch } = useQuery<{ packages: ReturnRow[]; canOpenReturn: boolean; canEdit: boolean }>({ queryKey: ["/api/packages/returns"], refetchOnMount: "always", refetchInterval: 30_000, refetchOnWindowFocus: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const { hidden } = useTemporaryArchive();
  const packages = (data?.packages ?? []).filter(pkg => !hidden.has(pkg.id));
  function openPackage(id: string) {
    const linked = packages.find(pkg => pkg.id === id)?.purchaseReturn;
    if (linked && data?.canOpenReturn) navigate(`/returns/${linked.id}`);
    else setOpenId(id);
  }
  const linkedIds = new Set(packages.flatMap(pkg => data?.canOpenReturn && pkg.purchaseReturn ? [pkg.purchaseReturn.id] : []));
  const open = packages.find(pkg => pkg.id === openId);
  const query = search.trim().toLowerCase();
  const rows = packages.filter(pkg => {
    const r = pkg.purchaseReturn;
    return [pkg.name, pkg.trackingNumber, pkg.carrier, pkg.poNumber, packageLocationText(pkg.deliveryLocation),
      r?.itemName, r?.vendor, r?.rmaNumber, carrierStep(pkg).label, r && REFUND[r.status]]
      .some(value => value?.toLowerCase().includes(query));
  });
  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6" data-testid="page-protrack-returns">
      <div className="mb-4">
        <PageHeader title="Returns" testId="text-returns-title" />
        <p className="text-sm text-muted-foreground">Request a label and follow packages back to the vendor.</p>
      </div>
      {user?.role === "admin" && user.gmailEmail && (
        <div className="mb-3"><TrackingReview userId={user.id} returns onOpenPackage={openPackage} /></div>
      )}
      <ReturnRequests linkedIds={linkedIds} />
      <h2 className="mb-2 px-1 text-[13px] font-semibold text-muted-foreground">Carrier tracking</h2>
      {packages.length > 0 && (
        <PageTools search={<div className="relative flex w-full min-w-0 items-center">
          <Search aria-hidden className="absolute left-3 size-4 text-muted-foreground" />
          <Input type="search" value={search} onChange={event => setSearch(event.target.value)}
            leadingIconInset aria-label="Filter carrier tracking" placeholder="Search carrier tracking" />
        </div>} />
      )}
      {error ? <LoadError label="return packages" error={error} retry={() => void refetch()} /> : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground" data-testid="text-no-return-packages">
          <Undo2 className="mx-auto mb-2 h-6 w-6" />
          {packages.length ? "No matching returns." : "No return packages with tracking yet."}
        </div>
      ) : (
        <ul className="space-y-2" data-testid="list-return-packages">
          {rows.map((p) => {
            const r = p.purchaseReturn;
            const step = carrierStep(p);
            const body = (
              <div className="flex items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary">
                <div className="mt-0.5 flex shrink-0 text-muted-foreground"><CarrierIcon carrier={p.carrier} className="h-4 w-4" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-medium">{r ? `${r.quantity > 1 ? `${r.quantity} × ` : ""}${packageTitle(p, r.itemName)}` : packageTitle(p)}</span>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">Carrier <StatusBadge tone={step.tone} testId={`return-carrier-status-${p.id}`}>{step.label}</StatusBadge></div>
                  </div>
                  <div className="mt-0.5 break-words text-xs text-muted-foreground">
                    {[r?.vendor ?? packageLocationText(p.deliveryLocation), r?.rmaNumber ? `RMA ${r.rmaNumber}` : null, `${p.carrier.toUpperCase()} ${p.trackingNumber}`].filter(Boolean).join(" · ")}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    {r?.shippedAt && p.daysSinceDropOff != null && <span>{p.daysSinceDropOff === 0 ? "Dropped off today" : `${p.daysSinceDropOff} ${p.daysSinceDropOff === 1 ? "day" : "days"} since drop-off`}</span>}
                    <span className="text-muted-foreground">Refund <span className={r && ["refunded", "closed"].includes(r.status) ? "font-medium" : "font-semibold text-brand-ink"} data-testid={`return-refund-status-${p.id}`}>{r ? REFUND[r.status] ?? r.status : "Not linked to a purchase return"}</span></span>
                  </div>
                </div>
              </div>
            );
            return (
              <li key={p.id} data-testid={`row-return-package-${p.id}`}>
                {r && data?.canOpenReturn ? (
                  <Link href={`/returns/${r.id}`} className="block" data-testid={`link-return-package-${p.id}`}>{body}</Link>
                ) : (
                  <Button surface="line" type="button" onClick={() => setOpenId(p.id)} data-testid={`button-return-package-${p.id}`}>{body}</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <PackageDetail pkg={open ? { ...open, labels: [] } : null} open={!!open} onOpenChange={(o) => !o && setOpenId(null)} />
    </div>
  );
}
