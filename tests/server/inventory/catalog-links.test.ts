import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { products } from "@shared/schema/core";
import { auditLogs, folders, inventoryCatalogLinks, items, locations } from "@shared/schema/inventory";
import { inventoryCatalogMatcher } from "../../../server/inventory/catalog";
import { createUser, db, loggedIn } from "../helpers";
import { resetInventory } from "./support";

const amp = {
  id: "amp", brand: "Sonos", model: "AMP", sku: "Sonos-Amp", name: "Sonos Amp",
  category: "Audio", unit: "ea", upc: "123456789012", isActive: true, productUrl: "https://example.org/amp",
};
const cable = {
  ...amp, id: "cable", brand: "Binary", model: "B6-4K2-1.5", sku: "B6-4K2-1.5",
  name: "Binary B6 Premium 4K HDMI Cable (1.5 m)", category: "HDMI", upc: null,
};

describe("Inventory product identification", () => {
  it("accepts unique brand and model or full SKU, preserves punctuation and rejects conflicting codes", () => {
    const match = inventoryCatalogMatcher([amp, cable]);
    expect(match({ name: "  sonos  AMP ", barcode: amp.upc })).toMatchObject({ status: "linked", product: { id: amp.id } });
    expect(match({ name: "B6-4K2-1.5", barcode: null })).toMatchObject({ status: "linked", product: { id: cable.id } });
    expect(match({ name: "B6-4K2-15", barcode: null })).toBeNull();
    expect(match({ name: "Sonos Amp", barcode: cable.sku })).toBeNull();
    expect(match({ name: "Amp", barcode: null })).toBeNull();
    expect(match({ name: "Sonos Amp Rack", barcode: null })).toBeNull();
    expect(match({ name: "Sonos Amp++", barcode: null })).toBeNull();
    for (const choices of [[amp, { ...amp, id: "another" }], [{ ...amp, isActive: false }], [{ ...amp, unit: "ft" }]]) {
      expect(inventoryCatalogMatcher(choices)({ name: "Sonos Amp", barcode: null })).toBeNull();
    }
  });

  it("only suggests a single cable of the right brand, type and exact length", () => {
    const match = inventoryCatalogMatcher([cable]);
    const item = { name: "Binary 1.5M HDMI", barcode: null };
    expect(match(item)).toMatchObject({ status: "suggested", product: { id: cable.id } });
    expect(inventoryCatalogMatcher([{ ...cable, model: "1.5M HDMI" }])(item)?.status).toBe("suggested");
    for (const name of ["Binary 15M HDMI", "Binary HDMI 1.5 ft", "Other 1.5m HDMI", "Binary 1.5M HDMI adapter"]) {
      expect(match({ name, barcode: null })).toBeNull();
    }
    expect(inventoryCatalogMatcher([cable, { ...cable, id: "b4" }])(item)).toBeNull();
  });
});

describe("Inventory catalog links", () => {
  beforeEach(resetInventory);
  async function setup(role = "technician") {
    const user = await createUser({ email: "stock@example.test", role });
    const client = await loggedIn(user.email);
    const [location] = await db.insert(locations).values({ name: "Storage" }).returning();
    const [folder] = await db.insert(folders).values({ name: "Equipment", locationId: location.id }).returning();
    const [product] = await db.insert(products).values({
      brand: "Sonos", model: "AMP", name: "Sonos Amp Sonos-Amp", partNumber: "Sonos-Amp",
      productUrl: "https://user:password@example.org", unitCostCents: 100,
    }).returning();
    const [item] = await db.insert(items).values({ folderId: folder.id, category: "device", name: "Sonos Amp", quantity: 0 }).returning();
    const url = "/api/inventory/items/" + item.id;
    return { user, client, location, folder, product, item, url };
  }

  it("reads active canonical titles, searches all pages by current and stock names, and keeps stock unchanged", async () => {
    const { client, folder, product, item, url } = await setup();
    await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at)
      values ('protech','ProTech','{}','now','now')`);
    await db.execute(sql`insert into proposals.products(id,tenant_id,core_product_id,name,sku,sku_norm,pricing_status,search_text,created_at,updated_at)
      values ('curated','protech',${product.id},'Sonos Amplifier','Sonos-Amp','sonos-amp','verified','','now','now')`);
    const read = async () => (await client.get(url).expect(200)).body;
    const manager = await createUser({ email: "catalog@example.test", role: "admin" });
    const directory = await loggedIn(manager.email);
    const list = async (q: string) => (await directory.get("/api/crm/products").query({ q }).expect(200)).body.items;
    const row = await read();
    expect(await list("Amplifier")).toMatchObject([{ displayName: row.catalog.product.name, name: product.name }]);
    expect(row).toMatchObject({ name: "Sonos Amp", quantity: 0, area: "stock", catalog: {
      status: "linked", source: "exact", product: { id: product.id, name: "Sonos Amplifier", productUrl: null },
    } });
    expect(Object.keys(row.catalog.product).sort()).toEqual(["brand", "category", "id", "isActive", "model", "name", "productUrl", "sku"]);
    await db.insert(items).values(Array.from({ length: 101 }, () => ({ folderId: folder.id, name: item.name, category: "device" as const })));
    const search = async (query: string) => (await client.get("/api/inventory/items/search?" + query).expect(200)).body;
    const page = await search("q=amplifier&limit=100");
    const last = await search("q=amplifier&limit=100&offset=100");
    expect(page).toHaveLength(100);
    expect(last).toHaveLength(2);
    expect(new Set([...page, ...last].map(row => row.id)).size).toBe(102);
    await db.execute(sql`update proposals.products set name='Audio Player' where id='curated'`);
    expect((await read()).catalog.product.name).toBe("Audio Player");
    expect(await search("q=sonos%20amp&limit=1")).toHaveLength(1);
    expect(await search("q=amplifier")).toHaveLength(0);
    await db.execute(sql`update proposals.products set unit='pair' where id='curated'`);
    expect((await read()).catalog).toBeNull();
    await db.execute(sql`update proposals.products set is_active=false where id='curated'`);
    expect((await read()).catalog.product.name).toBe("Sonos AMP");
    expect(await list("Sonos-Amp")).toMatchObject([{ displayName: "Sonos AMP", partNumber: product.partNumber }]);
    await db.execute(sql`update proposals.products set is_active=true, unit='ea' where id='curated'`);
    await db.update(products).set({ name: "Sonos Amp", nameOverride: true }).where(eq(products.id, product.id));
    expect((await read()).catalog.product.name).toBe("Sonos Amp");
    expect(await list("Sonos-Amp")).toMatchObject([{ displayName: "Sonos Amp" }]);
    expect(await search("q=sonos-amp&limit=1")).toHaveLength(1);
    expect(await db.select().from(inventoryCatalogLinks)).toEqual([]);
    expect(await db.select().from(items).where(eq(items.id, item.id))).toEqual([item]);
  });

  it("keeps opt-outs, authorizes one explicit association and never reassigns a deleted product", async () => {
    const { client, item, user, product, url } = await setup();
    const change = (productId: string | null) => client.patch(url + "/catalog").send({ productId }).expect(200);
    const read = async () => (await client.get(url).expect(200)).body.catalog;
    const dismissed = await change(null);
    await change(null);
    expect(await read()).toEqual(dismissed.body.catalog);
    expect(await read()).toMatchObject({ status: "standalone", product: null, dismissedCandidate: { id: product.id } });
    await change(product.id);
    expect(await read()).toMatchObject({ status: "linked", source: "manual", product: { id: product.id } });
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, item.id)).orderBy(auditLogs.createdAt);
    expect(audit).toMatchObject([
      { userId: user.id, beforeValues: { catalog: { source: "exact" } }, afterValues: { source: "ui", catalog: { status: "standalone" } } },
      { userId: user.id, afterValues: { catalog: { source: "manual" } } },
    ]);
    await db.delete(products).where(eq(products.id, product.id));
    await db.insert(products).values({ name: "New Amp", brand: "Sonos", model: "Amp" });
    expect(await read()).toMatchObject({ status: "standalone", product: null });
    expect(await db.select().from(items).where(eq(items.id, item.id))).toEqual([item]);
  });

  it("accepts one concurrent Undo and rejects stale quantities, versions and mixed edits without a second audit", async () => {
    const { client, item, url } = await setup();
    const initial = (await client.get(url).expect(200)).body;
    const undo = { quantity: 1, expectedQuantity: 0, expectedUpdatedAt: initial.updatedAt };
    await client.patch(url).send({ ...undo, name: "Changed" }).expect(400);
    await client.patch(url).send({ ...undo, expectedQuantity: 2 }).expect(409);
    await client.patch(url).send({ ...undo, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }).expect(409);
    const attempts = await Promise.all([client.patch(url).send(undo), client.patch(url).send(undo)]);
    expect(attempts.map(result => result.status).sort()).toEqual([200, 409]);
    expect((await client.get(url).expect(200)).body).toMatchObject({ quantity: 1, name: item.name });
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, item.id));
    expect(audit.map(log => log.afterValues)).toEqual([{ quantity: 1 }]);
  });

  it("rejects viewers, other stock writes, inactive products and project reservations", async () => {
    const { client, item, product, location, url } = await setup("virtual_assistant");
    const link = url + "/catalog";
    const body = { productId: product.id };
    await client.patch(link).send(body).expect(403);
    const editor = await createUser({ email: "editor@example.test", role: "technician" });
    const edit = await loggedIn(editor.email);
    await edit.patch(link).send({ ...body, quantity: 7 }).expect(400);
    await edit.patch(link).send({}).expect(400);
    await db.update(products).set({ isActive: false }).where(eq(products.id, product.id));
    await edit.patch(link).send(body).expect(404);
    await db.update(products).set({ isActive: true }).where(eq(products.id, product.id));
    await db.update(items).set({ variantLabel: "White" }).where(eq(items.id, item.id));
    expect((await client.get(url).expect(200)).body.catalog).toBeNull();
    await db.update(items).set({ variantLabel: null }).where(eq(items.id, item.id));
    await db.update(locations).set({ name: "Projects" }).where(eq(locations.id, location.id));
    expect((await client.get(url).expect(200)).body).toMatchObject({ catalog: null, area: "projects" });
    await edit.patch(link).send(body).expect(400);
    expect(await db.select().from(inventoryCatalogLinks)).toEqual([]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.entityId, item.id))).toEqual([]);
  });
});
