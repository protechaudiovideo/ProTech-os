// Real PostgreSQL, simulated Stripe SDK. No network calls or customer communications.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { customers, projects, serviceSites } from '@shared/schema';
import { addDays, localDate } from '../../server/lifecycle/store';
import { createMilestoneSchedule } from '../../server/money/milestones';
import { issue } from '../../server/money/invoices';
import { recordHandoverEvidence, recordInstallationEvidence } from '../../server/money/evidence';
import { recordManualPayment } from '../../server/money/payments';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { handleStripeEvent } from '../../server/money/webhooks';
import { billingExceptions, runServiceBilling, serviceBillingCsv } from '../../server/service/billing';
import { anniversary, blocked, firstDue, type Contract, type Authority } from '../../server/service/billing-rules';
import { serviceProvider, serviceWebhookCoverage, type Provider } from '../../server/service/billing-provider';
import { db, resetDb } from './helpers';

vi.mock('../../server/service/billing-provider', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/service/billing-provider')>(), serviceProvider:vi.fn(),
}));

const day = localDate();
const when = (date:string) => Date.parse(date+'T17:00:00Z') / 1000;
const amount = 182520;
function sandbox(alarm=false) {
  const amount = alarm ? 6000 : 182520;
  const cadence=alarm?'monthly':'annual';
  const invoices = new Map<string, ReturnType<typeof renewal>>();
  const intents = new Map<string, ReturnType<typeof paid>>();
  const item = {price:{unit_amount:amount,currency:'usd',recurring:{interval:alarm?'month':'year',interval_count:1}},quantity:1,current_period_end:0};
  const sub = {id:'sub_fixture',livemode:false,customer:'cus_one',status:'active',default_payment_method:'pm_one',
    latest_invoice:'',items:{data:[item]},metadata:{}};
  let created = false;
  function paid(n:number) {
    return {id:'pi_'+n,customer:'cus_one',livemode:false,status:'succeeded',amount_received:amount,amount,currency:'usd',
      latest_charge:{id:'ch_'+n,status:'succeeded',disputed:false,amount_refunded:0,balance_transaction:{fee:104}}};
  }
  function renewal(n:number) {
    const start = when(anniversary(day,cadence,n)), end = when(anniversary(day,cadence,n+1));
    return {id:'in_'+n,customer:'cus_one',livemode:false,status:'paid',total:amount,amount_due:amount,amount_paid:amount,currency:'usd',
      billing_reason:n?'subscription_cycle':'subscription_create',lines:{data:[{amount,period:{start,end}}]},
      parent:{subscription_details:{subscription:sub.id}},payments:{data:[{status:'paid',payment:{payment_intent:'pi_'+n}}]},
      status_transitions:{paid_at:start}};
  }
  function advance(n:number) {
    const invoice=renewal(n), pi=paid(n);
    sub.latest_invoice=invoice.id;
    item.current_period_end=invoice.lines.data[0].period.end;
    invoices.set(invoice.id,invoice);intents.set(pi.id,pi);
    return {invoice,pi};
  }
  const first=advance(0);
  const stripe = {
    products:{retrieve:async()=>({active:true,livemode:false})},
    customers:{retrieve:async()=>({livemode:false})}, invoiceItems:{list:async()=>({data:[]})},
    paymentMethods:{retrieve:async()=>({id:'pm_one',livemode:false,type:alarm?'card':'us_bank_account',customer:'cus_one'})},
    mandates:{retrieve:async()=>({type:'multi_use',status:'active',livemode:false,payment_method:'pm_one'})},
    subscriptionSchedules:{list:()=>[] as {status:string}[]},
    subscriptions:{
      list:()=>created?[sub]:[],
      create:vi.fn(async(input:{metadata:object;cancel_at?:number},_opts:unknown)=>{
        if(input.cancel_at)Object.assign(sub,{cancel_at:input.cancel_at});
        created=true;sub.metadata=input.metadata;
        if (result.crash) throw new Error('Simulate network loss after successful create');
        return sub;
      }),
      retrieve:async()=>sub,update:vi.fn(async(_id:string,changes:object)=>Object.assign(sub,changes)),
    },
    invoicePayments:{list:vi.fn(async()=>({has_more:false,data:[] as any[]}))},
    invoices:{list:()=>[...invoices.values()],retrieve:async(id:string)=>invoices.get(id)},
    paymentIntents:{retrieve:async(id:string)=>intents.get(id)},
  };
  const result={stripe,advance,first,crash:false,sub};
  vi.mocked(serviceProvider).mockResolvedValue({stripe,account:'acct_fixture',live:false,writable:true} as unknown as Provider);
  return result;
}

async function fixture(project=false,alarm=false,fixedUntil?:string) {
  const amount = alarm ? 6000 : 182520;
  const cadence=alarm?'monthly':'annual';
  const [customer] = await db.insert(customers).values({displayName:'Test resident'}).returning();
  const [site] = await db.insert(serviceSites).values({customerId:customer.id,name:'Home',address:'1 Test Lane'}).returning();
  const [job] = await db.insert(projects).values({customerId:customer.id,name:'Setup',priceCents:3200000}).returning();
  if(project){
    await db.execute(sql`
      insert into proposals.tenants(id,name,company,created_at,updated_at) values ('t','Firm','{}','today','today');
      insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values ('c','t','Customer',1,'today','today');
      insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values ('o','t','c','Job','won',1,'today','today');
      insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at,accepted_publication_id)
        values ('q','t','o','Q1',1,'accepted','','{}',1,'today','today','pub');
      insert into proposals.publications(id,tenant_id,quote_id,quote_number,quote_version,fingerprint,document,created_at)
        values ('pub','t','q','Q1',1,'test','{}','today');`);
    await db.execute(sql`insert into core.service_choices(publication_id,job_id,customer_id,result) values('pub',${job.id},${customer.id},'linked')`);
  }
  const [c]=(await db.execute(sql`insert into core.service_contracts(customer_id,site_id,job_id,proposal_ref,family,tier,cadence,amount_cents,terms,starts,
      acceptance,"authorization",collection,billing_owner,tax_status,cleared,stripe_customer,stripe_method)
    values(${customer.id},${site.id},${project?job.id:null},${project?'pub':null},${alarm?'monitoring':'support'},${alarm?'intrusion_fire':'priority'},${cadence},${amount},
    ${JSON.stringify({renewal:fixedUntil?'fixed':'automatic',document:'doc',cancellation:'Reviewed'})}::jsonb,${project?null:day},'accepted','valid','pending','stripe','exempt',true,'cus_one','pm_one') returning id`)).rows;
  if(fixedUntil)await db.execute(sql`update core.service_contracts set ends=${fixedUntil}`);
  const proof={customer:customer.id,site:site.id,version:1,terms:{document:'doc'},amountCents:amount,cadence,address:site.address};
  await db.execute(sql`insert into core.service_authorizations(contract_id,version,payer,payer_email,terms,snapshot,intent_id,customer_ref,method_ref,mandate_ref,method_type,livemode,verified_at)
    values(${c.id},1,'Test','payer@example.test','Consent',${JSON.stringify(proof)}::jsonb,'seti_test','cus_one','pm_one','mandate_x',${alarm?'card':'us_bank_account'},false,now())`);
  return {job,site,id:c.id,api:sandbox(alarm)};
}
async function completeProject(jobId:string) {
  const by={userId:null,name:'Synthetic PM'};
  await db.transaction(async tx=>{
    await recordInstallationEvidence(tx,jobId,{event:'first_install_day',revision:0,occurredOn:day,note:'First equipment installed'},by);
    await recordHandoverEvidence(tx,jobId,day,day,by,'Confirmed programming, training and normal use.');
  });
}
const contract=async()=> (await db.execute(sql`select *,day_one::text,ends::text,paid_through::text from core.service_contracts`)).rows[0];
const ledger=async()=> (await db.execute(sql`select * from core.service_ledger order by period_start`)).rows;
beforeEach(async()=>{
  await resetDb();
  vi.stubEnv('STRIPE_SERVICE_PRODUCT_SUPPORT','prod_fixture');
  vi.stubEnv('STRIPE_SERVICE_PRODUCT_MONITORING','prod_monitoring');
  vi.stubEnv('STRIPE_SERVICE_ACCOUNT_ID','acct_fixture');
  setPayGateway(createFakeStripe());
});
afterEach(()=>{vi.unstubAllEnvs();setPayGateway(null);});

it('recovers a lost create response and two missed annual renewals without another charge',async()=>{
  const {api}=await fixture();
  api.crash=true;
  expect(await runServiceBilling(db)).toEqual({error:1});
  expect((await contract()).stripe_subscription).toBeNull();
  expect(await runServiceBilling(db)).toEqual({managed:1});
  api.advance(1);api.advance(2);
  await runServiceBilling(db);
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
  expect(await ledger()).toHaveLength(3);
  expect(await contract()).toMatchObject({stripe_subscription:api.sub.id,coverage:'active',paid_through:addDays(anniversary(day,'annual',3),-1)});
  expect((await serviceBillingCsv(db)).split('\r\n')).toHaveLength(4);
});

it.each(['customer.subscription.created','invoice.created'])('recovers %s against a reservation before the local subscription link exists',async type=>{
  const {api}=await fixture();
  api.crash=true;
  expect(await runServiceBilling(db)).toEqual({error:1});
  expect((await contract()).stripe_subscription).toBeNull();
  const obj=type.startsWith('invoice.') ? {...api.first.invoice,parent:{subscription_details:{subscription:api.sub.id,metadata:api.sub.metadata}}} : api.sub;
  const evt={id:'evt_early',type,livemode:false,data:{object:obj}};
  expect(await handleStripeEvent(db,{...evt,id:'evt_foreign',data:{object:{...obj,customer:'cus_elsewhere'}}})).toBe('ignored');
  expect(await handleStripeEvent(db,evt)).toBe('processed');
  expect(await handleStripeEvent(db,evt)).toBe('duplicate');
  expect((await contract()).stripe_subscription).toBe(api.sub.id);
  expect(await ledger()).toHaveLength(1);
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('links a renewal intent received before the invoice event and rejects foreign or ambiguous invoice payments',async()=>{
  const {api}=await fixture();
  await runServiceBilling(db);
  const {invoice,pi}=api.advance(1);
  const link={livemode:false,payment:{payment_intent:pi.id},invoice};
  const evt={id:'evt_renewal',type:'payment_intent.succeeded',livemode:false,data:{object:pi}};
  api.stripe.invoicePayments.list.mockResolvedValueOnce({data:[link],has_more:true})
    .mockResolvedValueOnce({data:[{...link,invoice:{...invoice,customer:'cus_other'}}],has_more:false})
    .mockResolvedValueOnce({data:[link],has_more:false});
  expect(await handleStripeEvent(db,{...evt,id:'evt_multiple'})).toBe('ignored');
  expect(await handleStripeEvent(db,{...evt,id:'evt_other'})).toBe('ignored');
  expect(await ledger()).toHaveLength(1);
  expect(await handleStripeEvent(db,evt)).toBe('processed');
  expect(await ledger()).toHaveLength(2);
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('requires cleared documented project settlement and prevents collection after reversals',async()=>{
  const {job,api}=await fixture(true);
  const {milestones}=await createMilestoneSchedule(db,job.id,{terms:'standard',userId:null});
  const final=milestones.find(m=>m.isServiceCompletion)!;
  expect(final.trigger).toBe('substantial_completion');
  for(const m of milestones.slice(0,2)) {
    await recordManualPayment(db,{milestoneId:m.id,amountCents:m.amountCents,method:'check',userId:null});
    await runServiceBilling(db);
  }
  await completeProject(job.id);
  const {invoice}=await issue(db,{sourceKey:'milestone:'+final.id,kind:'final',jobId:job.id,customerId:null,
    milestoneId:final.id,label:'Completion',amountCents:final.amountCents,dispatch:false});
  await runServiceBilling(db);
  await recordManualPayment(db,{invoiceId:invoice.id,amountCents:1000,method:'check',userId:null});
  await runServiceBilling(db);
  const p=await recordManualPayment(db,{invoiceId:invoice.id,amountCents:final.amountCents-1000,method:'check',userId:null});
  await runServiceBilling(db);
  expect((await billingExceptions(db))[0]?.reason).toMatch(/manual funds/);
  const proof={invoiceId:invoice.id,clearedOn:day,actor:'admin',evidence:'Cleared on statement'};
  await db.execute(sql`update core.service_contracts set manual_clearance=${JSON.stringify(proof)}::jsonb`);
  await db.execute(sql`update core.payments set status='pending' where id=${p.id}`);
  await runServiceBilling(db);
  await db.execute(sql`update core.payments set status='refunded' where id=${p.id}`);
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  await db.execute(sql`update core.payments set status='succeeded' where id=${p.id}`);
  await Promise.all([runServiceBilling(db),runServiceBilling(db)]);
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
  expect(api.stripe.subscriptions.create.mock.calls[0][0]).toMatchObject({items:[{price_data:{unit_amount:amount,recurring:{interval:'year'}}}]});
  expect(await contract()).toMatchObject({day_one:day,coverage:'active'});
  await db.execute(sql`update core.payments set status='partially_refunded',refunded_cents=10 where id=${p.id}`);
  await runServiceBilling(db);
  expect(await contract()).toMatchObject({collection:'hold',coverage:'active'});
  await db.execute(sql`update core.payments set status='disputed',refunded_cents=0 where id=${p.id}`);
  await runServiceBilling(db);
  expect(await contract()).toMatchObject({collection:'hold',coverage:'active'});
  expect(api.stripe.subscriptions.update).toHaveBeenCalledWith(api.sub.id,expect.objectContaining({pause_collection:{behavior:'keep_as_draft'}}),expect.anything());
});

it('uses current Stripe state on delayed, repeated and out-of-order invoice webhooks',async()=>{
  const {api}=await fixture();
  api.first.pi.status='processing';
  await runServiceBilling(db);
  expect(await contract()).toMatchObject({collection:'processing',paid_through:null,coverage:'pending'});
  expect((await ledger())[0]).toMatchObject({status:'processing',paid_cents:0,fee_cents:104,net_cents:null});
  api.first.pi.status='requires_action';
  await runServiceBilling(db);
  expect((await ledger())[0].status).toBe('action');
  api.first.pi.status='succeeded';
  const event={id:'evt_a',livemode:false,type:'invoice.paid',data:{object:{id:'in_0',subscription:api.sub.id}}};
  expect(await handleStripeEvent(db,event)).toBe('processed');
  expect(await handleStripeEvent(db,event)).toBe('duplicate');
  expect(await handleStripeEvent(db,{...event,id:'evt_b',type:'invoice.payment_failed'})).toBe('processed');
  expect(await contract()).toMatchObject({collection:'paid',coverage:'active'});
  api.first.pi.latest_charge.disputed=true;
  expect(await handleStripeEvent(db,{...event,id:'evt_c',type:'charge.dispute.created',data:{object:{id:'dp_one',payment_intent:'pi_0'}}})).toBe('processed');
  expect(await contract()).toMatchObject({collection:'hold',coverage:'active'});
  expect(await ledger()).toHaveLength(1);
});

it('never debits a mismatched authorization, duplicate property, unapproved transition or canceled agreement',async()=>{
  const {api,site}=await fixture();
  await db.execute(sql`update core.service_contracts set stripe_customer='cus_wrong'`);
  await runServiceBilling(db);
  await db.execute(sql`update core.service_contracts set stripe_customer='cus_one'`);
  const [second]=await db.insert(serviceSites).values({name:'Other',address:site.address,customerId:site.customerId}).returning();
  await runServiceBilling(db);
  await db.execute(sql`update core.service_sites set archived_at=now() where id=${second.id}`);
  await db.execute(sql`update core.service_contracts set migration='review'`);
  await runServiceBilling(db);
  await db.execute(sql`update core.service_contracts set migration='native', cancellation='scheduled'`);
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
});

it('honors end dates and recurring anchors, with separate monitoring checks',()=>{
  const base={billing_owner:'stripe',migration:'native',cleared:true,site_verified:true,acceptance:'accepted',authorization:'valid',stripe_customer:'cus',
    stripe_method:'pm',version:1,tax_status:'exempt',terms:{document:'doc',cancellation:'Policy',renewal:'automatic'},amount_cents:6000,
    credit_cents:0,provider:'Station',system_ref:'Panel',family:'monitoring',provider_active:'2026-12-01',tier:'intrusion_fire',fire:true} as Contract;
  const auth={version:1,customer_ref:'cus',method_ref:'pm',method_type:'card',livemode:false} as Authority;
  expect(blocked(base,auth,false)).toBeNull();
  expect(blocked({...base,fire:false},auth,false)).toBeTruthy();
  expect(blocked({...base,provider_active:null},auth,false)).toBeTruthy();
  expect(blocked(base,{...auth,method_type:'us_bank_account'},false)).toBeTruthy();
  expect(blocked(base,undefined,false)).toBeTruthy();
  expect(firstDue({...base,free_until:'2027-01-01',paid_through:'2027-03-08'},'2026-11-01')).toBe('2027-03-09');
  expect(anniversary('2024-02-29','annual',4)).toBe('2028-02-29');
  expect(anniversary('2026-11-30','quarterly')).toBe('2027-02-28');
});

it('starts monthly card monitoring only after an explicit commissioning record and never disconnects it on a payment problem',async()=>{
  const {api}=await fixture(false,true);
  await runServiceBilling(db);
  await db.execute(sql`update core.service_contracts set provider='Central station',system_ref='Panel',provider_active=${day}`);
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  await db.execute(sql`update core.service_contracts set fire=true`);
  expect(await runServiceBilling(db)).toEqual({managed:1});
  expect(api.stripe.subscriptions.create.mock.calls[0][0]).toMatchObject({items:[{
    price_data:{unit_amount:6000,product:'prod_monitoring',recurring:{interval:'month',interval_count:1}}
  }]});
  const second=api.advance(1);
  second.invoice.status='open';
  second.pi.latest_charge.status='failed';
  await runServiceBilling(db);
  expect(await contract()).toMatchObject({collection:'failed',coverage:'active',provider:'Central station',fire:true});
  expect((await billingExceptions(db))[0].reason).toContain('failed');
  second.invoice.status='paid';
  second.pi.latest_charge.status='succeeded';
  await runServiceBilling(db);
  expect((await ledger()).map(l=>l.status)).toEqual(['paid','paid']);
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it.each(['returned','refunded'])('places a %s payment in review without erasing signed coverage or retrying it independently',async kind=>{
  const {api}=await fixture();
  await runServiceBilling(db);
  if(kind==='returned')api.first.pi.latest_charge.status='failed';
  else api.first.pi.latest_charge.amount_refunded=123;
  await runServiceBilling(db);
  await runServiceBilling(db);
  expect(await contract()).toMatchObject({coverage:'active',collection:'hold'});
  expect((await ledger())[0]).toMatchObject({status:kind,refund_cents:kind==='refunded'?123:0});
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('routes cancellation to the existing subscription, resumes only with explicit approval and stops on revoked mandates',async()=>{
  const {api,id}=await fixture();
  await runServiceBilling(db);
  await db.execute(sql`update core.service_contracts set cancellation='scheduled', cancel_on=${anniversary(day,'annual')}`);
  await runServiceBilling(db);
  expect(api.sub).toMatchObject({cancel_at_period_end:true});
  expect((await contract()).next_bill).toBeNull();
  await db.execute(sql`update core.service_contracts set cancellation='none',cancel_on=null,collection='pending'`);
  await db.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason)
    values(${id},'resume',${day},'Admin','Client asked to resume')`);
  await runServiceBilling(db);
  expect(api.sub).toMatchObject({cancel_at_period_end:false});
  api.stripe.mandates.retrieve=async()=>({type:'multi_use',status:'inactive',livemode:false,payment_method:'pm_one'});
  expect(await handleStripeEvent(db,{id:'evt_revoke',type:'mandate.updated',livemode:false,
    data:{object:{id:'mandate_x'}}})).toBe('processed');
  expect(await contract()).toMatchObject({collection:'hold',authorization:'revoked'});
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('does not start on a disabled worker or a processing event, and rejects other accounts and modes',async()=>{
  const {api}=await fixture();
  const p=(await serviceProvider(db))!;
  p.writable=false;
  expect(await runServiceBilling(db)).toEqual({ready:1});
  p.writable=true;
  const event={id:'evt_wrong',type:'invoice.paid',data:{object:{id:'in_0',subscription:api.sub.id}}};
  expect(await handleStripeEvent(db,{...event,livemode:true})).toBe('ignored');
  const other={...event,id:'evt_account',livemode:false,account:'acct_unknown'};
  expect(await handleStripeEvent(db,other)).toBe('ignored');
  await db.execute(sql`update core.service_contracts set free_until=${addDays(day,7)}`);
  expect(await runServiceBilling(db)).toEqual({waiting:1});
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
});

it('requires one enabled webhook in the correct mode at the exact endpoint with service events',()=>{
  const base='https://os.example.test';
  const webhook={url:base+'/api/webhooks/stripe',enabled_events:['*'],livemode:false,status:'enabled'} as const;
  const endpoint={...webhook,enabled_events:[...webhook.enabled_events]};
  expect(serviceWebhookCoverage([endpoint],false,base).ready).toBe(true);
  expect(serviceWebhookCoverage([endpoint],true,base).ready).toBe(false);
  expect(serviceWebhookCoverage([endpoint],false,base+'.invalid').ready).toBe(false);
  expect(serviceWebhookCoverage([{...endpoint,status:'disabled'}],false,base).ready).toBe(false);
  expect(serviceWebhookCoverage([endpoint,endpoint],false,base).ready).toBe(false);
  const incomplete=serviceWebhookCoverage([{...endpoint,enabled_events:['invoice.paid']}],false,base);
  expect(incomplete.ready).toBe(false);
  expect(incomplete.missing).toContain('mandate.updated');
  expect(incomplete.missing).not.toContain('invoice.paid');
});

it('refuses to start with an unverified webhook, customer balance or prior subscription schedule',async()=>{
  const {api}=await fixture();
  const provider=(await serviceProvider(db))!;
  provider.writeBlock='Webhook missing';
  provider.writable=false;
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect((await billingExceptions(db))[0].reason).toBe('Webhook missing');
  provider.writeBlock=undefined;
  provider.writable=true;
  api.stripe.customers.retrieve=async()=>({livemode:false,invoice_credit_balance:{usd:-100}});
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect((await billingExceptions(db))[0].reason).toContain('credits');
  api.stripe.customers.retrieve=async()=>({livemode:false});
  for(const status of ['not_started','active']){
    api.stripe.subscriptionSchedules.list=()=>[{status}];
    expect(await runServiceBilling(db)).toEqual({review:1});
    expect((await billingExceptions(db))[0].reason).toContain('schedule');
  }
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  api.stripe.subscriptionSchedules.list=()=>[{status:'completed'}];
  expect(await runServiceBilling(db)).toEqual({managed:1});
});

it('blocks a new charge on a cancellation request and preserves existing coverage pending administrator review',async()=>{
  const {api,id}=await fixture();
  const action=(kind:string)=>db.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason)
    values(${id},${kind},${day},'Fixture','Request')`);
  await action('request_cancel');
  await action('clear');
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  expect((await billingExceptions(db))[0].reason).toContain('Urgent cancellation request');
  await action('resume');
  expect(await runServiceBilling(db)).toEqual({managed:1});
  await action('request_cancel');
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect(api.stripe.subscriptions.update).not.toHaveBeenCalled();
  expect((await billingExceptions(db))[0].reason).toContain('Urgent cancellation request');
  expect(await contract()).toMatchObject({coverage:'active',cancellation:'none'});
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('records an incomplete first invoice without making unsupported subscription updates',async()=>{
  const {api}=await fixture();
  api.sub.status='incomplete';
  api.sub.default_payment_method='pm_prev';
  api.first.pi.status='requires_action';
  api.first.invoice.status='open';
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect((await ledger())[0]).toMatchObject({status:'action',paid_cents:0});
  expect(await contract()).toMatchObject({collection:'action',paid_through:null});
  expect(api.stripe.subscriptions.update).not.toHaveBeenCalled();
  api.sub.status='active';
  api.first.pi.status='succeeded';
  api.first.invoice.status='paid';
  expect(await runServiceBilling(db)).toEqual({managed:1});
  expect((await ledger())[0]).toMatchObject({status:'paid',paid_cents:amount});
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

// Deliberately isolated from the ordinary Stripe environment. Supply explicit
// sandbox-only credentials and use the dedicated billing test database.
// This exercise passes a real SDK through the provider seam used by the worker.
it.skipIf(process.env.RUN_SERVICE_TEST_CLOCK !== 'synthetic-sandbox-only')(
  'sandbox only: collects Priority once and reconciles two annual renewals with a Stripe clock',
  async () => {
    const key=process.env.SERVICE_CLOCK_KEY ?? '',account=process.env.SERVICE_CLOCK_ACCOUNT ?? '';
    const product=process.env.SERVICE_CLOCK_PRODUCT ?? '';
    if (!/^(sk|rk)_test_/.test(key) || !/^acct_[a-zA-Z0-9]+$/.test(account) || !/^prod_[a-zA-Z0-9]+$/.test(product))
      throw new Error('Explicit sandbox account, restricted test key and test product required');
    const {default:Stripe}=await import('stripe');
    const {STRIPE_API_VERSION}=await import('../../server/proposals/services/payments/gateway');
    const stripe=new Stripe(key,{apiVersion:STRIPE_API_VERSION,maxNetworkRetries:0,timeout:15000,telemetry:false});
    if ((await stripe.accounts.retrieveCurrent()).id!==account || (await stripe.balance.retrieve()).livemode)
      throw new Error('Sandbox identity mismatch');
    const testProduct=await stripe.products.retrieve(product);
    if (!testProduct.active || testProduct.livemode) throw new Error('Expected active sandbox product');
    const {id}=await fixture();
    vi.stubEnv('STRIPE_SERVICE_PRODUCT_SUPPORT',product);
    vi.stubEnv('STRIPE_SERVICE_ACCOUNT_ID',account);
    const clocks=stripe.testHelpers.testClocks;
    const clock=await clocks.create({frozen_time:when(day),name:'Synthetic service billing test'});
    expect(clock.livemode).toBe(false);
    try {
      const customer=await stripe.customers.create({name:'Synthetic recurring service',test_clock:clock.id});
      const setup=await stripe.setupIntents.create({customer:customer.id,usage:'off_session',confirm:true,
        payment_method:'pm_card_visa',allowed_payment_method_types:['card']});
      if (setup.status!=='succeeded' || setup.livemode || typeof setup.payment_method!=='string')
        throw new Error('Test method setup did not complete');
      await db.execute(sql`update core.service_authorizations set revoked_at=now() where contract_id=${id}`);
      await db.execute(sql`insert into core.service_authorizations(contract_id,version,payer,payer_email,terms,snapshot,intent_id,customer_ref,
        method_ref,method_type,livemode,verified_at) select contract_id,version,payer,payer_email,terms,snapshot,${setup.id},
        ${customer.id},${setup.payment_method},'card',false,now() from core.service_authorizations where contract_id=${id} and intent_id='seti_test'`);
      await db.execute(sql`update core.service_contracts set stripe_customer=${customer.id},stripe_method=${setup.payment_method} where id=${id}`);
      vi.mocked(serviceProvider).mockResolvedValue({stripe,account,live:false,writable:true});
      await runServiceBilling(db);
      const subscription=(await contract()).stripe_subscription;
      expect(subscription).toMatch(/^sub_/);
      for (let n=0;n<=2;n++) {
        if (n) await clocks.advance(clock.id,{frozen_time:when(anniversary(day,'annual',n))+24*3600});
        const timeout=Date.now()+90_000;
        // A clock can be ready while the renewal invoice is still being finalized or paid.
        for (;;) {
          const state=await clocks.retrieve(clock.id);
          if (state.status==='internal_failure') throw new Error('Stripe clock failed');
          if (state.status==='ready') {
            await runServiceBilling(db);
            expect((await contract()).stripe_subscription).toBe(subscription);
            const rows=await ledger();
            if (rows.length>n+1) throw new Error('Unexpected extra sandbox invoice');
            if (rows.length===n+1 && rows.every(r=>r.status==='paid' && r.paid_cents===amount && r.livemode===false)) break;
          }
          if (Date.now()>timeout) throw new Error('Timed out verifying sandbox term '+(n+1));
          await new Promise(resolve=>setTimeout(resolve,2000));
        }
        expect((await contract()).paid_through).toBe(addDays(anniversary(day,'annual',n+1),-1));
      }
      expect((await stripe.subscriptions.list({customer:customer.id,status:'all'})).data).toHaveLength(1);
    } finally {
      // The only object removed is the new synthetic sandbox clock and its test fixtures.
      await clocks.del(clock.id);
    }
  },300_000);

it('an accepted fixed term pins the provider cutoff at creation and cannot be extended by a renewal',async()=>{
  const boundary=anniversary(day,'annual');
  const {api}=await fixture(false,false,addDays(boundary,-1));
  expect(await runServiceBilling(db)).toEqual({managed:1});
  const cutoff=api.stripe.subscriptions.create.mock.calls[0][0].cancel_at!;
  expect(localDate(new Date(cutoff*1000))).toBe(boundary);
  expect(await contract()).toMatchObject({next_bill:null,coverage:'active',ends:addDays(boundary,-1)});
  await db.execute(sql`update core.service_contracts set cancel_on=${addDays(boundary,30)},cancellation='scheduled'`);
  await runServiceBilling(db);
  expect(api.sub).toMatchObject({cancel_at:cutoff,pause_collection:{behavior:'keep_as_draft'}});
  expect(api.stripe.subscriptions.create).toHaveBeenCalledTimes(1);
});

it('will not collect an annual installment outside the accepted term or restart an unknown previous attempt',async()=>{
  const {api}=await fixture(false,false,addDays(day,180));
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect((await billingExceptions(db))[0]?.reason).toContain('Fixed term');
  await db.execute(sql`update core.service_billing_work set activation_key='unknown-attempt',attempted_at=now(),target_customer='cus_one',
    stripe_account='acct_fixture',livemode=false`);
  expect(await runServiceBilling(db)).toEqual({review:1});
  expect((await billingExceptions(db))[0]?.reason).toContain('Unknown Stripe result');
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
});

it('does not silently approve a label-only final milestone or an unrelated change order',async()=>{
  const {api,job}=await fixture(true);
  const {milestones}=await createMilestoneSchedule(db,job.id,{terms:'custom',userId:null,
    milestones:[{label:'Start',percent:50,trigger:'acceptance'},{label:'Final',percent:50}]});
  expect(milestones[1].isServiceCompletion).toBe(false);
  await runServiceBilling(db);
  expect((await billingExceptions(db))[0]?.reason).toContain('designated completion');
  await db.execute(sql`update core.invoice_milestones set is_service_completion=true,trigger='substantial_completion' where id=${milestones[1].id}`);
  await completeProject(job.id);
  const input={sourceKey:'milestone:'+milestones[1].id,jobId:job.id,customerId:null,
    milestoneId:milestones[1].id,label:'Change',amountCents:milestones[1].amountCents,dispatch:false};
  await expect(issue(db,{...input,kind:'change_order'})).rejects.toMatchObject({code:'milestone_kind'});
  await expect(issue(db,{...input,kind:'service'})).rejects.toMatchObject({code:'milestone_kind'});
  // Historical data may still have an unrelated change order tied to the designated milestone.
  const {invoice}=await issue(db,{...input,kind:'final'});
  await db.execute(sql`update core.invoices set kind='change_order' where id=${invoice.id}`);
  await runServiceBilling(db);
  expect((await billingExceptions(db))[0]?.reason).toContain('designated completion');
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
});

it('does not activate from a paid manual milestone without the matching invoice',async()=>{
  const {job,api}=await fixture(true);
  const {milestones}=await createMilestoneSchedule(db,job.id,{terms:'standard',userId:null});
  const final=milestones.find(m=>m.isServiceCompletion)!;
  const payment=await recordManualPayment(db,{milestoneId:final.id,amountCents:final.amountCents,method:'check',userId:null});
  expect(payment.invoiceId).toBeNull();
  expect((await db.execute(sql`select id from core.invoice_milestones
    where id=${final.id} and paid_at is not null and paid_cents=amount_cents`)).rowCount).toBe(1);
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  expect(await contract()).toMatchObject({day_one:null,coverage:'pending',stripe_subscription:null});
});

it('checks clearance version, Stripe mode and inclusive rate before reserving the unchanged signed price', async () => {
  const { api } = await fixture();
  const rate = { id: 'txr_A', active: true, inclusive: false, livemode: false };
  const retrieve = vi.fn(async () => rate);
  Object.assign(api.stripe, { taxRates: { retrieve } });
  await db.execute(sql`update core.service_contracts set tax_status='verified',
    clearance_evidence='{"tax":"verified","taxRateId":"txr_A","version":2}'::jsonb`);
  await runServiceBilling(db);
  expect(retrieve).not.toHaveBeenCalled();
  await db.execute(sql`update core.service_contracts set
    clearance_evidence='{"tax":"verified","taxRateId":"txr_A","version":1}'::jsonb`);
  await runServiceBilling(db);
  expect(retrieve).toHaveBeenCalledWith('txr_A');
  Object.assign(rate, { inclusive: true, livemode: true });
  await runServiceBilling(db);
  Object.assign(rate, { active: false, livemode: false });
  await runServiceBilling(db);
  expect(api.stripe.subscriptions.create).not.toHaveBeenCalled();
  rate.active = true;
  expect(await runServiceBilling(db)).toEqual({ managed: 1 });
  expect(api.stripe.subscriptions.create.mock.calls[0][0]).toMatchObject({
    items: [{ tax_rates: ['txr_A'], price_data: { unit_amount: amount, tax_behavior: 'inclusive' } }],
  });
});
