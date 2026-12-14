// ProTrack → Returns (TRK-119; Ben, Dec 13: "a place for the returns to be tracked instead of going into the main
// receiving feed"), on the design system (D-45). Each package going back to a vendor is a row: the item, then the
// vendor, RMA, carrier and tracking number, then the refund status and days since drop-off; the badge says where the
// carrier has it (Label created → In transit → Delivered to vendor, or Carrier problem). Never an amount. A row opens
// the purchase return for people with Purchasing; otherwise (or for a package marked as a return by hand) the package.
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Timer, TriangleAlert, Truck, Undo2 } from "lucide-react";
import { EmptyState, ListGroup, ListRow, PageHeader, StatusBadge, useIsPhone, type StatusTone } from "@/components/ds";
import type { Package } from "@shared/schema/protrack";
import { getCarrierLabel } from "@/pages/protrack-app/components/carrier-icon";
import { PackageDetail } from "@/pages/protrack-app/components/package-detail";
import { PackagesSegmented, ProtrackMenu } from "@/pages/protrack-app/components/packages-chrome";
import { usePackageParam } from "@/pages/protrack-app/hooks/use-package-param";

interface ReturnRow extends Package {
  purchaseReturn: {
    id: string; itemName: string; quantity: number; vendor: string | null; rmaNumber: string | null; status: string; orderId: string | null;
    shippedAt: string | null; deliveredAt: string | null; refundChecked: boolean;
  } | null;
  daysSinceDropOff: number | null;
}

const CARRIER_STEP: Record<string, { label: string; tone: StatusTone; icon: typeof Truck }> = {
  pending: { label: "Label created", tone: "neutral", icon: Timer },
  unknown: { label: "Label created", tone: "neutral", icon: Timer },
  in_transit: { label: "In transit", tone: "info", icon: Truck },
  out_for_delivery: { label: "In transit", tone: "info", icon: Truck },
  delivered: { label: "Delivered to vendor", tone: "ok", icon: CheckCircle2 },
  exception: { label: "Carrier problem", tone: "danger", icon: TriangleAlert },
};

const REFUND: Record<string, string> = {
  requested: "Waiting for the label", open: "Return to do", label_ready: "Label ready", sent: "Sent back", refund_pending: "Waiting for refund",
  refunded: "Refunded", closed: "Closed", failed: "No label yet",
};

export default function ReturnsPage() {
  const { data, isLoading } = useQuery<{ packages: ReturnRow[]; canOpenReturn: boolean; canEdit: boolean }>({ queryKey: ["/api/packages/returns"], refetchOnMount: "always" });
  const [openId, openPackage, closePackage] = usePackageParam();
  const phone = useIsPhone();
  const rows = data?.packages ?? [];
  const waiting = rows.filter((p) => p.purchaseReturn?.status === "refund_pending").length;

  return (
    <div className="mx-auto max-w-5xl" data-testid="page-protrack-returns">
      <div className="relative">
      <PageHeader
        title="Returns"
        testId="text-returns-title"
        description="Packages going back to a vendor, kept out of receiving. One delivered to the vendor waits for its refund."
        actions={phone ? undefined : <ProtrackMenu />}
        stats={rows.length ? [
          { value: rows.length, label: rows.length === 1 ? "On its way back" : "On their way back" },
          { value: waiting, label: "Waiting for refund", tone: waiting ? "warn" : undefined },
        ] : undefined}
        className="mb-4"
      />
      {phone && <div className="absolute right-0 top-[-3px]"><ProtrackMenu /></div>}
      </div>
      <PackagesSegmented value="returns" className="md:min-w-[360px]" />

      {isLoading ? (
        <p className="mt-4 text-small text-ink-muted">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="mt-4 rounded-xl border border-line bg-surface">
          <EmptyState
            icon={Undo2}
            title="No returns on the way"
            description="A return shows here once it is dropped off with a tracking number (Purchasing → Returns), or when a package is marked “This is a return”."
            testId="text-no-return-packages"
          />
        </div>
      ) : (
        <ListGroup title={`On the way back · ${rows.length}`} testId="list-return-packages">
          {rows.map((p) => {
            const r = p.purchaseReturn;
            const step = CARRIER_STEP[p.status] ?? CARRIER_STEP.pending!;
            const title = r ? `${r.quantity > 1 ? `${r.quantity} × ` : ""}${r.itemName}` : p.name || "Return";
            const facts = [r?.vendor ?? p.deliveryLocation, r?.rmaNumber ? `RMA ${r.rmaNumber}` : null].filter(Boolean).join(" · ");
            const meta = (
              <>
                <span className="block truncate">
                  {facts}{facts ? " · " : ""}{getCarrierLabel(p.carrier)} <span className="font-mono tabular-nums">{p.trackingNumber}</span>
                </span>
                <span className="block truncate">
                  <span className={r ? "font-medium text-ink" : undefined} data-testid={`return-refund-status-${p.id}`}>{r ? REFUND[r.status] ?? r.status : "Not linked to a purchase return"}</span>
                  {p.daysSinceDropOff != null && ` · ${p.daysSinceDropOff === 0 ? "dropped off today" : `${p.daysSinceDropOff} ${p.daysSinceDropOff === 1 ? "day" : "days"} since drop-off`}`}
                </span>
              </>
            );
            return (
              <ListRow
                key={p.id}
                icon={step.icon}
                tone={step.tone}
                title={title}
                meta={meta}
                end={<StatusBadge tone={step.tone} testId={`return-carrier-status-${p.id}`}>{step.label}</StatusBadge>}
                href={r && data?.canOpenReturn ? `~/purchasing/returns/${r.id}` : undefined}
                onClick={r && data?.canOpenReturn ? undefined : () => openPackage(p.id)}
                testId={`row-return-package-${p.id}`}
              />
            );
          })}
        </ListGroup>
      )}
      <PackageDetail
        packageId={openId}
        initial={rows.find((p) => p.id === openId) ?? null}
        open={!!openId}
        onOpenChange={(o) => { if (!o) closePackage(); }}
      />
    </div>
  );
}
