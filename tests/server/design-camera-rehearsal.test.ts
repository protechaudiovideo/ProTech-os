import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { setProposalsContext } from '../../server/proposals';

it('checks an item-only machine suggestion and an agreed Pro model through the same private estimator', async () => {
  await resetDb();
  setProposalsContext(undefined);
  try {
    await os();
    const admin = await createUser({ email: 'camera-testing@example.com', role: 'admin' });
    const session = await loggedIn(admin.email);
    const token = (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: ['proposals:write'], name: 'Synthetic cameras' })
        .expect(201)
    ).body.token;
    await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,model,category,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at) values
    ('cam','protech','UniFi G6 Turret (White)','UniFi','UVC-G6-Turret-W','uvcg6turretw','G6 Turret','Surveillance > Cameras','verified','unifi turret camera g6',12500,22500,1,'2026','2026'),
    ('pro','protech','UniFi G6 Pro Turret','UniFi','UVC-G6-Pro-Turret','uvcg6proturret','G6 Pro Turret','Surveillance > Cameras','verified','unifi turret camera g6 pro',25000,45000,1,'2026','2026'),
    ('box','protech','UniFi Camera Junction Box (Black)','UniFi','UACC-Camera-JB-B','uacccamerajbb','Camera Junction Box | Black','Mounts','verified','unifi camera junction box black',2000,5000,0.25,'2026','2026')`);
    const provider = vi.fn(async () => {
      throw Error('External requests are disabled.');
    });
    vi.stubGlobal('fetch', provider);
    const camera = 'Supply one black UniFi G6 Pro Turret camera at the garden gate.';
    const box = 'Install a matching black camera junction box.';
    const transcript = camera + ' ' + box;
    const room = 'Garden gate';
    const reading = {
      title: 'Outdoor cameras',
      summary: 'Add a new view at the garden gate.',
      scope: transcript,
      assumptions: [],
      questions: [],
      items: [
        {
          productId: 'cam',
          room,
          system: 'Surveillance',
          quantity: 1,
          basis: 'requested',
          citations: [camera],
          reason: '',
        },
      ],
      options: [],
      searches: [],
      prewire: [],
      clientInstallations: [],
    };
    async function run(requirements: object[]) {
      const r = (
        await request(app)
          .post('/api/agent/tools/proposals_rehearse_estimate')
          .set('Authorization', 'Bearer ' + token)
          .send({ synthetic: true, transcript, readings: [JSON.stringify({ ...reading, requirements })] })
          .expect(200)
      ).body.result;
      expect(r).toMatchObject({ status: 'review', paidRunStarted: false, saved: false });
      return r.proposal.lines.filter((l: { sku: string }) => /^U(?:VC|ACC)-/i.test(l.sku));
    }
    // A legacy reading can omit the requirements field altogether. The
    // private rehearsal schema requires it, so exercise that path directly.
    const legacy = await estimateAI({
      db,
      transcript,
      apiKey: 'synthetic',
      rulesText: '',
      signal: AbortSignal.timeout(5000),
      onUsage: async () => {},
      fetch: async () =>
        Response.json({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reading) }] }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
    });
    expect(legacy.designed).toBe(true);
    expect(legacy.plan.lines).toEqual([]);
    expect(await run([])).toEqual([]);
    const items = await run([
      { role: 'camera', state: 'include', room, quantity: 1, cites: [1], anchor: 'G6 Pro Turret', model: '' },
      {
        role: 'junction',
        state: 'include',
        room,
        quantity: 1,
        cites: [1, 2],
        anchor: 'matching black camera junction box',
        model: '',
      },
    ]);
    expect(items).toMatchObject([
      { sku: 'UVC-G6-Pro-Turret', quantity: 1, location: room },
      { sku: 'UACC-Camera-JB-B', quantity: 1, location: room },
    ]);
    expect(items[0].description).toMatch(/black.*confirm availability/i);
    expect(provider).not.toHaveBeenCalled();
    expect((await db.execute(sql`select count(*)::int n from proposals.quotes`)).rows[0].n).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    setProposalsContext(undefined);
  }
});
