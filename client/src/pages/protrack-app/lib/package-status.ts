// How ProTrack's statuses read in the design system (D-45, docs/design-system/component-Badge.md): one badge tone per
// status with the app-wide fixed meanings (green done, blue moving, red problem, grey not started), the lead icon,
// the list group a package sits in, and short Eastern-time "when" labels ("Today 8:12 AM", "Dec 10").
import type { ComponentType } from "react";
import { Archive, Ban, CheckCheck, CheckCircle2, HelpCircle, Timer, TriangleAlert, Truck } from "lucide-react";
import type { StatusTone } from "@/components/ds";
import type { Package, PackageStatus } from "@shared/schema/protrack";
import { formatDateEST } from "@/pages/protrack-app/lib/date-utils";
import { toEastern } from "@shared/protrack/eastern";

export interface StatusLook { label: string; tone: StatusTone; icon: ComponentType<{ className?: string }> }

export const STATUS_LOOK: Record<PackageStatus, StatusLook> = {
  pending: { label: "Pending", tone: "neutral", icon: Timer },
  unknown: { label: "Unknown", tone: "neutral", icon: HelpCircle },
  in_transit: { label: "In transit", tone: "info", icon: Truck },
  out_for_delivery: { label: "Out for delivery", tone: "info", icon: Truck },
  delivered: { label: "Delivered", tone: "ok", icon: CheckCircle2 },
  picked_up: { label: "Picked up", tone: "ok", icon: Archive },
  processed: { label: "Processed", tone: "ok", icon: CheckCheck },
  exception: { label: "Exception", tone: "danger", icon: TriangleAlert },
  canceled: { label: "Canceled", tone: "neutral", icon: Ban },
};

export const statusLook = (s: PackageStatus): StatusLook => STATUS_LOOK[s] ?? STATUS_LOOK.unknown;

/** Every status a person can set by hand, in the order the change sheet lists them (TRK-033). */
export const SETTABLE_STATUSES: PackageStatus[] = ["pending", "in_transit", "out_for_delivery", "delivered", "picked_up", "processed", "exception"];

/** Amazon packages show a phrase instead of a carrier location (TRK-022). */
export function amazonPhrase(status: PackageStatus): string {
  switch (status) {
    case "pending": return "Order placed";
    case "in_transit": return "On the way";
    case "out_for_delivery": return "Out for delivery";
    case "delivered": return "Delivered";
    case "exception": return "Delivery issue";
    default: return "Processing";
  }
}

/** Where storage locations read as words (TRK-034). */
const LOCATION_LABELS: Record<string, string> = { locker: "Locker", on_site: "On-Site", van: "Van" };
export const locationLabel = (value: string) => LOCATION_LABELS[value] ?? value;
export const STORAGE_LOCATIONS: Array<{ value: string; label: string }> = [
  { value: "locker", label: "Locker" },
  { value: "on_site", label: "On-Site" },
  { value: "van", label: "Van" },
  { value: "Ben's House", label: "Ben's House" },
];
/** Ship-to presets (TRK-028, Notion Rule 44). */
export const DELIVERY_LOCATION_PRESETS = ["Staples", "On Site", "Ben's House"];

/** The groups of the Active list, in TRK-013's order (what is physically here first), problems on top. */
export type GroupKey = "problem" | "delivered" | "out" | "arriving" | "waiting" | "canceled";
export const GROUP_TITLES: Record<GroupKey, string> = {
  problem: "Needs a look",
  delivered: "Delivered",
  out: "Out for delivery",
  arriving: "Arriving",
  waiting: "Waiting for tracking",
  canceled: "Canceled",
};
export const GROUP_ORDER: GroupKey[] = ["problem", "delivered", "out", "arriving", "waiting", "canceled"];

export function groupOf(p: Pick<Package, "status">): GroupKey {
  switch (p.status) {
    case "exception": return "problem";
    case "picked_up":
    case "delivered": return "delivered";
    case "out_for_delivery": return "out";
    case "in_transit": return "arriving";
    case "canceled": return "canceled";
    default: return "waiting";
  }
}

/** Within a group: picked up before delivered (TRK-013), then the soonest arrival, then the newest. */
export function compareInGroup(a: Package, b: Package): number {
  const rank = (s: PackageStatus) => (s === "picked_up" ? 0 : 1);
  const r = rank(a.status) - rank(b.status);
  if (r) return r;
  const eta = (p: Package) => (p.estimatedDelivery ? new Date(p.estimatedDelivery).getTime() : Number.MAX_SAFE_INTEGER);
  const e = eta(a) - eta(b);
  if (e) return e;
  return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
}

/** The calendar day of a stored delivery date (kept as a UTC date, as the app stores them). */
function deliveryDay(d: Date | string): string {
  const x = new Date(d);
  return `${x.getUTCFullYear()}-${x.getUTCMonth()}-${x.getUTCDate()}`;
}
function easternToday(offsetDays = 0): string {
  const e = toEastern(new Date(Date.now() + offsetDays * 86_400_000));
  return `${e.getFullYear()}-${e.getMonth()}-${e.getDate()}`;
}

/** Arriving today: out for delivery, or due today and not here yet (the first headline number). */
export function arrivingToday(p: Package): boolean {
  if (p.status === "out_for_delivery") return true;
  if (!p.estimatedDelivery || !["pending", "in_transit", "unknown"].includes(p.status)) return false;
  return deliveryDay(p.estimatedDelivery) === easternToday();
}

/** "Today", "Tomorrow" or "Fri, Dec 12" for an expected delivery day. */
export function etaLabel(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  const day = deliveryDay(d);
  if (day === easternToday()) return "Today";
  if (day === easternToday(1)) return "Tomorrow";
  const x = new Date(d);
  return new Date(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** A short time, Eastern: "Today 8:12 AM" when it was today, else "Dec 10" (README "Writing"). */
export function shortWhen(d: Date | string | null | undefined): string {
  if (!d) return "";
  const x = new Date(d);
  const e = toEastern(x);
  const t = toEastern(new Date());
  const sameDay = e.getFullYear() === t.getFullYear() && e.getMonth() === t.getMonth() && e.getDate() === t.getDate();
  if (sameDay) return `Today ${formatDateEST(x, "h:mm a")}`;
  return formatDateEST(x, e.getFullYear() === t.getFullYear() ? "MMM d" : "MMM d, yyyy");
}

/** The name a package shows: its own, else "<Carrier> package". */
export function packageTitle(p: Pick<Package, "name" | "carrier">, carrierLabel: string): string {
  return p.name || `${carrierLabel} package`;
}
