import { qstr, stableRequestId, type QboClient } from '../accounting/client';

type Overtime = { employeeId: string; payrollItemId: string; date: string; minutes: number };
type TimeActivity = {
  Id?: string;
  NameOf?: string;
  EmployeeRef?: { value?: string };
  PayrollItemRef?: { value?: string };
  TxnDate?: string;
  Hours?: number;
  Minutes?: number;
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\s/.test(value);
}

/** Send one approved daily overtime total. The caller owns the mapping and durable send lock. */
export async function sendOvertime(client: QboClient, input: Overtime): Promise<{ id: string }> {
  const { employeeId, payrollItemId, date, minutes } = input;
  if (![client.realmId, employeeId, payrollItemId].every(validId)) {
    throw new Error('QuickBooks company, employee and overtime pay type IDs are required.');
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Overtime needs a valid work date in YYYY-MM-DD format.');
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) {
    throw new Error('Daily overtime must be between 1 and 1440 whole minutes.');
  }

  // Only TxnDate is documented as filterable here. Check every employee on that date locally.
  const rows = await client.query<TimeActivity>('TimeActivity', `TxnDate = ${qstr(date)}`);
  for (const row of rows) {
    if (row?.EmployeeRef?.value === employeeId) {
      throw new Error('QuickBooks already has time for this employee on this date. Review it before sending overtime.');
    }
    if (row?.NameOf === 'Vendor' && !row.EmployeeRef) continue;
    if (!validId(row?.EmployeeRef?.value)) {
      throw new Error('QuickBooks returned time with an unknown employee. Review it before sending overtime.');
    }
  }

  // An adjusted total or compensation mapping must never create a second entry for the same day.
  const requestId = stableRequestId(JSON.stringify(['timeclock', client.realmId, employeeId, date, 'OT']));
  const entry = {
    TxnDate: date,
    NameOf: 'Employee',
    EmployeeRef: { value: employeeId },
    PayrollItemRef: { value: payrollItemId },
    Hours: Math.floor(minutes / 60),
    Minutes: minutes % 60,
    BillableStatus: 'NotBillable',
  };
  const saved = await client.write<TimeActivity>('TimeActivity', entry, requestId);
  if (!validId(saved?.Id) || saved.NameOf !== entry.NameOf || saved.TxnDate !== date ||
      saved.EmployeeRef?.value !== employeeId || saved.PayrollItemRef?.value !== payrollItemId ||
      saved.Hours !== entry.Hours || saved.Minutes !== entry.Minutes) {
    throw new Error('QuickBooks did not confirm the exact overtime entry. Review the employee’s time before retrying.');
  }
  return { id: saved.Id };
}
