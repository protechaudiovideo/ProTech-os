import { it } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { onbAuditEvents, onbTasks } from '@shared/schema';
import { visibleTools, type ToolContext } from '../../server/platform/mcp';
import type { Principal } from '../../server/access/permissions';
import '../../server/onboarding/manage-tools';

const actor = (level: 'view' | 'edit' | 'manage', scope = 'onboarding:write') => ({
  via: 'token', userId: randomUUID(), name: 'Training fixture', email: 'trainee@example.com', roleId: 'test', roleName: 'Test', isAdmin: false, access: { onboarding: level }, scopes: [scope],
} as Principal);
const visible = (p: Principal) => visibleTools(p).filter(t => t.name.startsWith('onboarding_'));
const names = (p: Principal) => visible(p).map(t => t.name);
it('requires both management role and write scope even for management lookups, limits mentor tools, never exposes sign-off', () => {
  for (const p of [actor('view'), actor('manage', 'onboarding:read')]) {
    assert(!names(p).includes('onboarding_people'));
    assert(!names(p).includes('onboarding_task_change'));
  }
  const mentor = actor('edit');
  assert(names(mentor).includes('onboarding_reviews'));
  assert(!names(mentor).includes('onboarding_access_queue'));
  assert(!names(mentor).includes('onboarding_assign_path'));
  const manager = actor('manage');
  assert(names(manager).includes('onboarding_help_triage'));
  assert(!names(manager).some(n => /approve|readiness|acknowledge/.test(n)));
  for (const t of visible(manager)) {
    assert(t.strictInput);
    z.toJSONSchema(z.strictObject(t.input));
  }
  assert.equal(visible(actor('manage', 'operations:read')).length, 0);
});

it('rejects stale, self, required and practical exemptions, audits one optional exemption and rejects retry', async () => {
  const principal = actor('manage');
  const task = { id: randomUUID(), userId: randomUUID(), status: 'not_started', kind: 'lesson', title: 'Test lesson',
    required: false, updatedAt: new Date(0), progressData: 'private' };
  const audits: { action: string }[] = [];
  const fixture = {
    transaction: (run: (tx: unknown) => unknown) => run(fixture),
    select: (fields?: object) => ({ from: (table: unknown) => ({ where: (filter: ReturnType<typeof eq>) => {
      assert.equal(table, onbTasks);
      assert(filter);
      return Object.assign([fields ? { id: task.id, status: task.status, updatedAt: task.updatedAt } : task], { for: () => [task] });
    } }) }),
    update: () => ({ set: (patch: object) => ({ where: () => Object.assign(task, patch) }) }),
    insert: (table: unknown) => ({ values: (entry: { action: string }) => {
      assert.equal(table, onbAuditEvents);
      audits.push(entry);
    } }),
  };
  const tool = visible(principal).find(t => t.name === 'onboarding_task_change')!;
  const args = { userId: task.userId, taskId: task.id, action: 'exempt', expectedStatus: task.status,
    expectedUpdatedAt: task.updatedAt.toISOString(), reason: 'Equivalent module completed', notifyTrainee: false };
  const call = async (extra: object = {}) => tool.handler(z.strictObject(tool.input).parse({ ...args, ...extra }),
    { db: fixture, principal } as unknown as ToolContext);
  await assert.rejects(call({ expectedStatus: 'in_progress' }));
  await assert.rejects(call({ userId: principal.userId }));
  await assert.rejects(call({ reason: 'password: unsafe' }));
  await assert.rejects(call({ expectedUpdatedAt: new Date().toISOString() }));
  task.required = true;
  await assert.rejects(call());
  task.required = false;
  task.kind = 'practical';
  await assert.rejects(call());
  task.kind = 'lesson';
  const result = await call();
  assert.equal(task.status, 'not_applicable');
  assert(!JSON.stringify(result).includes('private'));
  await assert.rejects(call());
  assert.deepEqual(audits.map(a => a.action), ['task.not_applicable']);
});
