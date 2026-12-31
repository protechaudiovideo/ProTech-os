import type { InventoryCatalog } from '@shared/inventory-catalog';
import { inventoryArea, inventoryGroup, INVENTORY_GROUPS } from '@shared/inventory-groups';
import type { ItemWithReservation } from '@shared/inventory/reserved-items';

export type StockItem = ItemWithReservation & {
  folderName: string;
  folderSlug: string;
  locationId: string;
  locationName: string;
  locationSlug: string;
  catalog?: InventoryCatalog | null;
};

export type SortBy = 'name' | 'quantity' | 'status' | 'updatedAt';
export type SortOrder = 'asc' | 'desc';

const special = { selling: 'Selling', incoming: 'Incoming', returns: 'Returns', projects: 'Projects' };
const shelfOrder = ['Top Shelves', 'Middle Shelves', 'Bottom Shelves', 'Wire Shelf', 'Patch Cables'];
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function locationLabel(name: string) {
  return /^van stock$/i.test(name) ? 'Van' : name;
}

function shelfName(item: StockItem) {
  const name = item.groupName?.trim() || item.folderName;
  return shelfOrder.find(label => collator.compare(label, name) === 0) ?? name;
}

export function stockLabel(item: StockItem, all: boolean, van: boolean, shelves: boolean) {
  const location = all ? locationLabel(item.locationName) : '';
  const shelf = van && !shelves && inventoryArea(item) === 'stock' ? shelfName(item) : '';
  return [location, shelf].filter(Boolean).join(' · ') || undefined;
}

function displayName(item: StockItem) {
  return item.catalog?.status === 'linked' && item.catalog.product ? item.catalog.product.name : item.name;
}

function compare(a: StockItem, b: StockItem, sort: SortBy) {
  switch (sort) {
    case 'quantity': return Number(a.wireLengthFt ?? a.quantity) - Number(b.wireLengthFt ?? b.quantity);
    case 'updatedAt': return new Date(a.updatedAt).valueOf() - new Date(b.updatedAt).valueOf();
    case 'status': return collator.compare(a.consumableStatus ?? a.projectStatus ?? '', b.consumableStatus ?? b.projectStatus ?? '');
    case 'name': return collator.compare(displayName(a), displayName(b));
  }
}

function ordered(names: string[], order: readonly string[]) {
  const rank = (name: string) => order.includes(name) ? order.indexOf(name) : order.length;
  return names.sort((a, b) => rank(a) - rank(b) || collator.compare(a, b));
}

function append(map: Map<string, StockItem[]>, key: string, item: StockItem) {
  const items = map.get(key);
  if (items) items.push(item);
  else map.set(key, [item]);
}

// The location and stock IDs stay on each row. Never combine quantities for
// similar products in different bins, or edit a physical reservation as stock.
export function stockView(results: StockItem[], selection: string, byShelf: boolean, sort: SortBy, order: SortOrder, searching: boolean) {
  const stock = new Map<string, StockItem[]>();
  const other = new Map<string, StockItem[]>();
  const projectFolders = new Map<string, StockItem[]>();
  let reservedCount = 0;
  let count = 0;
  for (const item of results) {
    if (item.isReserved) {
      append(projectFolders, item.reservedProjectFolderId ?? item.folderId, item);
      reservedCount++;
      continue;
    }
    const area = inventoryArea(item);
    if (area === 'stock') {
      append(stock, inventoryGroup(item), item);
      count++;
    } else append(other, area, item);
  }

  const products = ordered([...stock.keys()], INVENTORY_GROUPS);
  const extras = (Object.keys(special) as (keyof typeof special)[]).filter(key => other.has(key));
  const entries = [
    { key: 'all', name: 'All items', count, extra: false },
    ...products.map(name => ({ key: 'product/' + name, name, count: stock.get(name)!.length, extra: false })),
    ...extras.map(key => ({ key, name: special[key], count: other.get(key)!.length, extra: true })),
  ];
  const current = entries.find(entry => entry.key === selection) ?? entries[0];
  const selected = (key: string) => current.key === 'all' || current.key === key;
  const sections: { key: string; name: string; items: StockItem[]; shelf?: boolean }[] = [];
  const shelves = new Map<string, StockItem[]>();
  for (const name of products) {
    const key = 'product/' + name;
    if (!selected(key)) continue;
    const items = stock.get(name)!;
    if (byShelf) {
      for (const item of items) append(shelves, shelfName(item), item);
    } else sections.push({ key, name, items });
  }
  for (const name of ordered([...shelves.keys()], shelfOrder)) {
    sections.push({ key: 'shelf/' + name, name, items: shelves.get(name)!, shelf: true });
  }
  for (const key of extras) {
    if (key === current.key || (searching && selected(key)) || (!count && selected(key))) {
      sections.push({ key, name: special[key], items: other.get(key)! });
    }
  }
  for (const section of sections) {
    section.items.sort((a, b) => (order === 'asc' ? 1 : -1) * compare(a, b, sort)
      || collator.compare(displayName(a), displayName(b)) || collator.compare(a.locationName, b.locationName));
  }
  return { current, entries, sections, projectFolders, reservedCount: current.key === 'all' ? reservedCount : 0 };
}
