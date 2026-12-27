import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Principal } from '../../server/access/permissions';
import type { Db } from '../../server/db';
import type { AppContext } from '../../server/proposals/context';
import { equipmentLabor, readHandoff } from '../../server/proposals/os/handoff';
import { reviewHandoff } from '../../server/proposals/os/handoff-review';

vi.mock('../../server/db', () => ({ getDb: () => ({}), getPool: () => ({}) }));

const line = { id: 'ln_1', name: 'Thermostat', sku: 'STAT-1', model: 'Comfort', location: 'First floor', quantity: 2 };
const item = { id: 'item_1', lineId: null, modelPartSku: 'STAT-1', itemName: 'Thermostat', location: 'First floor', qtyRequired: 2 };

describe('accepted equipment labor estimates', () => {
  it('carries the quoted per-unit hours into just the identified category', () => {
    for (const laborType of ['', 'INSTALL', ' Installation labor ']) {
      expect(equipmentLabor({ laborHours: 0.375, laborType })).toEqual({ installHoursPerUnit: 0.375 });
    }
    expect(equipmentLabor({ laborHours: 1.25, laborType: ' Programming ' })).toEqual({ programmingHoursPerUnit: 1.25 });
  });

  it('carries programming and total cable time without multiplying them per box or per device', () => {
    expect(equipmentLabor({ laborHours: 1, laborType: '', quantity: 2 }, { installMinutes: 60, programmingMinutes: 90 }))
      .toEqual({ installHoursPerUnit: 0.5, programmingHoursPerUnit: 0.75 });
    expect(equipmentLabor({ laborHours: 3, laborType: '', quantity: 6, laborBasis: 'total' }))
      .toEqual({ installHoursPerUnit: 0.5 });
  });

  it('leaves ambiguous labor and default zeros unset', () => {
    for (const laborType of ['Install + programming', 'Design', 'Project management']) {
      expect(equipmentLabor({ laborHours: 1, laborType })).toEqual({});
    }
    expect(equipmentLabor({ laborHours: 0, laborType: '' })).toEqual({});
  });
});

describe('accepted equipment handoff review', () => {
  it('resolves a unique model or the actual SKU and normalizes case and spacing', () => {
    for (const modelPartSku of [' Comfort ', 'stat-1']) {
      expect(reviewHandoff([line], [{ ...item, modelPartSku, location: ' FIRST   floor ' }]).status).toBe('match');
    }
  });

  it('requires an exact line reference to resolve a shared model', () => {
    const lines = [line, { ...line, id: 'ln_2', sku: 'STAT-2' }];
    const items = [{ ...item, modelPartSku: line.model }, { ...item, id: 'item_2', modelPartSku: 'STAT-2' }];
    expect(reviewHandoff(lines, items).findings).toMatchObject([{ reason: 'ambiguous_model', id: item.id }]);
    expect(reviewHandoff(lines, [{ ...items[0], lineId: line.id }, items[1]]).status).toBe('match');
  });

  it('keeps moved or substituted units visible even when grand totals and line IDs match', () => {
    for (const patch of [{ location: 'Den' }, { modelPartSku: 'STAT-2' }]) {
      const result = reviewHandoff([line], [{ ...item, ...patch, lineId: line.id }]);
      expect(result.status).toBe('review');
      expect(result.findings).toMatchObject([
        { reason: 'quantity', room: line.location, sku: line.sku, expected: 2, received: 0 },
        { reason: 'quantity', expected: 0, received: 2 },
      ]);
    }
  });

  it('checks actual quantity and split rows per room and SKU, without rounding the contract', () => {
    const split = [{ ...item, qtyRequired: 1 }, { ...item, id: 'item_2', qtyRequired: 1 }];
    expect(reviewHandoff([line], split).findings).toMatchObject([{ reason: 'split_or_combined', expected: 2, received: 2 }]);
    expect(reviewHandoff([line], split.slice(0, 1)).findings).toMatchObject([{ reason: 'quantity', expected: 2, received: 1 }]);
    expect(reviewHandoff([{ ...line, quantity: 1.5 }], [item]).findings).toMatchObject([{ reason: 'quantity', expected: 1.5, received: 2 }]);
  });

  it('never infers a shortage from blank identity, unknown room, zero quantity or an empty list', () => {
    for (const result of [
      reviewHandoff([{ ...line, sku: ' ' }], [{ ...item, modelPartSku: line.model }]),
      reviewHandoff([line], [{ ...item, modelPartSku: null, lineId: line.id }]),
      reviewHandoff([line], [{ ...item, location: '  ' }]),
      reviewHandoff([line], [{ ...item, qtyRequired: 0 }]),
      reviewHandoff([line], []),
    ]) {
      expect(result.status).toBe('incomplete');
      expect(result.findings.some(f => f.reason === 'quantity')).toBe(false);
      expect(result.guidance).toContain('Resolve existing rows by model and name');
    }
  });
});

describe('read-only handoff permissions', () => {
  const jobId = '00000000-0000-4000-8000-000000000001';
  const signed = { jobId, customerId: 'client', quoteId: 'quote', verified: true };
  const ctx = {
    db: { prepare: () => ({ get: async () => ({ core_project_id: jobId, equipment_lines: '1', milestones: '[]' }) }) },
    log: { warn: vi.fn() },
  } as unknown as AppContext;
  const principal: Principal = {
    userId: 'staff', roleId: 'sales', roleName: 'Sales', name: 'Team member', email: 'staff@example.test', isAdmin: false,
    via: 'token', access: { proposals: 'view', projects: 'view' }, scopes: ['proposals:read', 'projects:read'],
  };

  it('checks the signed customer but never reads equipment without both project access and token scope', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [signed] });
    const db = { execute } as unknown as Db;
    for (const restricted of [{ ...principal, scopes: ['proposals:read'] }, { ...principal, access: { proposals: 'view' as const } }]) {
      expect(await readHandoff(ctx, 'tenant', 'project', { db, principal: restricted })).not.toHaveProperty('equipmentReview');
    }
    // Only the signed-job identity lookup is permitted for either caller.
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [query] of execute.mock.calls) {
      const { sql, params } = new PgDialect().sqlToQuery(query);
      expect(sql).toContain('from core.projects');
      expect(sql).not.toMatch(/projects\.items|engineering_material_links/);
      expect(params).toContain(jobId);
    }
  });

  it('refuses a missing or conflicting signed customer before equipment and planning queries', async () => {
    for (const rows of [[], [{ ...signed, verified: false }]]) {
      const execute = vi.fn().mockResolvedValue({ rows });
      const db = { execute } as unknown as Db;
      await expect(readHandoff(ctx, 'tenant', 'project', { db, principal })).rejects.toMatchObject({
        status: 409, code: 'billing_customer_review',
      });
      expect(execute).toHaveBeenCalledTimes(1);
    }
  });

  it('reviews only included contract equipment and fails softly on a missing link or unavailable materials', async () => {
    const lines = [
      { ...line, kind: 'equipment' }, { ...line, kind: 'labor' },
      { ...line, kind: 'equipment', optional: true, selected: false }, { ...line, kind: 'equipment', ruleKey: 'pm' },
    ];
    // Each read revalidates the customer before attempting the equipment comparison.
    const identity = { rows: [signed] };
    const db = { execute: vi.fn()
      .mockResolvedValueOnce(identity).mockResolvedValueOnce({ rows: [{ revision: 2, lines, items: [item] }] })
      .mockResolvedValueOnce(identity).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce(identity).mockRejectedValueOnce(new Error('unavailable')) } as unknown as Db;
    const read = () => readHandoff(ctx, 'tenant', 'project', { db, principal });
    expect(await read()).toMatchObject({ equipmentReview: { status: 'match', expectedRows: 1, changeOrderRevision: 2 } });
    for (let i = 0; i < 2; i++) expect(await read()).toMatchObject({ equipmentLines: 1, equipmentReview: { status: 'unavailable' } });
  });
});
