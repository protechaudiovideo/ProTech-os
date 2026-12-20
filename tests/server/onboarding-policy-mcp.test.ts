import { it } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { onbAuditEvents, onbContentItems, onbContentVersions, onbDocuments, onbDocumentVersions, onbQuestions } from '@shared/schema';
import { visibleTools, type ToolContext } from '../../server/platform/mcp';
import type { Principal } from '../../server/access/permissions';
import '../../server/onboarding/manage-tools';

const names = ['onboarding_policies', 'onboarding_publication_audit', 'onboarding_revision_check'];
const actor = (level: string, scope: string) => ({ via: 'token', userId: randomUUID(), name: 'Fixture', isAdmin: false, roleName: 'Fixture', roleId: 'test', email: 'fixture@example.invalid', access: { onboarding: level }, scopes: [scope] } as Principal);
const principal = actor('manage', 'onboarding:write');
const tools = (p: Principal) => visibleTools(p).filter(t => names.includes(t.name));

it('gates policy, publication events and revision checks behind the manager route permissions', () => {
  for (const denied of [actor('edit', 'onboarding:write'), actor('manage', 'onboarding:read'), actor('manage', 'operations:read')]) {
    assert.equal(tools(denied).length, 0);
  }
  assert.equal(tools(principal).length, 3);
  for (const t of tools(principal)) {
    assert(t.strictInput);
    assert.equal(t.access, 'read');
    z.toJSONSchema(z.strictObject(t.input));
  }
});

function fixture() {
  const doc = randomUUID(), pending = randomUUID(), itemId = randomUUID(), versionId = randomUUID();
  const secret = 'PRIVATE-FIXTURE';
  const event = { id: randomUUID(), action: 'policy.published', entityType: 'document_version', entityId: versionId,
    personal: false, createdAt: new Date(), actorName: secret, data: { reason: secret } };
  const tables = new Map<unknown, object[]>([
    [onbDocuments, [{ id: doc, title: 'Vehicle care', appliesTo: 'all' }, { id: pending, title: 'Site rules', appliesTo: 'all' }]],
    [onbDocumentVersions, [{ id: versionId, documentId: doc, version: 2, placeholder: false, publishedByName: secret, body: secret }]],
    [onbAuditEvents, [event, { ...event, personal: true }, { ...event, action: 'help.created', entityType: 'help_request' },
      { ...event, entityId: secret }, { ...event, entityType: 'task' }]],
    [onbContentItems, [{ id: itemId, kind: 'lesson' }]],
    [onbContentVersions, [{ id: versionId, version: 4, changeNote: secret, steps: [] }]],
    [onbQuestions, [{ prompt: 'Training question', scenario: null, explanation: secret, options: [{ text: secret }], correctOptionIds: [secret] }]],
  ]);
  // A read-only double deliberately lacks all mutation, notification and network methods.
  const db = { select: (fields?: object) => ({ from: (table: unknown) => {
    if (table === onbAuditEvents) assert.deepEqual(Object.keys(fields ?? {}).sort(), ['action', 'createdAt', 'entityId', 'entityType', 'id', 'personal']);
    const data = [...(tables.get(table) ?? [])];
    return Object.assign(data, { where: () => data, orderBy: () => data, limit: (n: number) => data.slice(0, n) });
  } }) };
  const call = async (suffix: string, args: object = {}) => {
    const t = tools(principal).find(t => t.name === 'onboarding_' + suffix)!;
    const output = await t.handler(z.strictObject(t.input).parse(args), { db, principal } as unknown as ToolContext);
    assert(!JSON.stringify(output).includes(secret));
    return JSON.parse(JSON.stringify(output));
  };
  return { call, doc, pending, itemId, versionId };
}

it('shows published and missing policy status without text and rejects personnel audit events or identifiers', async () => {
  const { call, doc, pending, versionId } = fixture();
  const [policy] = await call('policies', { policyId: doc });
  assert.equal(policy.version, 2);
  assert.equal(policy.placeholder, false);
  assert(!('body' in policy));
  assert.equal((await call('policies', { needsContentOnly: true }))[0].id, pending);
  await assert.rejects(call('policies', { policyId: randomUUID() }));
  const events = await call('publication_audit', { versionId });
  assert.equal(events.length, 1);
  assert.deepEqual(Object.keys(events[0]).sort(), ['action', 'createdAt', 'eventId', 'versionId']);
  assert.deepEqual(await call('publication_audit', { action: 'content.retired' }), []);
  await assert.rejects(call('publication_audit', { action: 'profile.updated' }));
  await assert.rejects(call('publication_audit', { userId: randomUUID() }));
});

it('checks proposed content without publication, approval flags or answer leakage', async () => {
  const { call, itemId } = fixture();
  const draft = { itemId, title: 'Label cables', summary: null, whyItMatters: null, estimatedMinutes: 8,
    changeNote: 'Add a checklist', blocks: [{ type: 'text', md: 'Check cable labels.' }] };
  assert.deepEqual(await call('revision_check', draft),
    { itemId, basedOnVersion: 4, estimatedMinutes: 8, blockCount: 1, requiresSensitiveReview: false });
  assert.equal((await call('revision_check', { ...draft, summary: 'Wages' })).requiresSensitiveReview, true);
  await assert.rejects(call('revision_check', { ...draft, blocks: [{ type: 'link', label: 'test', url: 'javascript:bad' }] }));
  for (const flag of ['reassign', 'confirmSensitive', 'ownerApproved']) await assert.rejects(call('revision_check', { ...draft, [flag]: true }));
});
