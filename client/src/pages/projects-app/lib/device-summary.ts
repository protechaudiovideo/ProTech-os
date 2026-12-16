import type { Item } from "@shared/schema/projects";
import { isDroppedItem } from "@shared/projects/item-visibility";

export interface DeviceSummary {
  key: string;
  name: string;
  total: number;
  staged: number;
  atLocker: number;
  installed: number;
  hasNotReady: boolean;
  searchText: string;
  statuses: string[];
}

const nonNegativeQuantity = (value: number | null | undefined) =>
  Math.max(0, Number(value) || 0);

export function aggregateDeviceSummaries(items: Item[]): DeviceSummary[] {
  const summaries = new Map<string, DeviceSummary & {
    searchTerms: Set<string>;
    statusTerms: Set<string>;
  }>();

  for (const item of items) {
    if (item.itemName?.startsWith("[Add ")) continue;
    if (item.lastUpdatedStatus1?.trim().toLocaleLowerCase() === "returned") continue;
    if (isDroppedItem(item)) continue;

    const trimmedName = item.itemName?.trim() || "Unnamed device";
    const key = trimmedName.toLocaleLowerCase();
    const required = nonNegativeQuantity(item.qtyRequired);
    const locker = Math.min(nonNegativeQuantity(item.qtyFromLocker), required);
    const staged = item.inBinReady === "Yes" ? required : 0;
    const installed = item.installed === "Yes" ? required : 0;
    const hasNotReady =
      item.inBinReady !== "Yes" &&
      item.inBinReady !== "N/A" &&
      item.installed !== "Yes";

    const existing = summaries.get(key) || {
      key,
      name: trimmedName,
      total: 0,
      staged: 0,
      atLocker: 0,
      installed: 0,
      hasNotReady: false,
      searchText: "",
      statuses: [],
      searchTerms: new Set<string>(),
      statusTerms: new Set<string>(),
    };

    existing.total += required;
    existing.staged += staged;
    existing.atLocker += locker;
    existing.installed += installed;
    existing.hasNotReady ||= hasNotReady;
    if (item.lastUpdatedStatus1) {
      existing.statusTerms.add(item.lastUpdatedStatus1.trim().toLocaleLowerCase());
    }

    [
      trimmedName,
      item.system,
      item.vendor,
      item.lastUpdatedStatus1,
      item.pickupLocation1,
    ].forEach((value) => {
      if (value) existing.searchTerms.add(value.toLocaleLowerCase());
    });

    summaries.set(key, existing);
  }

  return Array.from(summaries.values())
    .map(({ searchTerms, statusTerms, ...summary }) => ({
      ...summary,
      searchText: Array.from(searchTerms).join(" "),
      statuses: Array.from(statusTerms),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function filterDeviceSummaries(
  summaries: DeviceSummary[],
  searchQuery: string,
  activeFilter: string | null,
  statusFilter: string | null = null,
) {
  const searchLower = searchQuery.trim().toLocaleLowerCase();
  const statusLower = statusFilter?.trim().toLocaleLowerCase();

  return summaries.filter((summary) => {
    if (searchLower && !summary.searchText.includes(searchLower)) return false;
    if (statusLower && !summary.statuses.includes(statusLower)) return false;

    if (activeFilter === "not-ready") return summary.hasNotReady;
    if (activeFilter === "ready") return summary.staged > 0;
    if (activeFilter === "installed") return summary.installed > 0;
    return true;
  });
}