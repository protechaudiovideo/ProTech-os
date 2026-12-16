import { test, expect, vi, beforeEach, afterEach } from 'vitest';
import { overtimeView, approveOvertime, checkMapping } from '../../../server/timeclock/overtime-approval';
const mock = vi.hoisted(()=>({
  data:new Map<string,string>(), send:vi.fn(), load:vi.fn(), connection:vi.fn(), env:vi.fn(), client:vi.fn(),
}));
vi.mock('../../../server/timeclock/db',()=>({db:{
  select:()=>({from:()=>({where:(expr:any)=>{
    const k = expr.queryChunks.at(-2).value;
    return mock.data.has(k)?[{value:mock.data.get(k)}]:[];
  }})}),
  insert:()=>({values:({key,value}:any)=>({onConflictDoNothing:()=>({returning:()=>{
    if(mock.data.has(key))return [];
    mock.data.set(key,value);return [{key}];
  }})})}),
  update:()=>({set:({value}:any)=>({where:(expr:any)=>mock.data.set(expr.queryChunks.at(-2).value,value)})}),
}}));
vi.mock('../../../server/timeclock/overtime-review',()=>({loadOvertimeReview:mock.load}));
vi.mock('../../../server/env',()=>({env:mock.env}));
vi.mock('../../../server/accounting/client',()=>({qboClient:mock.client}));
vi.mock('../../../server/money/qbo',()=>({hasPayrollConnection:mock.connection}));
vi.mock('../../../server/accounting/settings',()=>({getAccountingSettings:async()=>({sendEnabled:true}),sendBlocker:()=>null}));
vi.mock('../../../server/timeclock/quickbooks-time',()=>({sendOvertime:mock.send}));
const start='2026-10-25';
const person={id:'w1',name:'Example',regularMinutes:2400,overtimeMinutes:90,issues:[],days:[{date:'2026-10-31',overtimeMinutes:90}]};
const period={start,end:'2026-11-07',closed:true,employees:[person]};
const map={firstPeriod:start,environment:'sandbox',realmId:'r',employees:[{workerId:'w1',employeeId:'e1',payrollItemId:'p1'}]};
const config={QBO_PAYROLL_SCOPE:'true',QBO_OVERTIME_ENABLED:'true',QBO_ENVIRONMENT:'sandbox',QBO_OVERTIME_MAP:JSON.stringify(map)};
beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-09T10:00:00Z'));
  mock.data.clear();vi.resetAllMocks();
  mock.env.mockReturnValue(config);mock.load.mockResolvedValue(period);mock.connection.mockResolvedValue(true);
  mock.client.mockResolvedValue({realmId:'r'});mock.send.mockResolvedValue({id:'q1'});
});
afterEach(()=>vi.useRealTimers());
test('only an explicit approval transfers the overtime once, even with simultaneous approvers',async()=>{
  const v=await overtimeView(start);
  expect(v.syncStatus).toBe('ready');expect(mock.send).not.toHaveBeenCalled();
  await Promise.all(['a','b'].map(id=>approveOvertime(start,v.version,id)));
  expect(mock.send).toHaveBeenCalledExactlyOnceWith({realmId:'r'},{employeeId:'e1',payrollItemId:'p1',date:'2026-10-31',minutes:90});
  expect((await overtimeView(start)).syncStatus).toBe('sent');
});
test('local review cannot silently start sending after enablement',async()=>{
  mock.env.mockReturnValue({...config,QBO_OVERTIME_ENABLED:'false'});
  const v=await overtimeView(start);
  expect((await approveOvertime(start,v.version,'a')).approved).toBe(true);
  mock.env.mockReturnValue(config);
  expect((await overtimeView(start)).approved).toBe(false);
  await expect(approveOvertime(start,v.version,'b')).rejects.toThrow(/changed/);
  expect(mock.send).not.toHaveBeenCalled();
});
test('an ambiguous result is never replayed and changed approved hours require reconciliation',async()=>{
  mock.send.mockRejectedValueOnce(new Error('timeout'));
  const v=await overtimeView(start);
  expect((await approveOvertime(start,v.version,'a')).syncStatus).toBe('review');
  await approveOvertime(start,v.version,'a');
  mock.load.mockResolvedValue({...period,employees:[{...person,regularMinutes:2401}]});
  const changed=await overtimeView(start);
  expect(changed.syncStatus).toBe('review');expect(changed.approved).toBe(false);
  await expect(approveOvertime(start,changed.version,'b')).rejects.toThrow(/Reconcile/);
  expect(mock.send).toHaveBeenCalledOnce();
});
test('refuses open weeks, unresolved shifts and stale approvals',async()=>{
  const v=await overtimeView(start);
  for(const invalid of [{...period,closed:false},{...period,employees:[{...person,issues:['Open shift']}]}]){
    mock.load.mockResolvedValue(invalid);
    await expect(approveOvertime(start,v.version,'a')).rejects.toThrow(/changed/);
    await expect(approveOvertime(start,(await overtimeView(start)).version,'a')).rejects.toThrow(/closed/);
  }
  expect(mock.send).not.toHaveBeenCalled();
});
test('blocks bad mappings, historic backfill, unconnected accounts and preview to production',async()=>{
  for(const patch of [{employees:[]},{employees:[...map.employees,...map.employees]},{firstPeriod:'2027-01-01'}]){
    expect(checkMapping(JSON.stringify({...map,...patch}),period,'sandbox',false).target).toBeNull();
  }
  expect(checkMapping(JSON.stringify({...map,environment:'production'}),period,'production',false).target).toBeNull();
  mock.connection.mockResolvedValueOnce(false);
  expect((await overtimeView(start)).syncStatus).toBe('off');
  vi.setSystemTime(new Date('2026-11-25T10:00:00Z'));
  expect((await overtimeView(start)).syncStatus).toBe('off');
});

test('encrypted weekly routing stays separate through approval and fresh rechecks', async () => {
  const {seal}=await import('../../../server/lib/seal');
  const route={...map,realmId:'42',employees:[{...map.employees[0],employeeId:'81'}],wiseWorkerId:'w2'};
  mock.env.mockReturnValue({...config, QBO_OVERTIME_MAP:undefined,DATA_ENCRYPTION_KEY:Buffer.alloc(32,3).toString('base64')});
  mock.client.mockResolvedValue({realmId:'42'});
  mock.data.set('payroll-routing:v1:'+(process.env.VERCEL_ENV||'local'),seal({routing:route}));
  mock.load.mockResolvedValue({...period,employees:[person,{...person,id:'w2',name:'Weekly worker',issues:['Open shift']}]});
  const review=await overtimeView(start);
  expect(review).toMatchObject({employees:[person],wiseName:'Weekly worker',syncStatus:'ready'});
  await approveOvertime(start,review.version,'manager');
  expect(mock.send).toHaveBeenCalledExactlyOnceWith({realmId:'42'},
    {employeeId:'81',payrollItemId:'p1',date:'2026-10-31',minutes:90});
  expect((await overtimeView(start)).syncStatus).toBe('sent');
});
