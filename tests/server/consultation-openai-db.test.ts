import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { setConsultationDeps, processConsultation } from '../../server/proposals/consultations/process';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { checkSalesKey, pasteKey } from '../../server/proposals/consultations/settings';
import { consultations } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { products } from '@shared/schema';
import { db, resetDb } from './helpers';
import { normalizeKey, searchTextFor } from '../../server/proposals/services/catalog';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { draftProduct } from '../../server/proposals/consultations/catalog';
import { draftWithOpenAI, sampleDraft } from '../../server/proposals/consultations/openai-draft';

// Real Proposals + core catalog queries, with only the OpenAI response simulated.
async function seed(id: string, name: string, sku: string, manufacturer = 'UniFi', opts: {
  active?: boolean; discontinued?: boolean; status?: string; tenant?: string; linked?: boolean;
} = {}) {
  const core = opts.linked === false ? null : (await db.insert(products).values({
    name, brand: manufacturer, partNumber: sku, isActive: opts.active ?? true, isDiscontinued: opts.discontinued ?? false,
  }).returning())[0]!.id;
  const fields = { name, sku, manufacturer, category: 'Equipment', model: '', supplier: 'Private distributor', supplierSku: 'supplier-secret', description: 'Private dealer notes' };
  await db.execute(sql`insert into proposals.products
    (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, category, cost_cents, price_cents, labor_hours, taxable,
      description, supplier, supplier_sku, pricing_status, search_text, created_at, updated_at, core_product_id)
    values (${id}, ${opts.tenant ?? 'protech'}, ${name}, ${sku}, ${normalizeKey(sku)}, ${manufacturer}, ${normalizeKey(manufacturer)},
      ${fields.category}, 21900, 57935, 1.25, 1, ${fields.description}, ${fields.supplier}, ${fields.supplierSku}, ${opts.status ?? 'verified'},
      ${searchTextFor(fields)}, '2026-01-01', '2026-01-01', ${core})`);
}

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`insert into proposals.tenants (id, name, company, created_at, updated_at)
    values ('protech', 'ProTech', '{}', '2026-01-01', '2026-01-01'), ('other', 'Other', '{}', '2026-01-01', '2026-01-01')`);
});

async function draft(quote: string, productId: string, rulesText = '', midway?: () => Promise<unknown>) {
  const fetch = vi.fn(async (_url: string, _opts?: RequestInit) => {
    await midway?.();
    const answer = { items: [{ productId, quote, quantity: 2, room: 'Kitchen' }], questions: [], assumptions: [] };
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] });
  });
  const result = await draftWithOpenAI({
    db, fetch, apiKey: 'fake', timeoutMs: 15000, rulesText,
    consultation: { source: 'plaud', title: '[Sales] Review', transcript: quote + ' My budget is $5000.', segments: [] },
  });
  const payload = String(fetch.mock.calls[0]![1]?.body);
  expect(payload).not.toMatch(/21900|57935|30660|5000|1\.25|supplier-secret|Private distributor|Private dealer notes/);
  expect(JSON.parse(payload).instructions).not.toContain('Preferred product:');
  return { ...result, catalog: JSON.parse(JSON.parse(payload).input).products };
}

describe('OpenAI consultation catalog grounding (Postgres)', () => {
  it('routes a tagged consultation to a grounded, unassigned draft and holds it for client selection', async () => {
    vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    resetEnvCache();
    try {
      await seed('current', 'UniFi Door Hub', 'UA-Hub-Door');
      await pasteKey(db, 'openai', 'sk-test-only-key-1234567890', null);
      await checkSalesKey(db, async () => ({ passed: true }));
      const quote = 'Install two UniFi Door Hubs in the Kitchen.';
      const { consultation } = await fileRecording(db, normalizePlaudPayload({ id: 'p', title: '[Sales] New work', transcript: quote, summary:'Kitchen door control with two hubs.' }), 'zapier');
      const answer = {title:'Door control',summary:'Door controls for the kitchen.',scope:'Install and configure two door hubs.',items: [{ productId: 'current', citations:[quote], quantity: 2, room: 'Kitchen',system:'Security',basis:'requested',reason:'' }], questions: [], assumptions: [] };
      const fetch = vi.fn(async () => Response.json({ status: 'completed',usage:{input_tokens:263,output_tokens:127}, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] }));
      setConsultationDeps({ fetch });
      await processConsultation(db, consultation.id);
      await processConsultation(db, consultation.id);
      expect(fetch).toHaveBeenCalledTimes(1);
      const [saved] = await db.select().from(consultations);
      expect(saved).toMatchObject({ status: 'needs_person', quoteId: null, draft: { lines: [{ room: 'Kitchen', productId: 'current', quantity: 2, priceCents: 30660 }] } });
    } finally { vi.unstubAllEnvs(); resetEnvCache(); setConsultationDeps(null); }
  });

  it('retrieves the exact SKU, prices locally and excludes samples, inactive items, discontinued products and other tenants', async () => {
    await seed('current', 'UniFi Door Hub', 'UA-Hub-Door');
    await seed('sample', 'UniFi Door Hub', 'UA-Hub-Door-S', 'UniFi', { status: 'sample' });
    await seed('retired', 'UniFi Door Hub', 'UA-Hub-Door-D', 'UniFi', { discontinued: true });
    await seed('inactive', 'UniFi Door Hub', 'UA-Hub-Door-I', 'UniFi', { active: false });
    await seed('other', 'UniFi Door Hub', 'UA-Hub-Door', 'UniFi', { tenant: 'other' });
    const { plan, catalog } = await draft('Add 2 UA-Hub-Door in the Kitchen.', 'current');
    expect(catalog).toEqual([{ id: 'current', manufacturer: 'UniFi', name: 'UniFi Door Hub', model: '', sku: 'UA-Hub-Door', category: 'Equipment' }]);
    expect(plan.lines).toMatchObject([{ productId: 'current', priceCents: 30660, costCents: 21900, laborHoursPerUnit: 1.25, taxable: true }]);
  });

  it('keeps images local to the draft and prefers the curated photo to the exact linked catalog photo', async () => {
    await seed('hub', 'UniFi Door Hub', 'UA-Hub-Door');
    const text = 'Install two Door Hubs in the Kitchen.';
    const url = 'https://example.test/images/door-hub.jpg';
    await db.execute(sql`update core.products set image_url = ${url}`);
    const first = await draft(text, 'hub');
    expect(JSON.stringify(first.catalog)).not.toContain(url);
    expect(first.plan.lines[0]?.imageUrl).toBe(url);
    expect((await draftProduct(db, DEFAULT_BUSINESS_RULES, 'hub'))?.imageUrl).toBe(url);
    await db.execute(sql`update core.products set image_url = '/api/assets/not-a-core-url'`);
    expect((await draft(text, 'hub')).plan.lines[0]?.imageUrl).toBe('');
    await db.execute(sql`update core.products set image_url = ${url}`);
    await db.execute(sql`update proposals.products set image_url = '/api/assets/as_hub'`);
    expect((await draft(text, 'hub')).plan.lines[0]?.imageUrl).toBe('/api/assets/as_hub');
    expect((await draftProduct(db, DEFAULT_BUSINESS_RULES, 'hub'))?.imageUrl).toBe('/api/assets/as_hub');
  });

  it('accepts an unambiguous spoken product name without its brand and rechecks availability after generation', async () => {
    await seed('current', 'UniFi Door Hub', 'UA-Hub-Door');
    const text = 'Install two Door Hubs in the Kitchen.';
    const { plan } = await draft(text, 'current');
    expect(plan.lines).toMatchObject([{ productId: 'current', quantity: 2 }]);
    const stale = await draft(text, 'current', '', () => db.execute(sql`update core.products set is_active = false`));
    expect(stale.plan.lines).toHaveLength(0);
    expect(stale.plan.openQuestions.length).toBeGreaterThan(0);
  });

  it('requires an explicit, unique preferred SKU before accepting a generic spoken request', async () => {
    await seed('standard', 'Origin Acoustics Director D65', 'D65', 'Origin Acoustics', { linked: false });
    await seed('premium', 'Origin Acoustics Director D85', 'D85', 'Origin Acoustics', { linked: false });
    const text = 'Install two ceiling speakers in the Kitchen.';
    const rule = 'Preferred product: ceiling speaker = Origin Acoustics | D65';
    const ok = await draft(text, 'standard', rule);
    expect(ok.catalog).toContainEqual(expect.objectContaining({ id: 'standard', preferredFor: ['ceiling speaker'] }));
    expect(ok.plan.lines).toMatchObject([{ productId: 'standard', priceCents: 57935 }]);
    for (const rules of ['', 'Prefer Origin Acoustics speakers.', rule + '\nPreferred product: ceiling speaker = Origin Acoustics | D85']) {
      const result = await draft(text, 'standard', rules);
      expect(result.plan.lines).toHaveLength(0);
      expect(result.plan.openQuestions.length).toBeGreaterThan(0);
    }
    expect((await draft(text, 'premium', rule)).plan.lines).toHaveLength(0);
  });
});


describe('Read-only smoke check', () => {
  it('sends a fixed synthetic transcript with a single reviewed identity, excludes optional items, and saves nothing', async () => {
    await seed('speaker', 'Director D65', 'D65', 'Origin Acoustics');
    await seed('other', 'Director D85', 'D85', 'Origin Acoustics');
    const fetch = vi.fn(async (_url: string, _opts?: RequestInit) => {
      const { products, transcript } = JSON.parse(JSON.parse(String(_opts?.body)).input);
      const item = { room: 'Den', productId: products[0].id, quantity: 2, quote: transcript[0] };
      return Response.json({
        status: 'completed', output: [
          { type: 'reasoning', summary: [] },
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ items: [item], questions: [], assumptions: [] }) }] },
        ],
      });
    });
    vi.stubGlobal('fetch', fetch);
    try {
      const result = await sampleDraft(db, 'fake');
      expect(result).toMatchObject({ ok: true, passed: true, lines: 1, questions: 0 });
      expect(fetch).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetch.mock.calls[0]![1]?.body));
      expect(body).toMatchObject({ store: false, prompt_cache_options: { mode:'explicit' }, max_output_tokens: 2500 });
      const sent = JSON.parse(body.input);
      expect(sent.products).toHaveLength(1);
      expect(sent.transcript.join(' ')).toMatch(/Install two .* in the Den.*already owns the TV.*hypothetical/);
      expect(body.input).not.toMatch(/21900|57935|supplier-secret|Private distributor|Private dealer notes/);
      const rows = await db.execute(sql`select (select count(*) from proposals.consultations)::int as recordings,
        (select count(*) from proposals.quotes)::int as quotes, (select count(*) from proposals.consultation_runs)::int as runs`);
      expect(rows.rows[0]).toEqual({ recordings: 0, quotes: 0, runs: 0 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails without a reviewed product before contacting the provider', async () => {
    await seed('sample', 'UniFi Hub', 'UA-Hub', 'UniFi', { status: 'sample' });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(sampleDraft(db, 'fake')).rejects.toThrow(/No suitable verified equipment/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
