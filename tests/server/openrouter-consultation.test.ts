import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { routerDefaults } from '@shared/openrouter';
import { consultations } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { saveSettings, routerStatus } from '../../server/openrouter/settings';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { processConsultation, setConsultationDeps } from '../../server/proposals/consultations/process';
import { checkSalesKey, pasteKey } from '../../server/proposals/consultations/settings';
import { os } from '../../server/proposals/os/context';
import { db, resetDb } from './helpers';

it('keeps uncertain variants and manufacturer research separate from priced Sales lines across a full PLAUD intake', async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 17).toString('base64'));
  resetEnvCache();
  try {
    await os();
    const door = 'Install two UniFi Door Hubs in the Kitchen.';
    const theta = 'Install two UniFi AI Theta cameras in the Upstairs Gallery.';
    const remote = 'Install a Control four Halo remote in the Den.';
    const turret = 'Add a black UniFi turret camera outside the junction box.';
    const transcript = [door, theta, remote, turret].join(' ');
    const summary = 'Private recap. Check the camera variants and the remote.';
    await db.execute(sql`with item as (insert into core.products (name, brand, part_number)
      values ('UniFi Door Hub', 'UniFi', 'UA-Hub-Door') returning id)
      insert into proposals.products
      (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, category, cost_cents,
       price_cents, labor_hours, taxable, pricing_status, search_text, created_at, updated_at, core_product_id)
      select 'current','protech','UniFi Door Hub','UA-Hub-Door','uahubdoor','UniFi','unifi','Equipment',
        21900,57935,1.25,1,'verified','unifi door hub ua hub door','2026-01-01','2026-01-01',id from item`);

    const outbound: string[] = [];
    vi.stubGlobal('fetch', async (url: string, req?: RequestInit) => {
      if (url === 'https://openrouter.ai/api/v1/key') return Response.json({ data: { usage: 0 } });
      if (url === 'https://openrouter.ai/api/v1/credits') return Response.json({ data: { total_credits: 10, total_usage: 0 } });
      if (url !== 'https://openrouter.ai/api/v1/responses') throw new Error('Unexpected provider');
      const body = String(req?.body);
      outbound.push(body);
      if (!body.includes('Theta')) return new Response(null, { status: 429 });
      const content = JSON.stringify({ manufacturer: 'Ubiquiti', name: 'AI Theta', sku: 'UVC-AI-Theta',
        description: 'Camera kit', priceCents: 29900 });
      return Response.json({ usage: { cost: 0.008 }, output: [
        { type: 'message', content: [{ type: 'output_text', text: content, annotations: [
          { type: 'url_citation', url: 'https://store.ui.com/us/en/products/uvc-ai-theta' },
        ] }] },
      ] });
    });
    await saveSettings(db, { ...routerDefaults, enabled: true }, 'sk-or-v1-0123456789abcdef0123456789abcdef');
    await pasteKey(db, 'openai', 'sk-test-only-key-1234567890', null);
    await checkSalesKey(db, async () => ({ passed: true }));
    const answer = {
      title: 'Specialty equipment', summary: 'Door access', scope: 'Door access and cameras',
      items: [{ productId: 'current', citations: [door], quantity: 2, room: 'Kitchen', system: 'Security', basis: 'requested', reason: '' }],
      searches: [
        { query: 'UniFi AI Theta camera', quantity: 2, room: 'Upstairs Gallery', evidence: theta },
        { query: 'Control4 Halo remote', quantity: 1, room: 'Den', evidence: remote },
        { query: 'UniFi black outdoor turret camera', quantity: 1, room: null, evidence: turret },
      ],
      questions: [], assumptions: [],
    };
    const sales = vi.fn(async () => Response.json({ status: 'completed', usage: { input_tokens: 300, output_tokens: 170 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] }));
    setConsultationDeps({ fetch: sales });
    const { consultation } = await fileRecording(db, normalizePlaudPayload({
      id: 'specialty-pilot', title: '[Sales] New work', transcript, summary,
    }), 'zapier');
    await processConsultation(db, consultation.id);
    await processConsultation(db, consultation.id);
    const [saved] = await db.select().from(consultations);
    expect(saved.status, saved.statusReason ?? '').toBe('needs_person');
    expect(saved.draft?.lines).toMatchObject([{ productId: 'current', priceCents: 30660, quantity: 2 }]);
    expect(outbound.join(' ')).not.toMatch(/Upstairs Gallery|recap|junction box|Kitchen|57935|21900|30660|specialty-pilot/i);
    expect(outbound.filter(body => body.includes('Theta'))).toHaveLength(1);
    expect(saved.draft?.pendingProducts).toHaveLength(3);
    expect(saved.draft?.pendingProducts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sku: 'UVC-AI-Theta', status: 'needs_price', quantity: 2, referencePriceCents: 29900 }),
      expect.objectContaining({ query: expect.stringMatching(/halo/i) }),
      expect.objectContaining({ query: expect.stringMatching(/turret/i) }),
    ]));
    const { rows } = await db.execute(sql`select sku,pricing_status,price_cents::int from proposals.products where sku='UVC-AI-Theta'`);
    expect(rows).toMatchObject([{ sku: 'UVC-AI-Theta', pricing_status: 'needs_price', price_cents: 0 }]);
    expect((await routerStatus(db)).spentMicros).toBe(8000);
  } finally {
    setConsultationDeps(null);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetEnvCache();
  }
});
