import { eq, sql } from "drizzle-orm";
import type { InventoryCatalog, InventoryCatalogProduct } from "@shared/inventory-catalog";
import { inventoryArea, inventoryGroup } from "@shared/inventory-groups";
import { normalizePart } from "@shared/proposals/catalogIdentity";
import { isSafeHttpsUrl } from "@shared/proposals/schemas";
import { auditLogs, folders, inventoryCatalogLinks, items, locations, type Item } from "@shared/schema/inventory";
import type { Db } from "../db";
import { badRequest, notFound } from "../lib/http";
import { PROTECH_TENANT } from "../proposals/services/tenants";
import { catalogTitle } from "../spine/catalog-title";
import { moveAuditSource } from "./audit-source";
import { db } from "./db";

type Reader = Pick<Db, "select" | "execute">;
type Candidate = InventoryCatalogProduct & { upc: string | null; unit: string | null };
type Stock = Item & { folderName: string; locationName: string; isReserved?: boolean };

// PostgreSQL requires an unqualified name after FOR UPDATE OF.
const lockedItems = sql.identifier("items") as unknown as typeof items;
const activeProduct = sql`c.is_active AND c.is_discontinued IS NOT TRUE`;
const key = (value: string | null) => normalizePart(value ?? "");
const selectable = (item: Stock) => !item.sourceItemId && inventoryArea(item) !== "projects";
const eligible = (item: Item) => !item.variantLabel?.trim() && (item.category === "device" || item.category === "equipment");

// Batch by manufacturer and part number, including every possible collision. Only an
// explicit choice can bring back a discontinued product. The proposal catalog has
// at most one row per tenant and core_product_id, and supplies the curated title.
async function productsFor(reader: Reader, ids: string[], stock: Item[]): Promise<Candidate[]> {
  if (!ids.length && !stock.length) return [];
  const brands = [...new Set(stock.map(item => key(item.name).split(" ")[0]))];
  const numbers = [...new Set(stock.flatMap(item => [key(item.name), key(item.barcode)]).filter(Boolean))];
  const result = await reader.execute<Candidate>(sql`
    SELECT c.id, ${catalogTitle(sql`c`, sql`p.name`)} AS name, c.brand, c.model,
           c.part_number AS sku, c.category, c.upc,
           CASE WHEN p.unit IS NULL OR lower(trim(p.unit)) IN ('ea', '') THEN c.sell_unit
                ELSE p.unit END AS unit,
           coalesce(nullif(trim(c.product_url), ''), p.source_url) AS "productUrl",
           (${activeProduct}) AS "isActive"
    FROM core.products c
    LEFT JOIN proposals.products p ON p.core_product_id = c.id AND p.tenant_id = ${PROTECH_TENANT}
      AND p.is_active AND p.pricing_status <> 'sample'
    WHERE c.id = ANY(${sql.param(ids)}::uuid[]) OR (${activeProduct} AND (
      split_part(lower(trim(c.brand)), ' ', 1) = ANY(${sql.param(brands)}::text[])
      OR lower(trim(c.part_number)) = ANY(${sql.param(numbers)}::text[])
      OR lower(trim(c.upc)) = ANY(${sql.param(numbers)}::text[])
    ))
  `);
  return result.rows;
}

function productDetails(row: Candidate): InventoryCatalogProduct {
  const { id, name, brand, model, sku, category, productUrl, isActive } = row;
  return { id, name, brand, model, sku, category, isActive,
    productUrl: productUrl && isSafeHttpsUrl(productUrl) ? productUrl : null };
}

// A cable's type, brand and exact length can narrow the choices, but cannot
// distinguish different series or HDMI capabilities. Never infer the series.
function cableKey(name: string, brand: string, stock: boolean) {
  const length = name.match(/\b(\d+(?:\.\d+)?)\s*(m|ft)\b/);
  if (!brand || !length || !/\bhdmi\b/.test(name)) return;
  if (stock && !/^(hdmi|hdmi cable)$/.test(key(name.replace(length[0], "")))) return;
  if (!stock && !/\bcable\b/.test(name)) return;
  return [brand, Number(length[1]), length[2]].join(" ");
}

export function inventoryCatalogMatcher(products: Candidate[]) {
  const identities = new Map<string, Candidate | null>();
  const codes = new Map<string, Candidate | null>();
  const cables = new Map<string, Candidate | null>();
  function add(index: typeof identities, label: string | undefined, row: Candidate) {
    if (!label) return;
    if (index.has(label) && index.get(label)?.id !== row.id) index.set(label, null);
    else index.set(label, row);
  }
  for (const row of products) {
    if (!row.isActive) continue;
    const brand = key(row.brand);
    const model = key(row.model);
    const sku = key(row.sku);
    if (brand && !/^(?:generic|unknown|misc|other|n\/a)$/.test(brand) &&
        model && !/^(?:unknown|misc|n\/a|cable|hdmi|speaker|wire|adapter|connector)$/.test(model)) {
      add(identities, brand + " " + model, row);
    }
    if (sku.length >= 4 && /\d/.test(sku) && /[a-z]/.test(sku)) {
      add(identities, sku, row);
      if (brand) add(identities, brand + " " + sku, row);
    }
    add(codes, sku, row);
    add(codes, key(row.upc), row);
    add(cables, cableKey(key(row.name), brand, false), row);
  }
  return (item: Pick<Item, "name" | "barcode">): InventoryCatalog | null => {
    const label = key(item.name);
    const barcode = key(item.barcode);
    const [brand, ...rest] = label.split(" ");
    const lengthKey = cableKey(rest.join(" "), brand, true);
    if (lengthKey) {
      const cable = cables.get(lengthKey);
      return cable && !barcode ? { status: "suggested", source: "suggestion", product: productDetails(cable) } : null;
    }
    const exact = identities.get(label);
    if (exact && (!barcode || codes.get(barcode)?.id === exact.id) &&
        /^(?:ea\.?|each|piece|unit|pcs?|each \(1 unit\))?$/.test(key(exact.unit))) {
      return { status: "linked", source: "exact", product: productDetails(exact) };
    }
    return null;
  };
}

function decision(product?: Candidate): InventoryCatalog {
  return product
    ? { status: "linked", source: "manual", product: productDetails(product) }
    : { status: "standalone", source: "dismissed", product: null };
}

export async function withInventoryCatalog<T extends Stock>(stock: T[], reader: Reader = db) {
  const candidates = stock.filter(selectable);
  const links = candidates.length ? await reader.select().from(inventoryCatalogLinks)
    .where(sql`${inventoryCatalogLinks.itemId} = ANY(${sql.param(candidates.map(row => row.id))}::varchar[])`) : [];
  const choices = new Map(links.map(row => [row.itemId, row.productId]));
  const products = await productsFor(reader, links.flatMap(row => row.productId ? [row.productId] : []),
    candidates.filter(item => !choices.get(item.id) && eligible(item)));
  const byId = new Map(products.map(product => [product.id, product]));
  const match = inventoryCatalogMatcher(products);
  return stock.map(item => {
    const choice = choices.get(item.id);
    const candidate = !choice && selectable(item) && eligible(item) ? match(item) : null;
    let catalog = choice === undefined ? candidate : decision(byId.get(choice ?? ""));
    if (catalog?.status === "standalone" && candidate?.product) {
      catalog = { ...catalog, dismissedCandidate: candidate.product };
    }
    const row = { ...item, catalog };
    return { ...row, productGroup: inventoryGroup(row), area: inventoryArea(item) };
  });
}

export async function setInventoryCatalog(itemId: string, productId: string | null, userId: string) {
  return db.transaction(async tx => {
    const [context] = await tx.select({ item: items, folderName: folders.name, locationName: locations.name })
      .from(items).innerJoin(folders, eq(items.folderId, folders.id))
      .innerJoin(locations, eq(folders.locationId, locations.id)).where(eq(items.id, itemId)).for("update", { of: lockedItems });
    if (!context) throw notFound("Item not found");
    const { item, folderName, locationName } = context;
    const stock = { ...item, folderName, locationName };
    if (!selectable(stock)) throw badRequest("Project items cannot be linked from Inventory");
    const [{ catalog: previous }] = await withInventoryCatalog([stock], tx);
    if (productId) {
      // Keep the selected product active until the decision and its audit commit.
      const active = await tx.execute(sql`
        SELECT c.id FROM core.products c WHERE c.id = ${productId} AND ${activeProduct} FOR SHARE
      `);
      if (!active.rows.length) throw notFound("Active catalog product not found");
    }
    if ((previous?.source === "manual" && previous.product.id === productId) ||
        (previous?.status === "standalone" && productId === null)) return { catalog: previous };
    await tx.insert(inventoryCatalogLinks).values({ itemId, productId })
      .onConflictDoUpdate({ target: inventoryCatalogLinks.itemId, set: { productId } });
    const [{ catalog }] = await withInventoryCatalog([stock], tx);
    await tx.insert(auditLogs).values({
      userId, action: "updated", entityType: "item", entityId: item.id, entityName: item.name,
      locationPath: locationName + " / " + folderName,
      beforeValues: { catalog: previous }, afterValues: { catalog, source: moveAuditSource() },
    });
    return { catalog };
  });
}
