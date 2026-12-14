// Shared stock wording and rules for the Inventory screens (D-45 redesign). One place decides what "low" and "out"
// mean on screen, so the home stats, row badges, the item page and the Low stock page agree. The rule is the
// server's low-stock rule (INV-043, server/inventory/storage.ts getLowStockItems): sundries at "low" or "empty",
// devices and equipment at 0, wire at or under its low length. A quantity threshold sends an alert (INV-047) but does
// not put an item on the list (open question 8, code behaviour kept).
import type { ConsumableStatus, Item } from "@shared/schema/inventory";
import type { StatusTone } from "@/components/ds/status-badge";

export type StockLevel = "out" | "low" | null;

type StockFields = Pick<Item, "category" | "quantity" | "consumableStatus" | "wireLengthFt" | "lowStockLengthFt" | "sundryTrackingMode">;

/** Device, equipment and quantity-tracked sundries are counted in units; status sundries and wire are not. */
export function tracksQuantity(item: Pick<Item, "category" | "sundryTrackingMode">) {
  return item.category === "device" || item.category === "equipment" || (item.category === "consumable" && item.sundryTrackingMode === "quantity");
}

export function wireFeet(value: string | number | null | undefined) {
  return Math.round(parseFloat(String(value ?? 0)) || 0);
}

export function stockLevel(item: StockFields): StockLevel {
  if (item.category === "consumable") {
    if (item.consumableStatus === "empty") return "out";
    if (item.consumableStatus === "low") return "low";
    return null;
  }
  if (item.category === "device" || item.category === "equipment") {
    return (item.quantity ?? 0) === 0 ? "out" : null;
  }
  if (item.category === "wire" && item.lowStockLengthFt != null && item.wireLengthFt != null) {
    const length = parseFloat(item.wireLengthFt);
    if (length <= 0) return "out";
    if (length <= parseFloat(item.lowStockLengthFt)) return "low";
  }
  return null;
}

export const STOCK_BADGE: Record<"out" | "low", { label: string; tone: StatusTone }> = {
  out: { label: "Out", tone: "danger" },
  low: { label: "Low", tone: "warn" },
};

/** The order a tap on the status cycles through (INV-027). */
export const STATUS_ORDER: ConsumableStatus[] = ["ordered", "filled", "good", "mid", "low", "empty"];

export const STATUS_LABEL: Record<ConsumableStatus, string> = {
  filled: "Filled",
  good: "Good",
  mid: "Mid",
  low: "Low",
  empty: "Empty",
  ordered: "Ordered",
};

/** Badge tone of a sundry status: full is fine, low needs a look, empty is a problem, ordered is on the way. */
export const STATUS_TONE: Record<ConsumableStatus, StatusTone> = {
  filled: "ok",
  good: "ok",
  mid: "neutral",
  low: "warn",
  empty: "danger",
  ordered: "info",
};

export const CATEGORY_LABEL: Record<Item["category"], string> = {
  device: "Device",
  equipment: "Equipment",
  consumable: "Sundries",
  wire: "Wire",
};

export const CONDITION_LABEL: Record<string, string> = {
  brand_new: "Brand new",
  new_opened: "New, opened",
  used: "Used",
};

export const PROJECT_STATUS_LABEL: Record<string, string> = {
  inventory: "Inventory",
  locker: "Locker",
  van: "Van",
  on_site: "On site",
};

/** What a row or the item page shows as the amount: units, feet, or the sundry status. */
export function amountText(item: StockFields): string {
  if (item.category === "wire") return `${wireFeet(item.wireLengthFt)} ft`;
  if (tracksQuantity(item)) return String(item.quantity ?? 0);
  return item.consumableStatus ? STATUS_LABEL[item.consumableStatus] : "—";
}

/** The restock suggestion the Low stock page has always shown (INV-044). */
export function restockSuggestion(item: StockFields & Pick<Item, "lowStockLengthFt">): string {
  if (item.category === "consumable") {
    if (item.consumableStatus === "empty") return "Urgent: Restock immediately";
    if (item.consumableStatus === "low") return "Order soon to avoid stockout";
  }
  if ((item.category === "device" || item.category === "equipment") && item.quantity === 0) {
    return "No units available - check warehouse or order";
  }
  if (item.category === "wire" && item.lowStockLengthFt && item.wireLengthFt) {
    const length = parseFloat(item.wireLengthFt);
    if (length === 0) return "Urgent: No wire remaining - restock immediately";
    return `Low wire: ${Math.round(length)}ft remaining (threshold: ${Math.round(parseFloat(item.lowStockLengthFt))}ft)`;
  }
  return "Monitor stock levels";
}

/** How far under its line an item is ("4 ft under", "None left"), for the Low stock rows. */
export function shortfallText(item: StockFields & Pick<Item, "lowStockThreshold">): string {
  if (item.category === "wire" && item.lowStockLengthFt != null) {
    const under = parseFloat(item.lowStockLengthFt) - parseFloat(item.wireLengthFt ?? "0");
    return under > 0 ? `${Math.round(under)} ft under` : "At the line";
  }
  if (tracksQuantity(item)) {
    const qty = item.quantity ?? 0;
    if (item.lowStockThreshold != null && item.lowStockThreshold > qty) return `${item.lowStockThreshold - qty} under`;
    return qty === 0 ? "None left" : `${qty} left`;
  }
  return ""; // a status sundry's badge already says Low or Out
}

/** The folder colours people can pick (stored on the folder as data since the Replit app; Default is none). */
export const FOLDER_COLORS: Array<{ name: string; value: string | null }> = [
  { name: "Default", value: null },
  { name: "Blue", value: "#3b82f6" },
  { name: "Green", value: "#22c55e" },
  { name: "Purple", value: "#a855f7" },
  { name: "Orange", value: "#f97316" },
  { name: "Red", value: "#ef4444" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Indigo", value: "#6366f1" },
];

/** Short times, as the design system writes them: "Today 8:12", "Yesterday 4:05", "Dec 10", "Dec 10, 2025". */
export function shortWhen(value: string | Date): string {
  const d = new Date(value);
  const now = new Date();
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return d.toLocaleDateString("en-US", d.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}
