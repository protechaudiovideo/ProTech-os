import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guessMapping } from '@shared/proposals/priceSheet';
import { parseDelimited } from '@shared/proposals/csv';
import { api, makeEnv, makeOwner, run, TEST_ORIGIN, type TestEnv, type TestOwner , appRequest } from './helpers';

function envWithAssets() {
  return makeEnv({ env: { ASSET_STORAGE_DIR: mkdtempSync(join(tmpdir(), 'fl-assets-')) } });
}

async function batch(env: TestEnv, owner: TestOwner, products: unknown[], extra: Record<string, unknown> = {}) {
  return api(env, owner, 'POST', '/api/catalog', { products, ...extra });
}

async function reviewedBatch(env: TestEnv, owner: TestOwner, products: Record<string, unknown>[]) {
  const preview = await batch(env, owner, products, { preview: true, updatePrices: true });
  const reviewed = products.map((entry, i) => {
    const match = preview.body.preview[i].match;
    return match ? { ...entry, id: match.id, expectedUpdatedAt: match.updatedAt } : entry;
  });
  return batch(env, owner, reviewed, { updatePrices: true });
}

async function upload(env: TestEnv, owner: TestOwner | null, path: string, bytes: Uint8Array, name: string, type = 'application/octet-stream') {
  const fd = new FormData();
  fd.append('file', new File([bytes.slice().buffer as ArrayBuffer], name, { type }));
  const headers: Record<string, string> = { origin: TEST_ORIGIN };
  if (owner) headers.cookie = owner.cookie;
  const res = await appRequest(env, path, { method: 'POST', headers, body: fd });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function product(env: TestEnv, owner: TestOwner, id: string) {
  return await env.ctx.db.prepare('SELECT * FROM products WHERE tenant_id = ? AND id = ?').get(owner.tenantId, id) as Record<string, unknown>;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

describe('catalog batch import', () => {
  it('prices UniFi from cost once and holds products without cost for review', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const hub = { name: 'Hub', manufacturer: 'UniFi', sku: 'HUB', costCents: 21_900, priceCents: 21_900 };
    const result = await batch(env, owner, [hub, { ...hub, sku: 'MISSING', costCents: 0 }]);
    expect(result.body.products[0]).toMatchObject({ priceCents: 30_660, pricingStatus: 'verified' });
    expect(result.body.products[1].pricingStatus).toBe('needs_price');
    const again = await batch(env, owner, [{ ...hub, priceCents: 30_660 }]);
    expect(again.body.products[0].priceCents).toBe(30_660);
  });

  it('adds new rows, marks missing prices needs_price, and records import history', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const r = await batch(
      env,
      owner,
      [
        { name: 'Amp', sku: 'AMP-1', manufacturer: 'Sonos', priceCents: 69_900, costCents: 45_000, rowNumber: 2, defaults: { category: 'Audio' } },
        { name: 'Mystery', sku: 'MYS-1', manufacturer: 'Acme', rowNumber: 3 },
      ],
      { importName: 'TEST sheet', totalRows: 2, final: true },
    );
    expect(r.status).toBe(200);
    expect(r.body.added).toBe(2);
    const [amp, mys] = r.body.products;
    expect(amp.pricingStatus).toBe('verified');
    expect(amp.category).toBe('Audio');
    expect(mys.pricingStatus).toBe('needs_price');
    expect(mys.priceCents).toBe(0);
    const hist = await api(env, owner, 'GET', '/api/catalog/imports');
    expect(hist.body.imports[0]).toMatchObject({ name: 'TEST sheet', added: 2, updated: 0, status: 'completed', rowCount: 2 });
  });

  it('partial sheets preserve existing values; explicit zero differs from blank; defaults never overwrite', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const first = await batch(env, owner, [
      { name: 'Amp', sku: 'AMP-1', manufacturer: 'Sonos', priceCents: 69_900, costCents: 45_000, laborHours: 1.5, taxable: true, imageUrl: 'https://example.com/amp.png', description: 'Original', category: 'Audio' },
    ]);
    const id = first.body.products[0].id;
    // Price-only partial update (no cost/image/hours/taxable columns) + defaults that must not apply to existing rows.
    const second = await reviewedBatch(env, owner, [{ sku: 'amp-1', manufacturer: 'SONOS', priceCents: 74_900, defaults: { category: 'Changed', supplier: 'Dist' } }]);
    expect(second.body).toMatchObject({ added: 0, updated: 1 });
    const p = await product(env, owner, id);
    expect(p).toMatchObject({ price_cents: 74_900, cost_cents: 45_000, labor_hours: 1.5, taxable: 1, image_url: 'https://example.com/amp.png', description: 'Original', category: 'Audio', supplier: '' });
    // Blank price keeps the approved price; explicit zero cost is applied.
    await reviewedBatch(env, owner, [{ sku: 'AMP-1', manufacturer: 'Sonos', costCents: 0 }]);
    expect(await product(env, owner, id)).toMatchObject({ price_cents: 74_900, cost_cents: 0, pricing_status: 'verified' });
  });

  it('matches by unique SKU without manufacturer and rejects ambiguous SKUs', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await batch(env, owner, [
      { name: 'A', sku: 'DUP', manufacturer: 'Alpha', priceCents: 100 },
      { name: 'B', sku: 'DUP', manufacturer: 'Beta', priceCents: 200 },
      { name: 'C', sku: 'ONLY', manufacturer: 'Gamma', priceCents: 300 },
    ]);
    const ok = await reviewedBatch(env, owner, [{ sku: 'only', priceCents: 350 }]);
    expect(ok.body).toMatchObject({ added: 0, updated: 1 });
    const amb = await batch(env, owner, [{ sku: 'DUP', priceCents: 1, rowNumber: 9 }]);
    expect(amb.status).toBe(422);
    expect(amb.body.error.message).toMatch(/Row 9: .*matches several products/);
  });

  it('explicit IDs must be owned (cross-tenant → 404) and a failing batch commits nothing', async () => {
    const env = await makeEnv();
    const a = await makeOwner(env);
    const b = await makeOwner(env);
    const created = await batch(env, a, [{ name: 'Secret', sku: 'SEC', manufacturer: 'A', priceCents: 1 }]);
    const foreignId = created.body.products[0].id;
    const r = await batch(env, b, [
      { name: 'Fine', sku: 'FINE', priceCents: 5, rowNumber: 2 },
      { id: foreignId, sku: 'SEC', priceCents: 0, rowNumber: 3 },
    ]);
    expect(r.status).toBe(404);
    expect(r.body.error.message).toMatch(/Row 3/);
    expect((await env.ctx.db.prepare('SELECT COUNT(*) n FROM products WHERE tenant_id = ?').get(b.tenantId) as { n: number }).n).toBe(0);
    expect((await product(env, a, foreignId)).price_cents).toBe(1);
  });

  it('unreviewed prices do not approve products', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const r = await batch(env, owner, [{ name: 'X', sku: 'X1', priceCents: 1000 }], { pricesReviewed: false });
    expect(r.body.products[0]).toMatchObject({ priceCents: 1000, pricingStatus: 'needs_price' });
  });

  it('enforces batch size and validation', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const many = Array.from({ length: 101 }, (_, i) => ({ name: `P${i}`, sku: `S${i}` }));
    expect((await batch(env, owner, many)).status).toBe(422);
    expect((await batch(env, owner, [{ name: 'Bad', sku: 'B', priceCents: -1 }])).status).toBe(422);
    expect((await batch(env, owner, [{ name: 'Bad', sku: 'B', imageUrl: 'javascript:alert(1)' }])).status).toBe(422);
    expect((await batch(env, owner, [{ name: 'Bad', sku: 'B', imageUrl: 'data:image/png;base64,AAA' }])).status).toBe(422);
    expect((await batch(env, owner, [{ name: 'Bad', sku: 'B', imageUrl: '//evil.example/x.png' }])).status).toBe(422);
    expect((await batch(env, owner, [{ name: 'Bad', sku: 'B', unknownField: 1 }])).status).toBe(422);
    const wrongType = await api(env, owner, 'POST', '/api/catalog', 'x', { 'content-type': 'text/plain' });
    expect(wrongType.status).toBe(415);
  });

  it('supports 10,000 products: updates at capacity work, inserts fail clearly', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const now = new Date().toISOString();
    const ins = env.ctx.db.prepare(
      "INSERT INTO products (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, pricing_status, search_text, price_cents, created_at, updated_at) VALUES (?,?,?,?,?,?,?,'verified',?,100,?,?)",
    );
    await env.ctx.db.exec(
      `INSERT INTO products (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, pricing_status, search_text, price_cents, created_at, updated_at)
       SELECT 'pr_bulk' || i, '${owner.tenantId}', 'Bulk ' || i, 'B-' || i, 'b-' || i, 'Bulkco', 'bulkco', 'verified', 'bulk ' || i || ' b-' || i || ' bulkco', 100, '${now}', '${now}'
       FROM generate_series(0, 9999) AS i`,
    );
    void ins;
    const page = await api(env, owner, 'GET', '/api/catalog?offset=9990&limit=60');
    expect(page.body.total).toBe(10_000);
    expect(page.body.products).toHaveLength(10);
    const search = await api(env, owner, 'GET', '/api/catalog?q=bulk%209999');
    expect(search.body.products.map((p: { id: string }) => p.id)).toEqual(['pr_bulk9999']);
    const upd = await reviewedBatch(env, owner, [{ sku: 'B-5', manufacturer: 'Bulkco', priceCents: 555 }]);
    expect(upd.status).toBe(200);
    expect(upd.body.updated).toBe(1);
    const add = await reviewedBatch(env, owner, [{ sku: 'B-6', manufacturer: 'Bulkco', priceCents: 1 }, { name: 'Overflow', sku: 'NEW-1', priceCents: 1, rowNumber: 3 }]);
    expect(add.status).toBe(422);
    expect(add.body.error.message).toMatch(/Row 3: .*10,000-product capacity/);
    // The whole batch rolled back, including the valid update in it.
    expect((await product(env, owner, 'pr_bulk6')).price_cents).toBe(100);
    const manual = await api(env, owner, 'POST', '/api/workspace', {
      command: { type: 'product.save', product: { name: 'Manual', sku: 'MAN-1', priceCents: 1, pricingStatus: 'verified' } },
      revision: 0,
    });
    expect(manual.status).toBe(422);
    // Export retrieves every page.
    const exp = await appRequest(env, '/api/catalog/export.csv', { headers: { cookie: owner.cookie } });
    expect(exp.headers.get('x-record-count')).toBe('10000');
    expect(parseDelimited(await exp.text()).length).toBe(10_001);
  }, 60_000);
});

describe('catalog search, export and template', () => {
  it('keeps editable source hours separate from quote defaults in search, detail and export', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const result = await batch(env, owner, [
      { name: 'Bridge driver', manufacturer: 'Control4', sku: 'Bond Bridge Driver', laborHours: 0, priceCents: 4500 },
      { name: 'Bulk Cat 6 Cable', manufacturer: 'Test', sku: 'Cable1000', laborHours: 5, priceCents: 2500 },
    ]);
    const [driver, wire] = result.body.products;
    const expected = { laborHours: 0, laborHoursPerUnit: 1, deviceLabor: { installMinutes: 0, programmingMinutes: 60 } };
    expect(driver).toMatchObject(expected);
    expect(wire).toMatchObject({ laborHours: 5, laborHoursPerUnit: 0 });
    expect(wire.deviceLabor).toBeUndefined();
    const page = await api(env, owner, 'GET', '/api/catalog?q=Bridge');
    expect(page.body.products.find((p: { id: string }) => p.id === driver.id)).toMatchObject(expected);
    expect((await api(env, owner, 'GET', '/api/catalog/products/' + driver.id)).body).toMatchObject(expected);
    const csv = await appRequest(env, '/api/catalog/export.csv', { headers: { cookie: owner.cookie } });
    const rows = parseDelimited(await csv.text());
    const source = guessMapping(rows[0].cells).laborHours!;
    const row = rows.find(r => r.cells[0] === driver.id)!.cells;
    expect(row[source]).toBe('0');
    expect(row.slice(-3)).toEqual(['1', '0', '60']);
    expect(rows.find(r => r.cells[0] === wire.id)!.cells.slice(-3)).toEqual(['0', '', '']);
    expect((await product(env, owner, driver.id)).labor_hours).toBe(0);
  });

  it('escapes LIKE metacharacters', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await batch(env, owner, [
      { name: 'Plain speaker', sku: 'SPK-1', priceCents: 1 },
      { name: '100% cotton cable', sku: 'CAB_1', priceCents: 1 },
    ]);
    const pct = await api(env, owner, 'GET', '/api/catalog?q=%25');
    expect(pct.body.products.map((p: { name: string }) => p.name)).toEqual(['100% cotton cable']);
    const underscore = await api(env, owner, 'GET', '/api/catalog?q=_');
    expect(underscore.body.total).toBe(1);
  });

  it('exports CSV with formula neutralization and round-trippable IDs', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await batch(env, owner, [{ name: '=HYPERLINK("http://evil")', sku: '+SKU', manufacturer: '@mfr', description: '-desc, with comma', priceCents: 123_456 }]);
    const res = await appRequest(env, '/api/catalog/export.csv', { headers: { cookie: owner.cookie } });
    expect(res.headers.get('content-type')).toMatch(/text\/csv/);
    const rows = parseDelimited(await res.text());
    expect(rows[0].cells.slice(0, 3)).toEqual(['Fieldline ID', 'Name', 'SKU']);
    const r = rows[1].cells;
    expect(r[1]).toBe(`'=HYPERLINK("http://evil")`);
    expect(r[2]).toBe("'+SKU");
    expect(r[3]).toBe("'@mfr");
    expect(r[6]).toBe('1234.56');
    expect(r[14]).toBe("'-desc, with comma");
    const tpl = await appRequest(env, '/api/catalog/template.csv', { headers: { cookie: owner.cookie } });
    expect(parseDelimited(await tpl.text())[0].cells).toContain('Install Hours');
  });

  it('requires authentication', async () => {
    const env = await makeEnv();
    expect((await api(env, null, 'GET', '/api/catalog')).status).toBe(401);
    expect((await api(env, null, 'GET', '/api/catalog/export.csv')).status).toBe(401);
    expect((await api(env, null, 'POST', '/api/catalog', { products: [] })).status).toBe(401);
  });
});

describe('manufacturer library', () => {
  it('lists curated entries, adds them as needs_price, and avoids duplicates', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const list = await api(env, owner, 'GET', '/api/catalog/library');
    expect(list.body.entries).toHaveLength(9);
    expect(list.body.entries.every((e: { imageUrl: string; sourceUrl: string }) => e.imageUrl.startsWith('https://') && e.sourceUrl.startsWith('https://'))).toBe(true);
    const add = await api(env, owner, 'POST', '/api/catalog/library/add', { ids: ['sonos-amp', 'ubiquiti-u7-pro'] });
    expect(add.status).toBe(200);
    expect(add.body.added).toHaveLength(2);
    expect(add.body.added.every((p: { pricingStatus: string; priceCents: number }) => p.pricingStatus === 'needs_price' && p.priceCents === 0)).toBe(true);
    const again = await api(env, owner, 'POST', '/api/catalog/library/add', { ids: ['sonos-amp'] });
    expect(again.body.added).toHaveLength(0);
    expect(again.body.skipped).toHaveLength(1);
    const after = await api(env, owner, 'GET', '/api/catalog/library');
    expect(after.body.entries.find((e: { id: string }) => e.id === 'sonos-amp').inCatalog).toBe(true);
    expect((await api(env, owner, 'POST', '/api/catalog/library/add', { ids: ['nope'] })).status).toBe(422);
  });

  it('agent-style priced search excludes needs_price library items', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await api(env, owner, 'POST', '/api/catalog/library/add', { ids: ['sonos-era-100'] });
    const priced = await api(env, owner, 'GET', '/api/catalog?pricedOnly=1&q=era');
    expect(priced.body.total).toBe(0);
  });
});

describe('assets', () => {
  it('accepts PNG/JPEG/WebP by magic bytes and serves them only to the owning tenant', async () => {
    const env = await envWithAssets();
    const a = await makeOwner(env);
    const b = await makeOwner(env);
    for (const [bytes, type] of [
      [PNG, 'image/png'],
      [JPEG, 'image/jpeg'],
      [WEBP, 'image/webp'],
    ] as const) {
      const r = await upload(env, a, '/api/assets', bytes, '../../evil name?.bin');
      expect(r.status).toBe(201);
      expect(r.body.contentType).toBe(type);
      expect(r.body.filename).not.toMatch(/[/\\?\s]/);
      const got = await appRequest(env, r.body.url, { headers: { cookie: a.cookie } });
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe(type);
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      expect(got.headers.get('content-security-policy')).toMatch(/default-src 'none'/);
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
      const cross = await appRequest(env, r.body.url, { headers: { cookie: b.cookie } });
      expect(cross.status).toBe(404);
      const anon = await appRequest(env, r.body.url);
      expect(anon.status).toBe(401);
    }
  });

  it('rejects SVG, spoofed types, empty and oversize files', async () => {
    const env = await envWithAssets();
    const a = await makeOwner(env);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await upload(env, a, '/api/assets', svg, 'x.svg', 'image/svg+xml')).status).toBe(422);
    expect((await upload(env, a, '/api/assets', new TextEncoder().encode('not a png'), 'x.png', 'image/png')).status).toBe(422);
    expect((await upload(env, a, '/api/assets', new Uint8Array(), 'x.png', 'image/png')).status).toBe(422);
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await upload(env, a, '/api/assets', big, 'big.png', 'image/png')).status).toBe(413);
    expect((await upload(env, null, '/api/assets', PNG, 'x.png')).status).toBe(401);
    const json = await api(env, a, 'POST', '/api/assets', { file: 'x' });
    expect(json.status).toBe(415);
  });

  it('product.save accepts uploaded asset paths and rejects unsafe image URLs', async () => {
    const env = await envWithAssets();
    const a = await makeOwner(env);
    const up = await upload(env, a, '/api/assets', PNG, 'amp.png');
    const ok = await run(env, a, { type: 'product.save', product: { name: 'Amp', sku: 'AMP', imageUrl: up.body.url, priceCents: 1, pricingStatus: 'verified' } });
    expect(ok.selectedId).toBeTruthy();
    await expect(run(env, a, { type: 'product.save', product: { name: 'Amp2', sku: 'AMP2', imageUrl: 'javascript:alert(1)' } })).rejects.toThrow();
  });

  it('parse endpoint accepts multipart files and enforces auth', async () => {
    const env = await envWithAssets();
    const a = await makeOwner(env);
    const r = await upload(env, a, '/api/catalog/parse', new TextEncoder().encode('Name,SKU,MSRP\nAmp,AMP,"$1,299.00"\n'), 'prices.csv', 'text/csv');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ format: 'csv', headers: ['Name', 'SKU', 'MSRP'], rows: [['Amp', 'AMP', '$1,299.00']], rowNumbers: [2], rowCount: 1 });
    expect((await upload(env, null, '/api/catalog/parse', new TextEncoder().encode('a,b\n1,2\n'), 'x.csv')).status).toBe(401);
  });
});
