import { expect, it } from 'vitest';
import { resetProjectsApp } from '../../../server/projects';
import { createUser, loggedIn, resetDb } from '../helpers';

it('persists per-unit project labor, preserving zero, unknown, edit permissions and item history', async () => {
  await resetDb();
  resetProjectsApp();
  await createUser({ email: 'pm@example.com', role: 'project_manager' });
  await createUser({ email: 'viewer@example.com', role: 'virtual_assistant' });
  const pm = await loggedIn('pm@example.com');
  const viewer = await loggedIn('viewer@example.com');
  const project = await pm.post('/api/projects/projects').send({ name: 'Labor estimates' });
  const list = `/api/projects/projects/${project.body.id}/items`;
  const hours = { installHoursPerUnit: 0.75, programmingHoursPerUnit: 0 };
  const created = await pm.post(list).send({ itemName: 'Keypad', qtyRequired: 3, ...hours });
  expect(created.status).toBe(201);
  const item = `/api/projects/items/${created.body.id}`;
  expect((await viewer.get(item)).body).toMatchObject(hours);
  expect((await viewer.patch(item).send({ installHoursPerUnit: 2 })).status).toBe(403);
  expect((await pm.post(list).send({ programmingHoursPerUnit: -1 })).status).toBe(400);
  for (const installHoursPerUnit of [-0.1, '', '1.5', 1_000_001]) {
    expect((await pm.patch(item).send({ installHoursPerUnit })).status).toBe(400);
  }
  expect((await pm.patch(item).send({ programmingHoursPerUnit: 0.125 })).body)
    .toMatchObject({ installHoursPerUnit: 0.75, programmingHoursPerUnit: 0.125 });
  expect((await pm.get(item + '/activity')).body).toContainEqual(expect.objectContaining({
    fieldName: 'programmingHoursPerUnit', oldValue: '0', newValue: '0.125',
  }));
  expect((await pm.post(item + '/duplicate').send({})).body)
    .toMatchObject({ installHoursPerUnit: 0.75, programmingHoursPerUnit: 0.125 });
  expect((await pm.patch(item).send({ installHoursPerUnit: null })).status).toBe(200);
  expect((await viewer.get(list)).body).toContainEqual(expect.objectContaining({
    id: created.body.id, installHoursPerUnit: null, programmingHoursPerUnit: 0.125,
  }));
});

it('counts partial installs once, excludes returns and distinguishes missing from zero', async () => {
  const { laborSummary, plannedLaborSummary } = await import('../../../shared/projects/labor');
  const item = { qtyRequired: 4, installed: 'Yes', installHoursPerUnit: 0.1, programmingHoursPerUnit: 0 };
  const rows = [item, { ...item, qtyInstalled: 2 }, { ...item, qtyInstalled: 0 },
    { ...item, lastUpdatedStatus1: 'Returned' }, { ...item, itemName: '[Add item]' }];
  expect(laborSummary(rows)).toEqual({ installHours: 0.6, programmingHours: 0, totalHours: 0.6, missingItems: 0 });
  expect(plannedLaborSummary(rows).totalHours).toBe(1.2);
  expect(laborSummary([{ ...item, programmingHoursPerUnit: null }])).toEqual({
    installHours: 0.4, programmingHours: null, totalHours: 0.4, missingItems: 1,
  });
  expect(laborSummary([{ installed: 'Yes', qtyRequired: 2 }]).totalHours).toBeNull();
});
