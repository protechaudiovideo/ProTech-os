import { sendMembershipConfirmation } from './membership-delivery';
// Stripe Billing owns the first invoice, renewals and retries. There is no independent debit path.
// A committed reservation precedes any create request, including across worker crashes.
import { sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Db } from '../db';
import { addDays, localDate } from '../lifecycle/store';
import { type Authority, type Contract, cancellationReview, onAnniversary, blocked, dateAt, firstDue, ref } from './billing-rules';
import { createSubscription, history, methodValid, providerHistory, providerReady, serviceProvider, syncInvoice, updateSubscription, type Provider } from './billing-provider';
import { settlement } from './billing-settlement';

type Work = {
  state: string; reason: string | null; activation_key: string | null; stripe_account: string | null;
  first_due: string | null; livemode: boolean | null; target_customer: string | null; authorized_version: number | null;
};
type Status = 'pending' | 'waiting' | 'review' | 'ready' | 'attempting' | 'managed' | 'ended';

async function inspect(db: Db, id: string, p: Provider | null, run: 'plan' | 'create' | 'sync', invoiceId?: string) {
  const [c] = (await db.execute(sql`select c.*,c.starts::text,c.ends::text,c.paid_through::text,c.free_until::text,
    c.day_one::text,c.provider_active::text,c.next_bill::text,c.cancel_on::text,
    s.archived_at is null and nullif(trim(s.address),'') is not null and not exists(
      select 1 from core.service_sites d where d.customer_id=c.customer_id and d.id<>s.id and d.archived_at is null
        and (d.property_id=s.property_id or lower(trim(d.address))=lower(trim(s.address)))) site_verified,
    (c.family='support' and exists(select 1 from core.service_plans sp where sp.customer_id=c.customer_id
      and (sp.site_id=c.site_id or sp.site_id is null) and sp.status='active')) as overlap
    from core.service_contracts c join core.service_sites s on s.id=c.site_id and s.customer_id=c.customer_id
    where c.id=${id} for update of c,s`)).rows as unknown as Contract[];
  if (!c) return 'missing';
  await db.execute(sql`insert into core.service_billing_work(contract_id) values(${id}) on conflict do nothing`);
  const [w] = (await db.execute(sql`select *,first_due::text from core.service_billing_work where contract_id=${id} for update`)).rows as unknown as Work[];
  const finish = async (state: Status, reason: string | null = null) => {
    await db.execute(sql`update core.service_billing_work set state=${state},reason=${reason},checked_at=now() where contract_id=${id}`);
    if (w.state !== state || w.reason !== reason) await history(db, c, state, c.stripe_subscription, reason);
    return state;
  };
  const [decision] = (await db.execute(sql`select action from core.service_actions where contract_id=${id}
    and action in ('request_cancel','cancel','withdraw','resume','replace','change') order by id desc limit 1`)).rows;
  const requested = decision?.action === 'request_cancel' && c.cancellation === 'none';
  // An unresolved request blocks every first debit, including a previously reserved attempt.
  // Existing subscriptions still need invoice reconciliation and immediate human follow-up.
  if (requested && !c.stripe_subscription && !w.activation_key) return finish('review', cancellationReview);
  const [auth] = (await db.execute(sql`select customer_ref,method_ref,mandate_ref,method_type,version,livemode from core.service_authorizations
    where contract_id=${id} and verified_at is not null and revoked_at is null and length(trim(terms))>0
      and snapshot->>'customer'=${c.customer_id} and snapshot->>'site'=${c.site_id}
      and snapshot->>'amountCents'=${String(c.amount_cents)} and snapshot->>'cadence'=${c.cadence}
      and snapshot->>'version'=${String(c.version)} and snapshot->'terms'->>'document'=${c.terms.document ?? null}
      and snapshot->>'address'=(select address from core.service_sites where id=${c.site_id})
      for update`)).rows as unknown as Authority[];
  const live = p?.live ?? false;
  const today = localDate();
  const facts = await settlement(db, c, live, p?.stripe);
  if (facts.day) await db.execute(sql`update core.service_contracts set day_one=coalesce(day_one,${facts.day}::date)
    where id=${id} and day_one is null`);
  const due = firstDue(c, facts.day ?? null);
  let issue = facts.issue ?? blocked(c, auth, live);
  if (c.day_one && facts.day && c.day_one !== facts.day) issue = 'Reconcile a changed completion date before collection';
  if (w.activation_key && (!p || w.stripe_account !== p.account || w.livemode !== live)) return finish('review', 'Verify original Stripe account and mode');
  if (!p && !facts.waiting && !issue) issue='Stripe unavailable. Check account identity, mode and webhook configuration';
  const key = w.activation_key ?? 'service:' + id + ':v' + c.version + ':' + due;
  let sub: Stripe.Subscription | undefined;
  if (c.stripe_subscription && p) {
    sub = await p.stripe.subscriptions.retrieve(c.stripe_subscription);
  } else if (w.activation_key && p && w.target_customer) {
    const prior = await providerHistory(db,p, c, w.target_customer, key);
    if (prior.length > 1) return finish('review', 'Conflicting subscriptions on this customer');
    sub = prior[0];
    // A concurrent read of an already reserved attempt must not clear the driver's claim.
    if (!sub && run !== 'create' && w.state === 'attempting' && (await db.execute(sql`select 1 from core.service_billing_work
        where contract_id=${id} and attempted_at > now()-interval '5 minutes'`)).rowCount) return 'busy';
    if (!sub && run !== 'create') return finish('review', 'Unknown Stripe result. Reconcile before retrying');
  }

  if (!sub) {
    if (requested) return finish('review', cancellationReview);
    if (c.stripe_subscription) return finish('review', 'Stripe unavailable');
    if (c.cancellation !== 'none' || c.cancel_on) return finish('ended', 'First charge blocked by cancellation');
    if (facts.waiting) return finish('waiting', facts.issue);
    if (issue) return finish('review', issue);
    if (!due || c.collection !== 'pending') return finish('review', 'Review start or collection hold');
    if (c.terms.renewal === 'fixed' && c.ends && !onAnniversary(due,c.cadence,addDays(c.ends,1)))
      return finish('review','Fixed term must end on an installment boundary');
    if (due > today) return finish('waiting', 'Next eligible date ' + due);
    if (due !== today || c.ends && c.ends < today) return finish('review', 'Past due start. Confirm dates before collecting');
    if (p?.writeBlock) return finish('review', p.writeBlock);
    if (!p?.writable || run === 'sync') return finish('ready', 'Collection disabled or waiting for worker');
    const product = (c.family === 'support' ? process.env.STRIPE_SERVICE_PRODUCT_SUPPORT : process.env.STRIPE_SERVICE_PRODUCT_MONITORING) ?? '';
    if (!/^prod_[a-zA-Z0-9]+$/.test(product)) return finish('review', 'Configure verified Stripe service product');
    if (!auth || !await methodValid(p, c, auth)) return finish('review', 'Method detached or mandate revoked');
    const warning = await providerReady(p,c,product);
    if (warning) return finish('review', warning);
    if (run === 'plan') {
      if ((await providerHistory(db,p,c,c.stripe_customer,key)).length) return finish('review', 'Prior subscription requires reconciliation');
      await db.execute(sql`update core.service_billing_work set activation_key=${key},attempted_at=now(),first_due=${due},
        target_customer=${c.stripe_customer},stripe_account=${p.account},livemode=${p.live},authorized_version=${c.version}
        where contract_id=${id}`);
      return finish('attempting');
    }
    if (w.activation_key !== key || w.state !== 'attempting' || w.first_due !== due || w.target_customer !== c.stripe_customer ||
      w.authorized_version !== c.version) return finish('review', 'Activation changed during preparation');
    sub = await createSubscription(p, c, auth, key, product);
  }
  if (!p || !w.activation_key || sub.metadata.protech_activation !== w.activation_key || sub.metadata.protech_contract !== id ||
      sub.metadata.protech_site !== c.site_id || ref(sub.customer) !== w.target_customer || sub.livemode !== live)
    return finish('review', 'Subscription identity mismatch');
  if (!c.stripe_subscription) {
    c.stripe_subscription = sub.id;
    await db.execute(sql`update core.service_contracts set stripe_subscription=${sub.id},starts=coalesce(starts,${w.first_due}::date)
      where id=${id}`);
    await history(db, c, 'linked', sub.id, sub.status);
  }
  if (w.target_customer !== c.stripe_customer) issue = 'Payer changed. Review subscription';
  if (c.collection === 'hold' || ['cancelled','withdrawn'].includes(c.cancellation) || c.cancel_on && c.cancel_on <= today)
    issue = 'Stop future collection. Review coverage separately';
  if (!issue && auth && !await methodValid(p, c, auth)) issue = 'Method detached or mandate revoked';
  const item = sub.items.data[0];
  if (sub.items.data.length !== 1 || !item || item.price.unit_amount !== c.amount_cents || item.price.currency !== 'usd' ||
    item.quantity !== 1 || item.price.recurring?.interval !== (c.cadence === 'annual' ? 'year' : 'month') ||
    item.price.recurring?.interval_count !== (c.cadence === 'quarterly' ? 3 : 1) || w.authorized_version !== c.version)
    issue = 'Reconcile signed amendment before renewal';
  const latest = ref(sub.latest_invoice);
  const refs = new Set<string>();
  if (latest) refs.add(latest);
  if (invoiceId) refs.add(invoiceId);
  if (run === 'plan') {
    for await (const inv of p.stripe.invoices.list({ subscription: sub.id, limit: 100 })) refs.add(inv.id);
  }
  let status = 'review';
  for (const invId of refs) {
    const invoice = await syncInvoice(db,p,c,sub,invId);
    if (invId === latest) status = invoice.status;
  }
  const [unsafe] = (await db.execute(sql`select status from core.service_ledger where contract_id=${id}
    and status in ('disputed','refunded','review','void','returned') limit 1`)).rows;
  if (unsafe) issue = 'Review invoice ' + String(unsafe.status);
  if (!latest || status === 'review') issue='Review subscription invoice before future collection';
  const ended = ['canceled','incomplete_expired'].includes(sub.status);
  const next = item && !ended ? dateAt(item.current_period_end) : null;
  if (next && w.first_due) {
    // Recalculate from the anchor, including leap dates, rather than compounding bank delays or February truncation.
    if (!onAnniversary(w.first_due,c.cadence,next) && next!==c.cancel_on)
      issue = 'Provider date differs from the agreed anniversary';
  }
  if (next && (c.free_until && c.free_until >= next || c.paid_through && c.paid_through >= next))
    issue = 'Coverage extension overlaps next Stripe period';
  const [lastAction] = (await db.execute(sql`select action from core.service_actions where contract_id=${id}
    and action in ('resume','cancel','withdraw','hold') order by id desc limit 1`)).rows;
  const resume = lastAction?.action === 'resume' && c.cancellation === 'none' && c.collection === 'pending';
  if (!issue && sub.pause_collection && !resume) issue = 'Confirm manual resumption after reconciliation';
  if (!issue && c.terms.renewal==='fixed' && (!sub.cancel_at || !c.ends || dateAt(sub.cancel_at)>addDays(c.ends,1))) issue='Verify fixed term collection cutoff';
  if (!issue && c.terms.renewal !== 'fixed' && c.cancellation === 'none' && (sub.cancel_at || sub.cancel_at_period_end) && !resume) issue = 'Review provider cancellation';
  // Never lengthen an existing provider cancellation or let a fixed term renew.
  if (c.terms.renewal==='fixed' && c.ends && c.cancel_on && c.cancel_on>addDays(c.ends,1))
    issue='Cancellation would extend fixed terms';
  if (c.cancel_on && next && c.cancel_on>next && w.first_due && !onAnniversary(w.first_due,c.cadence,c.cancel_on))
    issue='Review partial last installment and cancellation terms';
  const cutoff = sub.cancel_at ? dateAt(sub.cancel_at) : sub.cancel_at_period_end ? next : null;
  if (c.cancel_on && cutoff && cutoff<c.cancel_on) issue='Earlier provider cutoff requires review';
  if (!p.writable && !ended && (c.cancel_on && cutoff!==c.cancel_on || resume || issue || ref(sub.default_payment_method)!==c.stripe_method))
    issue='Provider writes disabled. Verify collection and cutoff directly at Stripe';
  if (sub.status === 'incomplete') {
    // Stripe rejects subscription changes while the first invoice is incomplete. Keep the ledger
    // and the correct action-required status instead of rolling back a verified invoice.
    await db.execute(sql`update core.service_contracts set collection=${issue ? 'hold' : status},next_bill=null where id=${id}`);
    return finish('review', requested ? cancellationReview : issue ?? 'First invoice incomplete. Verify Stripe payment status.');
  }
  if (requested && !issue && !ended) return finish('review', cancellationReview);
  if (run !== 'sync' || issue) await updateSubscription(db,p,c,sub,auth,issue,resume);
  const result = ended ? 'ended' : issue ? 'hold' : status;
  const bill = ended || issue || (c.terms.renewal === 'fixed' && next && c.ends && next>c.ends) || (c.cancel_on && next && c.cancel_on <= next) ? null : next;
  await db.execute(sql`update core.service_contracts set next_bill=${bill},collection=${result} where id=${id}`);
  if (ended) {
    if (c.terms.renewal==='fixed' && c.ends && c.ends<today && (!c.paid_through || c.paid_through<=c.ends)) {
      await db.execute(sql`update core.service_contracts set coverage='ended' where id=${id}`);
      return finish('ended','Fixed term completed. Verify provider handoff separately');
    }
    // Stripe ending is not proof that a monitor stopped or a paid term ended.
    if (c.cancellation === 'scheduled' && c.cancel_on && c.cancel_on <= today && (!c.paid_through || c.paid_through < today)) {
      await db.execute(sql`update core.service_contracts set cancellation='cancelled',coverage='ended',updated_at=now()
        where id=${id} and amendment is null`);
    }
    return finish(c.cancellation==='none' ? 'review' : 'ended', 'Confirm handoff and coverage separately');
  }
  if (requested) return finish('review', cancellationReview);
  if (p.writeBlock) return finish('review', p.writeBlock);
  if (issue || ['action','failed','review'].includes(status)) return finish('review', issue ?? 'Stripe invoice ' + status);
  return finish('managed');
}

async function processOne(db: Db, id: string, provider: Provider | null, sync = false, invoice?: string) {
  try {
    const state = await db.transaction(tx => inspect(tx,id,provider,sync ? 'sync' : 'plan',invoice));
    if (state === 'attempting') return await db.transaction(tx => inspect(tx,id,provider,'create'));
    return state;
  } catch {
    // Never retain provider error strings or client secrets. The next pass retrieves
    // by metadata even if the write response was lost before its DB transaction committed.
    await db.execute(sql`insert into core.service_billing_work(contract_id,state,reason,checked_at)
      values(${id},'review','Stripe or reconciliation unavailable. Verify before retrying',now())
      on conflict(contract_id) do update set state=excluded.state,reason=excluded.reason,checked_at=now()`);
    return 'error';
  }
}

export async function runServiceBilling(db: Db) {
  const rows = (await db.execute<{id:string}>(sql`select c.id from core.service_contracts c
    left join core.service_billing_work w on w.contract_id=c.id
    where (c.billing_owner='stripe' and c.migration='native' and c.acceptance='accepted')
      or c.stripe_subscription is not null or w.activation_key is not null
    order by w.checked_at nulls first,c.id limit 20`)).rows;
  const results: Record<string,number> = {};
  if (!rows.length) return results;
  // A failed identity check never authorizes collection. Keep the review queue visible.
  const p = await serviceProvider(db).catch(() => null);
  const start = Date.now();
  for (const {id} of rows) {
    const status = await processOne(db,id,p);
    results[status] = (results[status] ?? 0) + 1;
    // Reconcile first, including refunds, ACH returns and any collection holds.
    // A mail failure must never roll back payment or cause a second debit.
    if (status === 'managed') {
      try { await sendMembershipConfirmation(db,id); }
      catch { results.confirmationReview = (results.confirmationReview ?? 0) + 1; }
    }
    if (Date.now()-start > 120_000) break;
  }
  return results;
}

export async function billingExceptions(db: Db) {
  return (await db.execute(sql`select contract_id,state,reason,checked_at,first_due,first_paid from core.service_billing_work
    where state not in ('managed','ended') order by checked_at`)).rows;
}

export async function serviceBillingCsv(db: Db) {
  const fields = ['contract_id','site_id','invoice_ref','subscription_ref','intent_ref','charge_ref','livemode','period_start','period_end',
    'status','gross_cents','discount_cents','tax_cents','due_cents','paid_cents','refund_cents','fee_cents','net_cents','paid_at'];
  const rows = (await db.execute(sql`select *,period_start::text,period_end::text from core.service_ledger l order by l.period_start,l.invoice_ref`)).rows;
  const cell = (v: unknown) => {
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'number') return String(v);
    const value = String(v ?? '').replace(/^([\s]*[=+@-])/, "'$1");
    return '"' + value.replaceAll('"', '""') + '"';
  };
  return [fields.join(','), ...rows.map(row => fields.map(k => cell(row[k])).join(','))].join('\r\n');
}

// Stripe can deliver a first invoice before the create transaction commits, or
// a renewal PaymentIntent before an invoice event supplies the ledger reference.
// Match only this account's durable reservation. Reconciliation re-reads the
// subscription under lock and verifies its identity before posting anything.
async function earlyBillingTarget(db: Db, type: string, o: Record<string,unknown>, live: boolean, intent: string | null) {
  const customer = typeof o.customer === 'string' ? o.customer : null;
  if (!customer || !/^(customer\.subscription|invoice|payment_intent)\./.test(type)) return;
  const reservations = (await db.execute<{id:string;site_id:string;activation_key:string;stripe_subscription:string|null}>(sql`
    select c.id,c.site_id,w.activation_key,c.stripe_subscription from core.service_billing_work w
    join core.service_contracts c on c.id=w.contract_id where w.target_customer=${customer}
      and w.stripe_account=${process.env.STRIPE_SERVICE_ACCOUNT_ID} and w.livemode=${live}
      and w.activation_key is not null`)).rows;
  if (!reservations.length) return;
  const p = await serviceProvider(db);
  if (!p || p.live !== live) throw new Error('Stripe service account unavailable');
  let invoice = type.startsWith('invoice.') ? o as unknown as Stripe.Invoice : undefined;
  if (type.startsWith('payment_intent.') && intent) {
    // Modern invoice PaymentIntents have neither an invoice field nor the
    // subscription metadata. Stripe Invoice Payments supplies the verified link.
    const links = await p.stripe.invoicePayments.list({
      payment:{type:'payment_intent',payment_intent:intent},limit:2,expand:['data.invoice'],
    });
    if (links.has_more || links.data.length !== 1) return;
    const link = links.data[0];
    if (link.livemode !== live || ref(link.payment.payment_intent) !== intent) return;
    if (typeof link.invoice !== 'string' && link.invoice.deleted) return;
    invoice = typeof link.invoice === 'string' ? await p.stripe.invoices.retrieve(link.invoice) : link.invoice;
  }
  if (invoice && (invoice.livemode !== live || ref(invoice.customer) !== customer)) return;
  const parent = invoice?.parent?.subscription_details;
  const sub = invoice ? ref(parent?.subscription) : type.startsWith('customer.subscription.') ? String(o.id) : null;
  if (!sub) return;
  const meta = invoice ? parent?.metadata : o.metadata as Stripe.Metadata | undefined;
  const target = reservations.find(r => r.stripe_subscription ? r.stripe_subscription === sub :
    r.activation_key === meta?.protech_activation && r.id === meta.protech_contract && r.site_id === meta.protech_site);
  if (target) return {provider:p, id:target.id, invoice:invoice?.id ?? null};
}

/** A signed event is only a locator. Re-read provider state under the same contract
 * lock as the cron. Never create a subscription from a webhook or an old event. */
export async function serviceEvent(db: Db, type: string, o: Record<string,unknown>, live: boolean) {
  const id = typeof o.id === 'string' ? o.id : '';
  const str = (v: unknown) => typeof v === 'string' ? v : null;
  const intent = type.startsWith('payment_intent.') ? id : str(o.payment_intent);
  const setup = type.startsWith('setup_intent.') ? id : str(o.setup_intent);
  let matched = false;
  if (type === 'payment_intent.succeeded' || type === 'setup_intent.succeeded' || type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    const token = setup || intent;
    if (token && (await db.execute(sql`select 1 from core.service_authorizations where intent_id=${token} and livemode=${live}`)).rowCount) {
      const { confirmServiceIntent } = await import('./enrollment');
      await confirmServiceIntent(db, setup ? 'setup_intent.succeeded' : 'payment_intent.succeeded',token,live);
      matched = true;
    }
  }
  if (!process.env.STRIPE_SERVICE_ACCOUNT_ID) return matched;
  const subscription = type.startsWith('customer.subscription.') ? id :
    str((o.parent as Stripe.Invoice['parent'])?.subscription_details?.subscription) ?? str(o.subscription);
  const invoice = type.startsWith('invoice.') ? id : str(o.invoice);
  const mandate = type.startsWith('mandate.') ? id : null;
  const method = type.startsWith('payment_method.') ? id : null;
  if (!intent && !invoice && !mandate && !method && !subscription && !str(o.charge)) return matched;
  const targets = (await db.execute<{id:string;invoice_ref:string|null}>(sql`select distinct c.id,l.invoice_ref
    from core.service_contracts c
    left join core.service_ledger l on c.id=l.contract_id and (l.intent_ref=${intent} or l.invoice_ref=${invoice} or l.charge_ref=${str(o.charge)})
    where c.stripe_subscription=${subscription} or l.invoice_ref is not null
    or exists(select 1 from core.service_authorizations a where a.contract_id=c.id and a.revoked_at is null and
       a.livemode=${live} and (a.mandate_ref=${mandate} or a.method_ref=${method}))
    or exists(select 1 from core.payments p join core.invoices i on i.id=p.invoice_id
       where p.provider='stripe' and p.provider_ref=${intent} and i.milestone_id::text=c.milestone_id and c.job_id=i.job_id)`)).rows;
  const early = !targets.length && !matched && !((o.metadata as Stripe.Metadata | undefined)?.protech_invoice_id)
    ? await earlyBillingTarget(db,type,o,live,intent) : undefined;
  if (early) targets.push({id:early.id,invoice_ref:early.invoice});
  if (!targets.length) return matched;
  const p = early?.provider ?? await serviceProvider(db);
  if (!p || p.live !== live) throw new Error('Stripe service account unavailable');
  for (const t of targets) {
    if (mandate || method) {
      const invalid = mandate ? (await p.stripe.mandates.retrieve(mandate)).status === 'inactive'
        : !ref((await p.stripe.paymentMethods.retrieve(method!)).customer);
      if (invalid) await db.transaction(async tx => {
        await tx.execute(sql`select id from core.service_contracts where id=${t.id} for update`);
        const revoked = await tx.execute(sql`update core.service_authorizations set revoked_at=now()
          where contract_id=${t.id} and verified_at is not null and revoked_at is null and (mandate_ref=${mandate} or method_ref=${method})`);
        if (revoked.rowCount) {
          await tx.execute(sql`update core.service_contracts set "authorization"='revoked',collection='hold' where id=${t.id}`);
          await tx.execute(sql`insert into core.service_billing_history(contract_id,action,ref,status) values(${t.id},'revocation',${id},'hold')`);
        }
      });
    }
    const outcome = await processOne(db,t.id,p,true,t.invoice_ref ?? invoice ?? undefined);
    if (outcome === 'error' || outcome === 'busy') throw new Error('Service reconciliation pending');
  }
  return true;
}
export { serviceBillingStatus } from './billing-provider';
