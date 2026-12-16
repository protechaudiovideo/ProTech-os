import { z } from 'zod';
import { eq, inArray } from 'drizzle-orm';
import { appSettings, users, wiseRecipients } from '@shared/schema/timeclock';
import { getPayrollDateKey, getPayrollWeekRange, getAnchoredPayrollPeriod, payrollDateRange } from '@shared/timeclock/payroll-period';
import { db } from './db';
import { seal, unseal } from '../lib/seal';
import { PayrollError } from './payroll-calculation';
import { getWiseProfile } from './wise';

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const schema = z.object({
  realmId:z.string().regex(/^\d{1,30}$/), environment:z.enum(['production','sandbox']),
  firstPeriod:z.string().regex(/^\d{4}-\d\d-\d\d$/), wiseWorkerId:id,
  employees:z.array(z.object({workerId:id,employeeId:z.string().regex(/^\d{1,30}$/),payrollItemId:id}).strict()).min(1).max(250),
}).strict();
export type Routing = z.infer<typeof schema>;
// Keep rehearsal mappings isolated even if deployments share a database.
const key = () => 'payroll-routing:v1:' + (process.env.VERCEL_ENV || 'local');
export function parseRouting(data:unknown):Routing {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new PayrollError('Check the employee mapping file.',400);
  const {employees,wiseWorkerId,firstPeriod} = parsed.data;
  try {
    const start = payrollDateRange(firstPeriod,firstPeriod).start;
    if (getPayrollDateKey(getAnchoredPayrollPeriod(start).start)!==firstPeriod) throw Error();
  } catch {throw new PayrollError('Use a valid payroll period start.',400);}
  for(const field of ['workerId','employeeId','payrollItemId'] as const){
    if(new Set(employees.map(e=>e[field])).size!==employees.length) throw new PayrollError('Duplicate payroll mapping.',400);
  }
  if(employees.some(e=>e.workerId===wiseWorkerId)) throw new PayrollError('An employee cannot use both routes.',400);
  return parsed.data;
}
export async function readRouting(store: Pick<typeof db, "select"> = db):Promise<Routing|null> {
  const [record] = await store.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,key()));
  if(!record) return null;
  const saved = unseal<{routing:unknown}|null>(record.value,null);
  if(!saved) throw new PayrollError('Payroll routing is unavailable. Check encryption settings.',503);
  return parseRouting(saved.routing);
}
export function quickBooksPeriod<T extends {id:string}>(employees:T[],start:string,routing:Routing|null) {
  if(!routing || start<routing.firstPeriod) return employees;
  // Never silently drop someone merely because they have no QuickBooks ID.
  return employees.filter(e=>e.id!==routing.wiseWorkerId);
}
// Reserve routed weeks for deliberate weekly review. Never generate a second, biweekly check.
export function weeklyRoute(route:Routing|null, workerId:string, end:Date) {
  return !!route && route.wiseWorkerId===workerId && getPayrollDateKey(end)>=route.firstPeriod;
}
export function assertWeeklyDates(start:Date,end:Date) {
  const week=getPayrollWeekRange(start);
  if (+start!==+week.start || +end!==+week.end-1 || +end>=Date.now())
    throw new PayrollError('Choose one completed Sunday–Saturday week for this employee.',400);
}
async function recipient(workerId:string){
  const rows = await db.select({name:wiseRecipients.name,recipient:wiseRecipients.wiseRecipientId,currency:wiseRecipients.currency})
    .from(wiseRecipients).where(eq(wiseRecipients.userId,workerId));
  return rows.length===1 && rows[0].recipient ? rows[0] : null;
}
export async function routingStatus(input?:unknown, actor?:string){
  const saved=await readRouting();
  if(input!==undefined && saved) throw new PayrollError('Payroll routing already exists. Refresh to see it.');
  if(actor && input===undefined) throw new PayrollError('Choose a mapping file first.',400);
  const routing=input===undefined?saved:parseRouting(input);
  if(!routing) return {configured:false,quickbooks:[],wiseName:null,firstWeek:null,connected:false,recipientName:null};
  const ids=[routing.wiseWorkerId,...routing.employees.map(e=>e.workerId)];
  const rows=await db.select({id:users.id,name:users.displayName,username:users.username,active:users.isActive,type:users.employmentType})
    .from(users).where(inArray(users.id,ids));
  if(rows.length!==ids.length || rows.some(r=>!r.active||r.type!=='employee'))
    throw new PayrollError('Check the active Timeclock employees in this mapping.');
  const names=new Map(rows.map(r=>[r.id,r.name||r.username]));
  const link=await recipient(routing.wiseWorkerId);
  const profile=await getWiseProfile();
  if(actor) {
    const value=seal({routing,actor,created:new Date().toISOString()});
    const inserted=await db.insert(appSettings).values({key:key(),value}).onConflictDoNothing().returning({key:appSettings.key});
    if(!inserted.length) throw new PayrollError('Routing changed. Refresh before continuing.');
  }
  return {configured:!!saved||!!actor,quickbooks:routing.employees.map(e=>names.get(e.workerId)),
    wiseWorkerId:routing.wiseWorkerId,wiseName:names.get(routing.wiseWorkerId),firstWeek:routing.firstPeriod,
    connected:profile?.type==='BUSINESS',recipientName:link?.name??null};
}
export async function weeklyReview(start:unknown,quote?:{totalPay:number}){
  const route=await readRouting();
  if(!route)throw new PayrollError('Configure payroll routing first.');
  const current=getPayrollWeekRange(new Date());
  const latest=getPayrollWeekRange(new Date(+current.start-1)).weekKey;
  const day=start===undefined?(latest<route.firstPeriod?route.firstPeriod:latest):start;
  if(typeof day!=='string'||day<route.firstPeriod||day>current.weekKey)
    throw new PayrollError('Select a week within the configured schedule.',400);
  const {wiseWeek}=await import('./wise-week');
  const review=await wiseWeek(route.wiseWorkerId,day);
  if(!quote) return review;
  if(!review.closed || review.issues.length || !review.totalPay || review.totalPay!==quote.totalPay)
    throw new PayrollError('Check the current hours and amount before requesting a quote.');
  const link=await recipient(route.wiseWorkerId);
  if(!link?.recipient)throw new PayrollError('Link a verified Wise recipient first.');
  const {wisePreview}=await import('./wise-preview');
  try{return await wisePreview(link.recipient,link.currency,review.totalPay);}
  catch{throw new PayrollError('Could not verify the linked Wise recipient and exact USD quote. No transfer was made.',502);}
}
