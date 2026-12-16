import { expect, test, vi } from 'vitest';
import type { QboClient } from '../../../server/accounting/client';
import { sendOvertime } from '../../../server/timeclock/quickbooks-time';

vi.mock('../../../server/money/qbo', () => ({}));

const input = { employeeId: '72', payrollItemId: 'comp-ot', date: '2024-02-29', minutes: 95 };

function fixture(realmId = '100') {
  const query = vi.fn(async (): Promise<unknown[]> => []);
  const write = vi.fn(async (_entity: string, body: Record<string, unknown>, _key: string): Promise<unknown> =>
    ({ Id: '123', ...body }));
  return { query, write, client: { realmId, query, write } as unknown as QboClient };
}

test('creates one nonbillable employee time entry with the mapped pay type and exact date and duration', async () => {
  const { client, query, write } = fixture();
  query.mockResolvedValueOnce([
    { NameOf: 'Vendor', VendorRef: { value: '72' } },
    { NameOf: 'Employee', EmployeeRef: { value: '73' } },
  ]);
  await expect(sendOvertime(client, input)).resolves.toEqual({ id: '123' });
  expect(query).toHaveBeenCalledWith('TimeActivity', "TxnDate = '2024-02-29'");
  expect(write).toHaveBeenCalledExactlyOnceWith('TimeActivity', {
    TxnDate: input.date, NameOf: 'Employee', EmployeeRef: { value: '72' }, PayrollItemRef: { value: 'comp-ot' },
    Hours: 1, Minutes: 35, BillableStatus: 'NotBillable',
  }, expect.stringMatching(/^[a-f0-9-]{36}$/));
});

test('the request ID identifies a company, employee and work day regardless of total or mapping changes', async () => {
  async function key(change = {}, realm?: string) {
    const { client, write } = fixture(realm);
    await sendOvertime(client, { ...input, ...change });
    return write.mock.calls[0][2];
  }
  const first = await key();
  expect(await key({ minutes: 1 })).toBe(first);
  expect(await key({ minutes: 60, payrollItemId: 'different' })).toBe(first);
  expect(new Set([first, await key({}, '200'), await key({ employeeId: '71' }), await key({ date: '2024-03-01' })]).size).toBe(4);
});

test.each([
  { employeeId: '' }, { payrollItemId: ' ' }, { date: '2023-02-29' }, { date: '2024-02-29T05:00Z' },
  { date: '2024-13-11' }, { minutes: 0 }, { minutes: -2 }, { minutes: 1.5 }, { minutes: 1441 }, { minutes: NaN },
])('rejects invalid input %j before querying', async change => {
  const { client, query, write } = fixture();
  await expect(sendOvertime(client, { ...input, ...change })).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test('refuses existing time even if regular, unidentifiable time, or an unsuccessful query', async () => {
  const { client, query, write } = fixture();
  query.mockResolvedValueOnce([{ EmployeeRef: { value: '73' } }, { EmployeeRef: { value: '72' }, PayrollItemRef: { value: 'regular' } }])
    .mockResolvedValueOnce([{ NameOf: 'Employee' }])
    .mockRejectedValueOnce(new Error('timeout'));
  await expect(sendOvertime(client, input)).rejects.toThrow(/already has time/);
  await expect(sendOvertime(client, input)).rejects.toThrow(/unknown employee/);
  await expect(sendOvertime(client, input)).rejects.toThrow(/timeout/);
  expect(write).not.toHaveBeenCalled();
});

test.each([
  { Id: '' }, { NameOf: 'Vendor' }, { EmployeeRef: { value: '73' } }, { PayrollItemRef: undefined },
  { PayrollItemRef: { value: 'regular' } }, { TxnDate: '2024-02-28' }, { Hours: 0 }, { Minutes: 0 },
])('requires review instead of retrying a mismatched response %j', async patch => {
  const { client, write } = fixture();
  write.mockImplementationOnce(async (_, body) => ({ Id: '123', ...body, ...patch }));
  await expect(sendOvertime(client, input)).rejects.toThrow(/Review/);
  expect(write).toHaveBeenCalledTimes(1);
});
