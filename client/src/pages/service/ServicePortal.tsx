import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { loadStripe } from '@stripe/stripe-js/pure';
import { Membership } from './membership/Membership';
import { currentTermsVersion, priorityEditions, type MembershipPlan } from '@shared/service-membership';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { BrandLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';

const detailLabels={
  supportOwner:'Support provider',channels:'Support channels',hours:'Staffed hours',responseMinutes:'Response target in minutes',urgentDays:'Urgent visit target in days',
  priority:'Priority scheduling',labor:'Labor',tripFee:'Trip fee',visits:'Included visits',monitoring:'Monitoring',
  updates:'Updates',reviewsPerYear:'Reviews per year',
};
type Page={
  membership?:MembershipPlan|null;
  firstPaymentConfirmed?:boolean;
  coverageDetails:Partial<Record<keyof typeof detailLabels,string|number>>;
  name:string;address:string;number:number;version:number;terms?:string;benefits?:string[];amount:number;cadence:string;
  coverage:string;starts:string|null;ends:string|null;paidThrough:string|null;nextBill:string|null;method:string|null;
  acceptance:string;authorization:string;cancelOn:string|null;renewal:string;cancellation:string;noticeDays?:number;
  offer:{key:string;terms:string}|null;proof?:{terms:string;verified_at:string};
  receipts:Array<{period_start:string;period_end:string;status:string;paid_cents:number;refund_cents:number}>;
  tickets:Array<{number:number;status:string;scheduled_for:string|null;updates:Array<{body:string;at:string}>}>;
};
type Setup={secret:string;publishableKey:string;membership?:boolean};
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const day=(v:string|null)=>v?new Date(v.slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{dateStyle:'medium'}):'Pending';
function SecureForm({finish}:{finish:(id:string)=>Promise<void>}){
  const stripe=useStripe(),elements=useElements();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  return <form className="space-y-3" onSubmit={async e=>{
    e.preventDefault();
    if(busy||!stripe||!elements)return;
    setBusy(true);
    try{
      const result=await stripe.confirmSetup({elements,confirmParams:{return_url:window.location.origin+window.location.pathname},redirect:'if_required'});
      if(result.error)setError(result.error.message||'Check your payment details.');
      else await finish(result.setupIntent.id);
    } catch {setError('Verification is pending. Check this page before trying again.');}
    finally{setBusy(false);}
  }}>
    <PaymentElement onLoadError={() => setError('Payment fields could not load. Check your connection or contact ProTech.')} />
    {error&&<p role="alert">{error}</p>}
    <Button disabled={busy||!stripe} type="submit">Confirm payment method</Button>
  </form>;
}
export function ServicePortal({token}:{token:string}){
  const api='/api/service-access/'+token;
  const {data:c,error,refetch}=useQuery<Page>({
    queryKey:[api], retry:false, staleTime:0, gcTime:0,
    refetchOnWindowFocus:query=>!!query.state.data?.membership && query.state.data.acceptance==='accepted',
    // Billing is asynchronous. Stay below the service link rate limit and stop
    // on error, inactivity, a confirmed receipt or after the first billing cycle check.
    refetchInterval:query=>{
      const page=query.state.data;
      if(!page?.membership || query.state.error || page.acceptance!=='accepted' || page.firstPaymentConfirmed ||
        query.state.dataUpdateCount>=28) return false;
      return 30_000;
    },
  });
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [setup,setSetup]=useState<Setup|null>(null);
  const [kind,setKind]=useState('support'),[body,setBody]=useState('');
  const [replyTo,setReplyTo]=useState<number>();
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
  const stripe=useMemo(()=>setup?loadStripe(setup.publishableKey):null,[setup]);
  async function finish(id:string) {
    await post(api+'/refresh',{id});
    const current=await refetch();
    setSetup(null);
    const status=!current.error && current.data?.authorization==='valid'
      ? 'Payment method verified. ProTech bills separately when service is due.'
      : 'Confirmation is pending. Bank verification may take several days. Check your status before trying again.';
    setConfirmation(status);
    setMessage(status);
  }
  useEffect(()=>{
    const id=new URLSearchParams(location.search).get('setup_intent');
    if(id){
      history.replaceState(null,'',location.pathname);
      void finish(id).catch(()=>{
        const pending='Confirmation is pending. Check the status before retrying.';
        setConfirmation(pending);
        setMessage(pending);
      });
    }
  },[api]);
  if(!c)return <main className="mx-auto max-w-xl px-4 py-12">{error?'This private link may have expired or been replaced. Please request a new link from ProTech.':'Loading your agreement…'}</main>;
  const signed=c.membership?.signed;
  const edition=priorityEditions[c.membership?.termsVersion ?? currentTermsVersion];
  const verified=c.authorization==='valid';
  const securePayment=setup && <Elements stripe={stripe} options={{clientSecret:setup.secret}}>
    <SecureForm finish={finish}/>
  </Elements>;
  const account=<section className="mx-auto max-w-xl space-y-4 break-words px-4 py-8 text-sm">
    {!c.membership && <><BrandLogo className="h-9"/><h1 className="text-2xl font-semibold">{c.name}</h1></>}
    <p>{c.address} · Agreement #{c.number} v{c.version}</p>
    {message&&<p className="rounded-lg bg-muted p-3" role="status">{message}</p>}
    <Card><CardContent className="space-y-3 py-5">
      <h2 className="text-lg font-medium">Coverage · {c.coverage}</h2>
      <p>Agreement {c.acceptance}{c.starts&&' · Starts '+day(c.starts)}{c.ends&&' · Ends '+day(c.ends)}</p>
      {signed&&<div className="space-y-2">
        <p>Electronically signed by <strong>{signed.name}</strong> on {new Date(signed.at).toLocaleString('en-US', {dateStyle:'medium',timeStyle:'long'})}.</p>
        <p>Service plan terms · {edition.label}</p>
        <p>{signed.consent}</p>
        <Button asChild variant="link" size="inline" tone="brand" className="print:hidden">
          <a href={edition.pdf} download="ProTech - Service plan terms.pdf">Download full service terms</a>
        </Button>
      </div>}
      {!c.membership&&c.benefits?.map((b,i)=><p key={i}>{b}</p>)}
      {!c.membership&&Object.entries(c.coverageDetails).map(([key,value])=><div key={key}>
        <p className="font-medium">{detailLabels[key as keyof typeof detailLabels]}</p>
        <p>{value}</p>
      </div>)}
      <p className="whitespace-pre-line">{c.terms}</p>
      <p className="font-semibold">{money(c.amount)} · {c.cadence}</p>
      <p>{c.paidThrough&&'Paid through '+day(c.paidThrough)+' · '}{c.nextBill?'Next bill '+day(c.nextBill):'No billing date scheduled yet.'}</p>
      <p>Renewal · {c.renewal}. {c.cancellation&&!c.terms?.includes(c.cancellation)&&c.cancellation} {!c.membership&&c.noticeDays!=null&&<>{c.noticeDays} days’ notice.</>}</p>
      {c.cancelOn&&<p>Cancellation effective {day(c.cancelOn)}</p>}
      <p>Authorization · {c.authorization} {c.method&&' · '+c.method}</p>
      {c.proof&&<details><DisclosureSummary density="row">Payment permission verified {day(c.proof.verified_at)}</DisclosureSummary>{c.proof.terms}</details>}
      {c.receipts.map((r,i)=><p key={i} className="border-t pt-3">{day(r.period_start)} – {day(r.period_end)} · {r.status} · {money(r.paid_cents)} received{r.refund_cents>0?' · '+money(r.refund_cents)+' refunded':''}</p>)}
      <Button className="print:hidden" variant="outline" onClick={()=>window.print()}>Print agreement and receipts</Button>
    </CardContent></Card>
    {c.offer&&(!c.membership||verified)&&!setup?.membership&&<Card className="print:hidden"><CardContent className="space-y-3 py-5">
      <h2 className="text-lg font-medium">{c.method?'Update payment method':'Set up automatic payments'}</h2>
      <p>Setup saves your payment details through Stripe. ProTech bills separately when service is due.</p>
      {!setup?<form className="space-y-3" onSubmit={async e=>{
        e.preventDefault();
        const f=new FormData(e.currentTarget);
        setBusy(true);setMessage('');
        try{setSetup(await post<Setup>(api+'/setup',{key:c.offer!.key,payer:f.get('payer'),email:f.get('email'),consent:f.has('consent'),accept:f.has('accept')}));}
        catch(e){setMessage((e as Error).message);}
        finally{setBusy(false);}
      }}>
        <FieldStack>
          <Label htmlFor="service-payer">Payer’s full name</Label>
          <Input id="service-payer" name="payer" minLength={2} required />
        </FieldStack>
        <FieldStack>
          <Label htmlFor="service-email">Email on this invitation</Label>
          <Input id="service-email" name="email" type="email" required />
        </FieldStack>
        {c.acceptance==='pending'&&<label className="flex min-h-11 gap-3"><Checkbox name="accept" required/>I accept this service agreement and sign electronically with the name above.</label>}
        <label className="flex gap-3"><Checkbox name="consent" required/>{c.offer.terms}</label>
        <Button type="submit" disabled={busy}>Continue to secure setup</Button>
      </form>:<><p>{c.offer.terms}</p>{securePayment}</>}
    </CardContent></Card>}
    <Card className="print:hidden"><CardContent className="space-y-3 py-5">
      <h2 className="text-lg font-medium">Support and changes</h2>
      <p>This inbox does not dispatch emergency services. Call emergency services for immediate help.</p>
      {c.tickets.map(t=><section className="border-t pt-3" key={t.number}>
        <h3 className="font-semibold">Ticket #{t.number} · {t.status.replaceAll('_',' ')} {t.scheduled_for&&' · '+day(t.scheduled_for)}</h3>
        {t.updates.map((u,i)=><p key={i}>{day(u.at)} · {u.body}</p>)}
        <Button variant="outline" className="print:hidden" onClick={()=>{setReplyTo(t.number);setKind('support');document.getElementById('reply')?.focus();}}>Reply to ticket #{t.number}</Button>
      </section>)}
      <form className="space-y-3 print:hidden" onSubmit={async e=>{
        e.preventDefault();setBusy(true);
        try{
          const r=await post<{ticket:number}>(api+'/request',{requestId,kind,message:body,replyTo});
          setMessage('Request received as ticket #'+r.ticket+'. ProTech will review and confirm any changes.');
          setBody('');setReplyTo(undefined);setRequestId(crypto.randomUUID());await refetch();
        }catch(e){setMessage((e as Error).message);}
        finally{setBusy(false);}
      }}>
        {replyTo?<p>Replying to ticket #{replyTo} <Button type="button" variant="ghost" onClick={()=>setReplyTo(undefined)}>New request instead</Button></p>:(
          <FieldStack>
            <Label htmlFor="service-request-type">Request type</Label>
            <ChoiceField id="service-request-type" value={kind} onChange={e=>setKind(e.target.value)}>
              <option value="support">Request support</option><option value="change">Change agreement</option><option value="cancel">Request cancellation</option>
            </ChoiceField>
          </FieldStack>
        )}
        <FieldStack>
          <Label htmlFor="reply">Message · omit passwords and payment details</Label>
          <Textarea id="reply" required maxLength={1500} className="min-h-24" value={body} onChange={e=>setBody(e.target.value)} />
        </FieldStack>
        <Button disabled={busy}>Submit request</Button>
      </form>
    </CardContent></Card>
  </section>;
  if (!c.membership) return <main>{account}</main>;
  return <main>
    <Membership plan={c.membership} live={{
      agreement:c.number+'.'+c.version,
      paid:c.firstPaymentConfirmed===true,
      accepted:c.acceptance==='accepted',
      verified,
      consent:c.offer?.terms ?? null,
      result:confirmation,
      payment:setup?.membership ? securePayment : null,
      requestUpgrade:tier=>post<{status:'sent'}>(api+'/upgrade-request',{tier}),
      begin:async (payer,email,accept)=>{
        if (!c.offer || setup) throw new Error('Please reload and check the agreement before continuing.');
        setConfirmation('');
        setMessage('');
        const response=await post<Setup>(api+'/setup',{key:c.offer.key,payer,email,accept,consent:true});
        setSetup({...response,membership:true});
        // A signature and a verified payment method are separate events. Read
        // back the signed record even if the payer closes before verifying.
        await refetch();
      },
    }}>
      {c.acceptance==='accepted' ? account : null}
    </Membership>
  </main>;
}
