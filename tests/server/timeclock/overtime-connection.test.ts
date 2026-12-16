import { test, expect, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(()=>({ env:vi.fn(),seal:vi.fn((x:unknown)=>JSON.stringify(x)) }));
vi.mock('../../../server/env',()=>({env:mocks.env}));
vi.mock('../../../server/lib/seal',()=>({sealingConfigured:()=>true,seal:mocks.seal,unseal:JSON.parse}));
vi.mock('../../../server/money/approvals',()=>({}));
import { qboConnectUrl, qboCallback, hasPayrollConnection, setQboFetch } from '../../../server/money/qbo';
import { qboClient } from '../../../server/accounting/client';
import type { Db } from '../../../server/db';
const config={APP_URL:'https://example.test',QBO_CLIENT_ID:'client',QBO_CLIENT_SECRET:'dummy',QBO_ENVIRONMENT:'sandbox'};
const row: Record<string,unknown>={};
const fake={
  insert:()=>({values:(val:object)=>({onConflictDoUpdate:()=>Object.assign(row,val)})}),
  update:()=>({set:(val:object)=>({where:()=>Object.assign(row,val)})}),
  select:()=>({from:()=>({where:()=>[row]})}),
} as unknown as Db;
beforeEach(()=>{
  mocks.env.mockReturnValue(config);
  for(const k of Object.keys(row))delete row[k];
  setQboFetch(async()=>Response.json({access_token:'example',refresh_token:'mock',expires_in:3600}));
  return ()=>setQboFetch(null);
});
test('existing accounting consent alone is never reused for payroll access',async()=>{
  const url=new URL(await qboConnectUrl(fake));
  expect(url.searchParams.get('scope')).toBe('com.intuit.quickbooks.accounting');
  mocks.env.mockReturnValue({...config,QBO_PAYROLL_SCOPE:'true'});
  await qboCallback(fake,{realmId:'1',state:String(row.pendingState),code:'example'},'admin');
  expect(await hasPayrollConnection(fake,'1')).toBe(false);
});
test('payroll authorization is company specific and incomplete time responses fail closed',async()=>{
  mocks.env.mockReturnValue({...config,QBO_PAYROLL_SCOPE:'true'});
  const url=new URL(await qboConnectUrl(fake));
  expect(url.searchParams.get('scope')).toContain('payroll.compensation.read');
  await qboCallback(fake,{realmId:'1',state:String(row.pendingState),code:'example'},'admin');
  expect(await hasPayrollConnection(fake,'1')).toBe(true);
  expect(await hasPayrollConnection(fake,'2')).toBe(false);
  const client=await qboClient(fake);
  setQboFetch(async()=>Response.json({}));
  await expect(client!.query('TimeActivity')).rejects.toThrow('incomplete');
  setQboFetch(async()=>Response.json({QueryResponse:{}}));
  expect(await client!.query('TimeActivity')).toEqual([]);
});
