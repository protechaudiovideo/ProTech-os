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

const request=vi.fn<typeof fetch>();
async function grokSetup(options:Record<string,unknown>={}) {
  const {seal}=await import('../../../server/lib/seal');
  const route={...map,realmId:'42',employees:[{...map.employees[0],employeeId:'81'}],wiseWorkerId:'w2'};
  const settings={QBO_OVERTIME_ENABLED:'false',GROK_WEBHOOK_URL:'https://bot.example.test/inbox',
    GROK_WEBHOOK_KEY:'fake-token',GROK_OVERTIME_ENABLED:'true',OUTBOUND_ENABLED:'true',
    DATA_ENCRYPTION_KEY:Buffer.alloc(32,3).toString('base64'),...options};
  mock.env.mockReturnValue(settings);
  mock.data.set('payroll-routing:v1:'+(process.env.VERCEL_ENV||'local'),seal({routing:route}));
  mock.load.mockResolvedValue({...period,employees:[{...person,regularMinutes:4800,overtimeMinutes:121,
    days:[...person.days,{date:'2026-11-06',overtimeMinutes:31}]},{...person,id:'w2',name:'Wise worker'}]});
  vi.stubGlobal('fetch',request.mockResolvedValue(new Response(null,{status:202})));
  return settings;
}
afterEach(()=>vi.unstubAllGlobals());
test('one approved private webhook for both weeks and never a parallel API transfer',async()=>{
  await grokSetup();
  const v=await overtimeView(start);
  expect(v.grok).toMatchObject({mode:'webhook'});
  expect(v.grok?.command).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  await Promise.all(['a','b'].map(id=>approveOvertime(start,v.version,id)));
  expect(request).toHaveBeenCalledOnce();
  const [url,params]=request.mock.calls[0];
  expect(url).toBe('https://bot.example.test/inbox');
  expect(params).toMatchObject({method:'POST',redirect:'error',headers:{Authorization:'Bearer fake-token'}});
  const body=JSON.parse(String(params?.body));
  expect(body.employees).toMatchObject([{employee_ref:'81',overtime_minutes:121,overtime_hours:'2.02',weeks:[{minutes:90},{minutes:31}]}]);
  expect(String(params?.body)).not.toMatch(/Wise worker|fake-token|payrollItemId|workerId|regularMinutes/);
  expect((await overtimeView(start)).syncStatus).toBe('sent');
  expect(mock.send).not.toHaveBeenCalled();
});
test.each([{GROK_WEBHOOK_URL:undefined},{GROK_WEBHOOK_KEY:''},{OUTBOUND_ENABLED:'false'},{GROK_OVERTIME_ENABLED:'false'}])(
  'a missing gate makes the command copy-only and never replays after activation %j',async patch=>{
    await grokSetup(patch);
    const v=await overtimeView(start);
    expect(v.grok?.mode).toBe('copy'); expect(v.grok?.command).toBeUndefined();
    const approved=await approveOvertime(start,v.version,'admin');
    expect(approved.grok?.command).toContain('2.02');
    await grokSetup();
    const next=await overtimeView(start);
    expect(next.grok?.mode).toBe('copy');expect(next.approved).toBe(true);
    await approveOvertime(start,next.version,'admin');
    expect(request).not.toHaveBeenCalled();
  });
test('ambiguous webhook response cannot be retried or sent through the direct API',async()=>{
  const cfg=await grokSetup();
  request.mockRejectedValueOnce(new Error('timeout'));
  const v=await overtimeView(start);
  const approved=await approveOvertime(start,v.version,'admin');
  expect(approved.syncStatus).toBe('review');expect(approved.grok?.command).toBeUndefined();
  await approveOvertime(start,v.version,'admin');
  mock.env.mockReturnValue({...cfg,GROK_OVERTIME_ENABLED:'false',QBO_OVERTIME_ENABLED:'true',QBO_PAYROLL_SCOPE:'true',QBO_ENVIRONMENT:'sandbox'});
  const revised=await overtimeView(start);
  await approveOvertime(start,revised.version,'manager');
  expect(request).toHaveBeenCalledTimes(1); expect(mock.send).not.toHaveBeenCalled();
});
test('route changes, stale hours and competing delivery paths block the handoff',async()=>{
  const cfg=await grokSetup();
  const v=await overtimeView(start);
  mock.env.mockReturnValue({...cfg,GROK_WEBHOOK_URL:'https://other.example.test'});
  await expect(approveOvertime(start,v.version,'admin')).rejects.toThrow(/changed/);
  mock.env.mockReturnValue({...cfg,QBO_OVERTIME_ENABLED:'true'});
  const conflict=await overtimeView(start);
  expect(conflict.grok?.mode).toBe('blocked');
  await expect(approveOvertime(start,conflict.version,'admin')).rejects.toThrow(/competing/);
  mock.env.mockReturnValue(cfg);
  const original=await mock.load();
  mock.load.mockResolvedValueOnce(original).mockResolvedValue({...period,employees:[person]});
  expect((await approveOvertime(start,v.version,'admin')).syncStatus).toBe('review');
  expect(request).not.toHaveBeenCalled();
});
test('no historical backfill or sending unapproved overtime',async()=>{
  await grokSetup();
  vi.setSystemTime(new Date('2026-11-24T10:00:00Z'));
  const historic=await overtimeView(start);
  expect(historic.grok?.mode).toBe('blocked');
  await expect(approveOvertime(start,historic.version,'admin')).rejects.toThrow(/latest/);
  expect(request).not.toHaveBeenCalled();
});
