import { test, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseRouting, readRouting, routingStatus, weeklyReview, quickBooksPeriod, weeklyRoute, assertWeeklyDates } from '../../../server/timeclock/payroll-routing';
import { payrollDateRange } from '@shared/timeclock/payroll-period';
const f=vi.hoisted(()=>({select:vi.fn(),insert:vi.fn(),week:vi.fn(),preview:vi.fn()}));
vi.mock('../../../server/timeclock/db',()=>({db:{
  select:()=>({from:()=>({where:f.select})}),
  insert:()=>({values:(x:unknown)=>({onConflictDoNothing:()=>({returning:()=>f.insert(x)})})}),
}}));
vi.mock('../../../server/env',()=>({env:()=>({DATA_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64')})}));
vi.mock('../../../server/timeclock/wise',()=>({getWiseProfile:async()=>null}));
vi.mock('../../../server/timeclock/wise-week',()=>({wiseWeek:f.week}));
vi.mock('../../../server/timeclock/wise-preview',()=>({wisePreview:f.preview}));
const firstPeriod='2026-12-06';
const employee={workerId:'worker',employeeId:'23',payrollItemId:'pay-code'};
const route={firstPeriod,realmId:'123456789',environment:'production' as const,wiseWorkerId:'weekly',employees:[employee]};
const workers=['worker','weekly'].map(id=>({id,name:id,active:true,type:'employee'}));
beforeEach(()=>{
  vi.resetAllMocks();vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-16T11:30:00Z'));
});
afterEach(()=>vi.useRealTimers());
async function save() {
  f.select.mockResolvedValueOnce([]).mockResolvedValueOnce(workers).mockResolvedValueOnce([]);
  f.insert.mockResolvedValueOnce([{key:'saved'}]);
  await routingStatus(route,'admin');
  return f.insert.mock.calls[0][0];
}
test('only explicit, unique worker and pay type mappings on real period boundaries',()=>{
  expect(parseRouting(route)).toEqual(route);
  for (const invalid of [{wiseWorkerId:'worker'},{firstPeriod:'2026-12-13'},{firstPeriod:'2026-02-30'},
    {employees:[]},{employees:[employee,employee]},{token:'forbidden'},{employees:[employee,{...employee,workerId:'b',employeeId:'24'}]}])
    expect(()=>parseRouting({...route,...invalid})).toThrow();
});
test('preview writes nothing and setup encrypts identities and resists replacement',async()=>{
  f.select.mockResolvedValueOnce([]).mockResolvedValueOnce(workers).mockResolvedValueOnce([]);
  const view=await routingStatus(route);
  expect(view).toMatchObject({configured:false,connected:false,quickbooks:['worker'],wiseName:'weekly'});
  expect(JSON.stringify(view)).not.toContain('pay-code');
  expect(f.insert).not.toHaveBeenCalled();
  const record=await save();
  expect(record.value).not.toContain('pay-code');
  f.select.mockResolvedValue([record]);
  expect(await readRouting()).toEqual(route);
  await expect(routingStatus(route,'admin')).rejects.toThrow(/already exists/);
  expect(f.insert).toHaveBeenCalledTimes(1);
});
test('missing employee or unreadable routing fails closed',async()=>{
  f.select.mockResolvedValueOnce([]).mockResolvedValueOnce([workers[0]]);
  await expect(routingStatus(route,'admin')).rejects.toThrow(/active/);
  expect(f.insert).not.toHaveBeenCalled();
  f.select.mockResolvedValueOnce([{value:'bad'}]);
  await expect(readRouting()).rejects.toThrow();
});
test('only the Wise worker exits the QuickBooks review, only after cutover',()=>{
  const rows=[...workers,{id:'unknown'}];
  expect(quickBooksPeriod(rows,'2026-11-22',route)).toBe(rows);
  expect(quickBooksPeriod(rows,firstPeriod,null)).toBe(rows);
  expect(quickBooksPeriod(rows,firstPeriod,route).map(w=>w.id)).toEqual(['worker','unknown']);
  const {start,end}=payrollDateRange(firstPeriod,'2026-12-12');
  expect(weeklyRoute(route,'weekly',end)).toBe(true);
  expect(weeklyRoute(route,'worker',end)).toBe(false);
  expect(weeklyRoute(route,'weekly',new Date(+start-1))).toBe(false);
  expect(()=>assertWeeklyDates(start,end)).not.toThrow();
  expect(()=>assertWeeklyDates(start,new Date(+end+1))).toThrow();
  expect(()=>assertWeeklyDates(new Date(+end+1),payrollDateRange(firstPeriod,'2026-12-19').end)).toThrow();
});
test('closed week rechecked before quote and server determines recipient',async()=>{
  const record=await save();
  f.select.mockResolvedValue([record]);
  f.week.mockResolvedValue({closed:true,issues:[],totalPay:42});
  await weeklyReview(undefined);
  expect(f.week).toHaveBeenCalledWith('weekly',firstPeriod);
  await expect(weeklyReview('2026-11-29')).rejects.toThrow();
  await expect(weeklyReview(firstPeriod,{totalPay:40})).rejects.toThrow();
  expect(f.preview).not.toHaveBeenCalled();
  f.select.mockResolvedValueOnce([record]).mockResolvedValueOnce([{recipient:99,currency:'USD'}]);
  await weeklyReview(firstPeriod,{totalPay:42});
  expect(f.preview).toHaveBeenCalledExactlyOnceWith(99,'USD',42);
});
