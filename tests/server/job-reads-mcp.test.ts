import { it } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clientComms, moneySettings, lifecycleSettings } from '@shared/schema';
import { visibleTools, type ToolContext } from '../../server/platform/mcp';
import '../../server/money/tools';
import '../../server/lifecycle/tools';

it('checks source grants even for admin-owned tokens and omits message content', async () => {
  const jobId = randomUUID();
  const principal = { via: 'token', userId: randomUUID(), name: 'Fixture', email: 'fixture@example.com', roleId: 'test', roleName: 'Test', isAdmin: true, access: { crm: 'view', projects: 'manage', balances: 'manage', service: 'view' },
    scopes: ['crm:read', 'projects:read', 'balances:read', 'service:read'] } as ToolContext['principal'];
  const db = {
    execute: () => ({ rows: [{ id: jobId, name: 'Fixture' }] }),
    select: () => ({ from: (t: unknown) => ({ where: () => {
      if (t === lifecycleSettings) return [];
      if (t === moneySettings) return [{ value: { hourlyRateCents: 1234 } }];
      assert.equal(t, clientComms);
      return { orderBy: () => [{ id: 'one', kind: 'fixture', status: 'prepared', dueAt: new Date(),
        body: 'private', recipient: 'private', subject: 'private', detail: 'private' }] };
    } }) }),
  };
  const names = (scopes: string[]) => visibleTools({ ...principal, scopes }).map(t => t.name);
  for (const [name, grants] of [['job_communications', ['crm:read','projects:read']], ['money_service_rate', ['balances:read','service:read']]] as const) {
    for (const scope of grants) assert(!names(principal.scopes!.filter(s => s !== scope)).includes(name));
    const tool = visibleTools(principal).find(t => t.name === name)!;
    const result = await tool.handler(name === 'job_communications' ? { jobId } : {}, { db, principal } as unknown as ToolContext);
    assert(!JSON.stringify(result).includes('private'));
    assert(JSON.stringify(result).includes(name === 'job_communications' ? 'prepared' : '1234'));
  }
});
