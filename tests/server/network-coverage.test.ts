import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { calculateNetwork, hardwareFor } from '@shared/network-planner';
import { networkCoverage } from '@shared/network-coverage';
import { stream, sizeRetention, retentionSkus } from '@shared/network-retention';
import { connectNetwork, networkCoverageReport } from '../../server/engineering/network-map';
import { catalog } from '../../server/proposals/consultations/openai-draft';
import { db, resetDb } from './helpers';
import { catalogPart, localReview } from '../../server/engineering/research';
import type { EngineeringContext, EngineeringLine } from '@shared/engineering';

const upstream = { id: 'up', sku: 'USW-Pro-Max-24-PoE' };

describe('Network profile discovery and engineering handoff', () => {
  it.each(['UA-Next-Hub', 'UVC-Future', 'UDW (420W)', 'UNVR-Future', 'U8-EX'])(
    'retains unknown loads for review: %s',
    (sku) => {
      const profile = networkCoverage({ sku, manufacturer: 'UniFi', name: 'WiFi Access Point' });
      expect(profile?.missing.length).toBeGreaterThan(0);
      const result = calculateNetwork(connectNetwork([{ ...upstream }, { id: 'candidate', sku: profile!.sku }]));
      expect(result.status).toBe('review');
      expect(result.switches[0].watts).toBeNull();
    },
  );

  it('keeps unknown PoE devices out of the approved profiles without inventing ports for passive supplies', () => {
    for (const sku of ['USW-Flex-Utility', 'UA-Card-B-10', 'UA-Button', 'UACC-Camera-JB-W']) {
      expect(networkCoverage({ sku })).toBeNull();
    }
    expect(networkCoverage({ sku: 'OTHER', model: 'U6-LR-US' })).toEqual({ sku: 'U6-LR', missing: [] });
    expect(hardwareFor('U6+')?.watts).toBe(9);
    expect(hardwareFor('UP-Siren-PoE')?.watts).toBe(5);
    expect(networkCoverage({ sku: 'G4 Doorbell Pro' })?.sku).toBe('UVC-G4-DOORBELL-PRO');
    expect(
      sizeRetention(
        [
          { sku: 'UVC-G6-Entry', quantity: 1 },
          { sku: 'G4 Doorbell Pro', quantity: 1 },
        ],
        retentionSkus.map((sku) => ({ sku })),
      ).sku,
    ).toBeNull();
    expect(stream('208358')?.mbps).toBe(20);
    expect(stream('UVC-AI-MS-2-W')?.mbps).toBe(20);
    expect(networkCoverage({ sku: 'UVC-AI-PTZ-B' })?.missing).toEqual(['Camera streams and recording bitrate']);
  });

  it('checks Access hub branches once, including hub input, port, output and parent PoE limits', () => {
    const hub = { id: 'hub', sku: 'UA-Hub-Gate', parent: 'up' };
    const reader = { id: 'reader', sku: 'Intercom Viewer', parent: 'hub' };
    const result = calculateNetwork({ nodes: [upstream, hub, reader] });
    expect(result.status).toBe('pass');
    expect(result.switches).toMatchObject([
      { watts: 60, used: 2 },
      { watts: 5, used: 2, budget: 55 },
    ]);
    expect(result.links.find((l) => l.id === 'reader')?.speed).toBe(100);
    const low = calculateNetwork({ nodes: [upstream, { ...hub, port: 1 }, reader] });
    expect(low.issues.some((i) => i.code === 'port-power')).toBe(true);
    const over = calculateNetwork({
      nodes: [upstream, hub, ...Array.from({ length: 3 }, (_, i) => ({ ...reader, sku: 'U7-Pro', id: String(i) }))],
    });
    expect(over.issues.some((i) => i.node === 'hub' && i.code === 'budget')).toBe(true);
  });

  it('requests missing manufacturer data during Engineering and sends only a public model code', () => {
    const line: EngineeringLine = {
      id: 'a',
      productId: 'product',
      manufacturer: 'UniFi',
      model: 'AI PTZ Industrial',
      name: 'New camera',
      sku: 'UVC-AI-PTZ-B',
      description: '',
      system: '',
      category: '',
      quantity: 1,
      location: '',
      manualIds: [],
      selected: true,
      optional: false,
      optionGroup: '',
    };
    const context: EngineeringContext = {
      quoteId: 'q',
      tenantId: 'protech',
      title: 'Title',
      jobId: null,
      version: 1,
      opportunityId: 'opp',
      lines: [line],
      sources: [],
      warnings: [],
    };
    expect(catalogPart(line)).toEqual({ brand: 'UniFi', model: 'UVC-AI-PTZ' });
    expect(catalogPart({ ...line, productId: null })).toBeUndefined();
    expect(localReview(context).findings).toContainEqual(
      expect.objectContaining({ title: 'Network profile', critical: true }),
    );
    expect(
      localReview({ ...context, lines: [{ ...line, sku: 'U6+' }] }).findings.some((f) => f.title === 'Network profile'),
    ).toBe(false);
  });

  it('keeps the numeric Pro XG alias local and rescans newly added catalog rows without leaking other tenants', async () => {
    await resetDb();
    await db.execute(
      sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values ('protech','ProTech','{}','now','now'),('other','Other','{}','now','now')`,
    );
    const add = async (id: string, sku: string, tenant = 'protech', model = 'Pro XG 24') =>
      db.execute(sql`insert into proposals.products
      (id,tenant_id,name,sku,sku_norm,manufacturer,manufacturer_norm,category,model,cost_cents,price_cents,labor_hours,taxable,description,supplier,supplier_sku,pricing_status,search_text,created_at,updated_at)
      values (${id},${tenant},'UniFi Switch',${sku},${sku},'UniFi','unifi','Switches',${model},10000,20000,1,1,'','','','verified','switch','now','now')`);
    const alias = '46324290879637';
    await add('exact', alias);
    expect((await catalog(db, [alias], false, true, true)).size).toBe(1);
    expect((await catalog(db, ['%switch%'], false, true)).size).toBe(0);
    expect((await catalog(db, [alias], false, false, true)).size).toBe(0);
    expect((await networkCoverageReport(db)).covered).toBe(1);
    await add('new', 'UA-Hub-Future', 'protech', 'Future');
    await add('hidden', 'UA-Other', 'other', 'Other');
    const report = await networkCoverageReport(db);
    expect(report).toMatchObject({ scanned: 2, relevant: 2, covered: 1, gaps: [{ id: 'new' }] });
    await add('other-number', '46324290879638');
    expect((await catalog(db, ['46324290879638'], false, true, true)).size).toBe(0);
  });
});

it('keeps the alarm auxiliary load under review even on a compatible 60 W input',()=>{
  const result=calculateNetwork({nodes:[{id:'main',sku:'USW-Pro-Max-24-PoE'},{id:'alarm',sku:'UP-AlarmHub-Kit',parent:'main'}]});
  expect(result.status).toBe('review');
  expect(result.switches.find(s=>s.id==='main')?.watts).toBe(60);
  expect(result.issues.some(i=>i.code==='alarm-auxiliary')).toBe(true);
});
