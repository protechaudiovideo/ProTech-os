// ProTrack → Returns (ProTech OS, Ben Dec 13: "add a returns section to the package tracker as a place for the
// returns to be tracked instead of going into the main receiving feed"). Packages going back to a vendor: the item,
// vendor, RMA, where the carrier has it (label created → in transit → delivered to the vendor), days since drop-off
// and the refund status from the purchase return (never an amount). Tapping one opens the purchase return for people
// with Purchasing; otherwise (or for a package marked as a return by hand) it opens the package.
import { NativeReturns } from '@/pages/purchasing/native-returns';
import { LoadError } from '@/components/load-error';
import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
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
  pending: { label: "Label created", tone: "neutral" },
  unknown: { label: "Label created", tone: "neutral" },
  in_transit: { label: "In transit", tone: "info" },
  out_for_delivery: { label: "In transit", tone: "info" },
  delivered: { label: "Delivered to vendor", tone: "ok" },
  exception: { label: "Carrier problem", tone: "danger" },
};

const REFUND: Record<string, string> = {
  requested: "Waiting for the label", open: "Return to do", label_ready: "Label ready", sent: "Sent back", refund_pending: "Waiting for refund",
  refunded: "Refunded", closed: "Closed", failed: "No label yet",
};

export default function ReturnsPage() {
  const { data, isLoading, error, refetch } = useQuery<{ packages: ReturnRow[]; canOpenReturn: boolean; canEdit: boolean }>({ queryKey: ["/api/packages/returns"], refetchOnMount: "always" });
  const [open, setOpen] = useState<ReturnRow | null>(null);
  const rows = data?.packages ?? [];
  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6" data-testid="page-protrack-returns">
      <div className="mb-4">
        <h1 className="text-xl font-semibold" data-testid="text-returns-title">Returns</h1>
        <p className="text-sm text-muted-foreground">Request a label and follow packages back to the vendor.</p>
      </div>
      <NativeReturns />
      <h2 className="mb-2 px-1 text-[13px] font-semibold text-muted-foreground">Carrier tracking</h2>
      {error ? <LoadError label="return packages" error={error} retry={() => void refetch()} /> : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground" data-testid="text-no-return-packages">
          <Undo2 className="mx-auto mb-2 h-6 w-6" />
          No returns on the way. A return shows here once it is dropped off with a tracking number.
        </div>
      ) : (
        <ul className="space-y-2" data-testid="list-return-packages">
          {rows.map((p) => {
            const r = p.purchaseReturn;
            const step = CARRIER_STEP[p.status] ?? CARRIER_STEP.pending!;
            const body = (
              <div className="flex items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary">
                <div className="mt-0.5 flex shrink-0 text-muted-foreground"><CarrierIcon carrier={p.carrier} className="h-4 w-4" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-medium">{r ? `${r.quantity > 1 ? `${r.quantity} × ` : ""}${r.itemName}` : p.name || "Return"}</span>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">Carrier <StatusBadge tone={step.tone} testId={`return-carrier-status-${p.id}`}>{step.label}</StatusBadge></div>
                  </div>
                  <div className="mt-0.5 break-words text-xs text-muted-foreground">
                    {[r?.vendor ?? p.deliveryLocation, r?.rmaNumber ? `RMA ${r.rmaNumber}` : null, `${p.carrier.toUpperCase()} ${p.trackingNumber}`].filter(Boolean).join(" · ")}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    {p.daysSinceDropOff != null && <span>{p.daysSinceDropOff === 0 ? "Dropped off today" : `${p.daysSinceDropOff} ${p.daysSinceDropOff === 1 ? "day" : "days"} since drop-off`}</span>}
                    <span className="text-muted-foreground">Refund <span className={r && ["refunded", "closed"].includes(r.status) ? "font-medium" : "font-semibold text-brand-ink"} data-testid={`return-refund-status-${p.id}`}>{r ? REFUND[r.status] ?? r.status : "Not linked to a purchase return"}</span></span>
                  </div>
                </div>
              </div>
            );
            return (
              <li key={p.id} data-testid={`row-return-package-${p.id}`}>
                {r && data?.canOpenReturn ? (
                  <Link href={`~/purchasing/returns/${r.id}`} className="block" data-testid={`link-return-package-${p.id}`}>{body}</Link>
                ) : (
                  <button type="button" className="block w-full" onClick={() => setOpen(p)} data-testid={`button-return-package-${p.id}`}>{body}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <PackageDetail pkg={open ? { ...open, labels: [] } : null} open={!!open} onOpenChange={(o) => !o && setOpen(null)} />
    </div>
  );
}
