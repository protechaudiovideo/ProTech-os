import { investmentRows } from '@shared/proposals/project-fees';
import { sameChoices } from '@shared/proposals/client-choices';
import { policyLines, recurrence } from '@shared/proposals/service-plans';
// One proposal on the client's portal (CLP-020..028), mobile first: cover, summary and scope, what's included by
// area with pictures, optional items and alternates the client can tick (the total follows), the service plan,
// the investment and payment schedule, terms, then Accept and sign → pay the deposit.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { AlertTriangle, ArrowLeft, CalendarClock, CheckCircle2, CreditCard, Info, Sparkles } from 'lucide-react';
import type { CustomerDocumentItem } from '@shared/proposals/document';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { AcceptAndSign } from './AcceptAndSign';
import { base, day, imageUrl, openPayLink, usd, type ClientChoices, type PricedChoices, type ProposalDetail } from './api';
import { PortalError, PROPOSAL_STATE } from './PortalHome';

function Item({ token, item }: { token: string; item: CustomerDocumentItem }) {
  const img = item.imageUrl ? imageUrl(token, item.imageUrl) : '';
  return (
    <li className="flex gap-3 py-3">
      {img ? <img src={img} alt="" loading="lazy" className="size-16 shrink-0 rounded-md border bg-white object-contain p-1" /> : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p className="font-medium leading-snug">{item.quantity !== 1 ? <span className="text-muted-foreground">{item.quantity} × </span> : null}{item.name}</p>
          {item.extendedCents !== undefined && <p className="shrink-0 tabular-nums">{usd(item.extendedCents)}</p>}
        </div>
        {item.description && <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{item.description}</p>}
        {item.system && <Badge variant="outline" className="mt-1 font-normal">{item.system}</Badge>}
      </div>
    </li>
  );
}

function Choice({ selected, disabled, onClick, kind, children, testId }: { selected: boolean; disabled: boolean; onClick: () => void; kind: 'check' | 'radio'; children: React.ReactNode; testId: string }) {
  return (
    <button type="button" role={kind === 'radio' ? 'radio' : 'checkbox'} aria-checked={selected} disabled={disabled} onClick={onClick} data-testid={testId}
      className={cn('flex min-h-14 w-full items-start gap-3 rounded-lg border bg-background p-3 text-left transition-colors disabled:cursor-default', selected ? 'border-primary ring-1 ring-primary' : 'hover:bg-muted/50')}>
      {kind === 'check'
        ? <Checkbox checked={selected} tabIndex={-1} className="pointer-events-none mt-0.5 size-5" aria-hidden />
        : <span className={cn('mt-0.5 grid size-5 shrink-0 place-content-center rounded-full border', selected ? 'border-primary' : 'border-muted-foreground/50')} aria-hidden>{selected && <span className="size-2.5 rounded-full bg-primary" />}</span>}
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

export function ProposalPage({ token, id }: { token: string; id: string }) {
  const key = `${base(token)}/proposals/${id}`;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { data, error, isLoading } = useQuery<ProposalDetail>({ queryKey: [key], retry: false });
  const [choices, setChoices] = useState<ClientChoices | null>(null);
  const [priced, setPriced] = useState<PricedChoices | null>(null);
  const [pricing, setPricing] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [payMessage, setPayMessage] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [signingVisible, setSigningVisible] = useState(false);
  useEffect(() => {
    const target = document.getElementById('accept');
    if (!target || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setSigningVisible(entry.isIntersecting));
    observer.observe(target);
    return () => observer.disconnect();
  }, [data?.canSign, key]);

  function reviewSigning() {
    const form = document.getElementById('accept');
    form?.focus({ preventScroll: true });
    form?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  const acceptedPub = useRef<string | null>(null);

  useEffect(() => { void post(`${key}/view`).catch(() => undefined); }, [key]);
  useEffect(() => { if (data?.choices && !choices) setChoices(data.choices.current); }, [data, choices]);

  const changed = useMemo(() => {
    if (!data?.choices || !choices) return false;
    const a = data.choices.current;
    return !sameChoices(a,choices);
  }, [data, choices]);

  // Re-price as the client ticks (debounced).
  useEffect(() => {
    if (!changed || !choices) { setPriced(null); setPriceError(null); setPricing(false); return; }
    let stale=false;
    setPricing(true);
    const t = setTimeout(() => {
      post<PricedChoices>(`${key}/price`, { choices }).then((p) => { if(!stale){ setPriced(p); setPriceError(null); } }, (e) => !stale && setPriceError(e instanceof ApiError ? e.message : 'The total could not update.')).finally(() => {if(!stale) setPricing(false)});
    }, 300);
    return () => { stale=true; clearTimeout(t); };
  }, [changed, choices, key]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <PortalError error={error} />;

  const doc = data.document;
  const p = doc.proposal;
  const live = data.canSign && !!data.choices;
  const optionKeys = new Set((data.choices?.options ?? []).map((o) => o.name + '|' + o.model));
  const groups = doc.groups.map((g) => ({ ...g, items: live ? g.items.filter((i) => !(i.optional && optionKeys.has(i.name + '|' + i.model))) : g.items })).filter((g) => g.items.length);
  const plainOptions = (data.choices?.options ?? []).filter((o) => !o.group);
  const alternates = [...new Set((data.choices?.options ?? []).filter((o) => o.group).map((o) => o.group))];
  const totals = priced?.totals ?? doc.totals;
  const schedule = priced?.paymentSchedule ?? doc.paymentSchedule;
  const deposit = data.deposit && schedule.find(m => m.label === data.deposit?.label && m.due === data.deposit.due);
  const state = PROPOSAL_STATE[data.state];
  const chosen = live ? doc.supportPlans.flatMap((pl,i)=> choices?.plan==='p'+i || choices?.monitoring==='p'+i
    ? [{...pl,cadence:choices?.plan==='p'+i && pl.annualCents ? choices.cadence : 'monthly'}] : []) : doc.supportPlans.filter(pl=>pl.clientChoice && pl.selected);

  const toggle = (k: string) => setChoices((c) => c && ({ ...c, options: c.options.includes(k) ? c.options.filter((x) => x !== k) : [...c.options, k] }));
  const pickAlternate = (group: string, k: string | null) => setChoices((c) => {
    if (!c || !data.choices) return c;
    const inGroup = new Set(data.choices.options.filter((o) => o.group === group).map((o) => o.key));
    return { ...c, options: [...c.options.filter((x) => !inGroup.has(x)), ...(k ? [k] : [])] };
  });

  const payDeposit = async () => {
    setPaying(true);
    setPayMessage(null);
    try {
      const r = await post<{ payUrl: string }>(`${key}/deposit`);
      openPayLink(r.payUrl);
    } catch (e) {
      setPayMessage(e instanceof ApiError ? e.message : 'Online payment could not start. Please follow the deposit instructions.');
      setPaying(false);
    }
  };

  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" className="-ml-2 h-10" onClick={() => navigate(`/portal/${token}`)} data-testid="button-portal-back"><ArrowLeft /> Your project</Button>

      {data.supersededBy && (
        <Card className="border-amber-300 bg-amber-50 dark:bg-amber-950/30" data-testid="card-superseded">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
            <span className="flex items-center gap-2"><Info className="size-4" /> There is a newer version of this proposal.</span>
            <Button className="h-11" onClick={() => navigate(`/portal/${token}/proposals/${data.supersededBy}`)} data-testid="button-open-latest">Open the latest version</Button>
          </CardContent>
        </Card>
      )}

      {/* Cover */}
      <section className="overflow-hidden rounded-xl border bg-background" data-testid="section-cover">
        {p.coverImageUrl && imageUrl(token, p.coverImageUrl) ? <img src={imageUrl(token, p.coverImageUrl)} alt="" className="h-44 w-full object-cover sm:h-60" /> : <div className="h-2 bg-primary" />}
        <div className="space-y-2 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={state.tone} data-testid="badge-proposal-state">{state.label}</Badge>
            <span className="text-xs text-muted-foreground">Proposal {p.number} · version {p.version}</span>
          </div>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl" data-testid="text-proposal-title">{p.title || p.projectName}</h1>
          <p className="text-sm text-muted-foreground">Prepared for {doc.preparedFor.contact || doc.preparedFor.name}{doc.preparedFor.address ? ` · ${doc.preparedFor.address}` : ''}</p>
          {p.expiresOn && data.state !== 'accepted' && <p className="flex items-center gap-1.5 text-sm"><CalendarClock className="size-4 text-muted-foreground" /> Valid through {day(p.expiresOn)}</p>}
          <p className="pt-1 text-3xl font-semibold tabular-nums" data-testid="text-cover-total">{usd(totals.totalCents)}</p>
        </div>
      </section>

      {data.state === 'accepted' && (
        <Card className="border-primary/40" data-testid="card-accepted">
          <CardContent className="space-y-3 py-5">
            <p className="flex items-start gap-2 font-medium" data-testid="text-accepted"><CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" /> Accepted{data.signedBy ? ` and signed by ${data.signedBy}` : ''}{data.acceptedAt ? ` on ${day(data.acceptedAt)}` : ''}. Thank you!</p>
            {data.deposit && (
              data.payment?.paid ? <p className="text-sm" data-testid="text-deposit-paid">Your deposit of {usd(data.deposit.amountCents)} is paid. We will be in touch to schedule.</p> : (
                <div className="space-y-2 rounded-lg bg-muted/60 p-4">
                  <p className="text-sm text-muted-foreground">{data.deposit.label} due now</p>
                  <p className="text-2xl font-semibold tabular-nums">{usd(data.deposit.amountCents)}</p>
                  <Button className="h-12 w-full text-base sm:w-auto" disabled={paying} onClick={() => void payDeposit()} data-testid="button-pay-deposit"><CreditCard /> Pay the deposit by card or bank</Button>
                  {payMessage && <p className="text-sm text-amber-700 dark:text-amber-400" role="status" data-testid="text-pay-message">{payMessage}</p>}
                  <p className="text-xs text-muted-foreground" data-testid="text-deposit-instructions">{data.deposit.instructions}</p>
                </div>
              )
            )}
          </CardContent>
        </Card>
      )}
      {!data.canSign && data.state !== 'accepted' && data.reason && (
        <Card><CardContent className="flex items-start gap-2 py-4 text-sm" data-testid="text-cannot-sign"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /> {data.reason}</CardContent></Card>
      )}

      {(doc.summary || doc.scope) && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Overview</CardTitle></CardHeader>
          <CardContent className="space-y-3 whitespace-pre-line text-sm leading-relaxed">
            {doc.summary && <p>{doc.summary}</p>}
            {doc.scope && <div><p className="mb-1 font-medium">Scope of work</p><p className="text-muted-foreground">{doc.scope}</p></div>}
          </CardContent>
        </Card>
      )}

      <Card data-testid="card-included">
        <CardHeader className="pb-0"><CardTitle className="text-base">What’s included</CardTitle></CardHeader>
        <CardContent className="divide-y">
          {groups.map((g) => (
            <div key={g.label} className="py-3">
              <div className="flex items-baseline justify-between gap-2"><h3 className="font-semibold">{g.label}</h3>{g.subtotalCents !== undefined && !live && <span className="text-sm tabular-nums text-muted-foreground">{usd(g.subtotalCents)}</span>}</div>
              <ul className="divide-y">{g.items.map((i, n) => <Item key={n} token={token} item={i} />)}</ul>
            </div>
          ))}
          {doc.services.length > 0 && (
            <div className="py-3">
              <h3 className="font-semibold">Installation and services</h3>
              <ul className="divide-y">
                {doc.services.map((s, n) => (
                  <li key={n} className="flex justify-between gap-3 py-2 text-sm"><span>{s.name}{s.laborHours !== undefined ? <span className="text-muted-foreground"> · {s.laborHours} hr</span> : null}</span>{s.extendedCents !== undefined && <span className="tabular-nums">{usd(s.extendedCents)}</span>}</li>
                ))}
              </ul>
            </div>
          )}
          {!live && doc.options.length > 0 && (
            <div className="py-3">
              <h3 className="font-semibold">Options not included</h3>
              <ul className="divide-y">{doc.options.map((i, n) => <Item key={n} token={token} item={i} />)}</ul>
            </div>
          )}
        </CardContent>
      </Card>

      {live && (plainOptions.length > 0 || alternates.length > 0) && (
        <Card data-testid="card-options">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><Sparkles className="size-4" /> Your options</CardTitle>
            <p className="text-sm text-muted-foreground">Choose what you would like. The total updates as you go.</p>
          </CardHeader>
          <CardContent className="space-y-4">
            {plainOptions.length > 0 && (
              <div className="space-y-2">
                {plainOptions.map((o) => {
                  const img = o.imageUrl ? imageUrl(token, o.imageUrl) : '';
                  return (
                    <Choice key={o.key} kind="check" selected={!!choices?.options.includes(o.key)} disabled={false} onClick={() => toggle(o.key)} testId={`option-${o.key}`}>
                      <span className="flex gap-3">
                        {img && <img src={img} alt="" className="size-12 shrink-0 rounded border bg-white object-contain p-1" />}
                        <span className="min-w-0 flex-1">
                          <span className="flex justify-between gap-2"><span className="font-medium">{o.quantity !== 1 ? `${o.quantity} × ` : ''}{o.name}</span>{o.priceCents !== null && <span className="shrink-0 tabular-nums">{usd(o.priceCents)}</span>}</span>
                          {o.description && <span className="block text-sm text-muted-foreground">{o.description}</span>}
                        </span>
                      </span>
                    </Choice>
                  );
                })}
              </div>
            )}
            {alternates.map((g) => {
              const items = data.choices!.options.filter((o) => o.group === g);
              const picked = items.find((o) => choices?.options.includes(o.key))?.key ?? null;
              return (
                <div key={g} className="space-y-2" role="radiogroup" aria-label={g}>
                  <p className="text-sm font-medium">{g}: choose one</p>
                  {items.map((o) => (
                    <Choice key={o.key} kind="radio" selected={picked === o.key} disabled={false} onClick={() => pickAlternate(g, o.key)} testId={`option-${o.key}`}>
                      <span className="flex justify-between gap-2"><span className="font-medium">{o.name}</span>{o.priceCents !== null && <span className="shrink-0 tabular-nums">{usd(o.priceCents)}</span>}</span>
                      {o.description && <span className="block text-sm text-muted-foreground">{o.description}</span>}
                    </Choice>
                  ))}
                  <Choice kind="radio" selected={picked === null} disabled={false} onClick={() => pickAlternate(g, null)} testId={`option-none-${g}`}><span className="text-sm">None of these</span></Choice>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {live && [false,true].map(alarm=>{
        const plans=data.choices!.plans.filter(p=>p.monitoring===alarm);
        if (!plans.length) return null;
        const title=alarm?'Alarm monitoring':'Service plan';
        const selected=alarm?choices?.monitoring:choices?.plan;
        const pick=(key:string|null)=>setChoices(c=>c && (alarm?{...c,monitoring:key}:{...c,plan:key,cadence:'annual'}));
        return <Card key={title} data-testid={alarm?'card-monitoring':'card-plans'}>
          <CardHeader className="pb-2"><CardTitle className="text-base">{title}</CardTitle>
            <p className="text-sm text-muted-foreground">Optional and billed separately. {alarm?'Activation requires provider confirmation.':'Choose annual or monthly support.'}</p>
          </CardHeader>
          <CardContent className="space-y-2">
            <div role="radiogroup" aria-label={title} className="space-y-2">
              {plans.map(pl=><Choice key={pl.key} kind="radio" selected={selected===pl.key} disabled={false} onClick={()=>pick(pl.key)} testId={'plan-'+pl.key}>
                <span className="flex flex-wrap justify-between gap-2"><span className="font-medium">{pl.name}{pl.recommended && <Badge variant="secondary" className="ml-2">Recommended</Badge>}</span>
                  <span className="tabular-nums">{pl.annualCents>0?usd(pl.annualCents)+'/year':usd(pl.monthlyCents)+'/month'}</span></span>
                {pl.annualCents>0 && <span className="block text-sm">{pl.annualCents*10===pl.monthlyCents*108?'Save 10% annually. ':''}Monthly option {usd(pl.monthlyCents)}.</span>}
                <span className="block whitespace-pre-line break-words text-sm text-muted-foreground">{pl.description} {pl.terms}</span>
              </Choice>)}
              <Choice kind="radio" selected={!selected} disabled={false} onClick={()=>pick(null)} testId={alarm?'monitoring-none':'plan-none'}>No {title.toLowerCase()} for now</Choice>
            </div>
            {!alarm && plans.some(p=>p.key===selected&&p.annualCents>0&&p.monthlyCents>0) && <label className="block text-sm">Support billing frequency
              <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2" value={choices?.cadence??'annual'} onChange={e=>setChoices(c=>c&&({...c,cadence:e.target.value==='monthly'?'monthly':'annual'}))}>
                <option value="annual">Annually</option><option value="monthly">Monthly</option>
              </select>
            </label>}
          </CardContent>
        </Card>;
      })}
      {!live && doc.supportPlans.length>0 && <Card><CardContent className="space-y-3 py-4">
        {doc.supportPlans.map((pl,i)=><div key={i} className="text-sm">
          <strong>{pl.name}{pl.selected && pl.clientChoice?' · Chosen':''}</strong> {pl.selected && pl.clientChoice ? recurrence(pl) : usd(pl.monthlyCents)+'/month'+(pl.annualCents?' or '+usd(pl.annualCents)+'/year':'')}
          <p>{pl.description} {pl.terms}</p>
          {policyLines(pl.policy).map(line=><p key={line}>{line}</p>)}
        </div>)}
      </CardContent></Card>}

      <Card data-testid="card-investment">
        <CardHeader className="pb-2"><CardTitle className="text-base">Investment</CardTitle></CardHeader>
        <CardContent className="space-y-1.5 text-sm">
          {investmentRows(totals).map((fee, i) => (
            <div key={i} className="flex justify-between gap-3"><span>{fee.label}</span><span className="tabular-nums">{usd(fee.amountCents)}</span></div>
          ))}
          <div className="flex justify-between"><span>Subtotal</span><span className="tabular-nums">{usd(totals.subtotalCents)}</span></div>
          {totals.discountCents > 0 && <div className="flex justify-between"><span>Discount</span><span className="tabular-nums">−{usd(totals.discountCents)}</span></div>}
          {totals.adjustments.map((a, n) => <div key={n} className="flex justify-between"><span>{a.label}</span><span className="tabular-nums">{a.amountCents < 0 ? `−${usd(-a.amountCents)}` : usd(a.amountCents)}</span></div>)}
          {totals.taxCents > 0 && <div className="flex justify-between"><span>Tax</span><span className="tabular-nums">{usd(totals.taxCents)}</span></div>}
          <div className="flex items-baseline justify-between border-t pt-2 text-base font-semibold"><span>Total</span><span className="tabular-nums" data-testid="text-total">{pricing ? 'Updating…' : usd(totals.totalCents)}</span></div>
          {changed && !pricing && <p className="text-xs text-primary" data-testid="text-total-updated">Updated for your choices.</p>}
          {priceError && <p className="text-xs text-destructive" role="alert">{priceError}</p>}
          {schedule.length > 0 && (
            <div className="pt-3">
              <p className="mb-1 font-medium">Payment schedule</p>
              <ul className="divide-y rounded-lg border" data-testid="list-schedule">
                {schedule.map((m, n) => (
                  <li key={n} className="flex justify-between gap-3 p-2.5"><span><span className="font-medium">{m.label}</span> <span className="text-muted-foreground">{m.basisPoints / 100}%</span>{m.due && <span className="block text-xs text-muted-foreground">{m.due}</span>}</span><span className="tabular-nums">{usd(m.amountCents)}</span></li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {[['Payment terms', doc.paymentTerms], ['Assumptions', doc.assumptions], ['Exclusions', doc.exclusions], ['Service terms', doc.serviceTerms]].filter(([, b]) => b).length > 0 && (
        <Card data-testid="card-terms">
          <CardHeader className="pb-2"><CardTitle className="text-base">Terms</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {[['Payment terms', doc.paymentTerms], ['Assumptions', doc.assumptions], ['Exclusions', doc.exclusions], ['Service terms', doc.serviceTerms]].filter(([, b]) => b).map(([t, b]) => (
              <details key={t} className="rounded-lg border p-3"><summary className="min-h-6 cursor-pointer font-medium">{t}</summary><p className="mt-2 whitespace-pre-line text-muted-foreground">{b}</p></details>
            ))}
          </CardContent>
        </Card>
      )}

      {data.canSign && (
        <Card id="accept" tabIndex={-1} className="scroll-mt-6" data-testid="card-accept">
          <CardHeader className="pb-2"><CardTitle className="text-base">Accept and sign</CardTitle></CardHeader>
          <CardContent>
            <div className="mb-4 space-y-2 rounded-lg bg-muted/60 p-4 text-sm" aria-live="polite">
              <p className="font-semibold">Due today · {pricing?'Updating…':usd(deposit?.amountCents??0)}</p>
              {deposit ? <p>Only the project deposit is due at signing. Any card fee will be shown before payment.</p> : <p>No deposit is due at signing. Ask ProTech for a secure link to set up service payments separately.</p>}
              <p className="font-semibold">Future recurring payments</p>
              {chosen.length?chosen.map((pl,i)=><p key={i}>{recurrence(pl)}</p>):<p>None selected.</p>}
              <p>Signing does not authorize automatic charges. The payer chooses separately at payment.</p>
            </div>
            {!pricing && !priceError && choices && <AcceptAndSign
              what="proposal"
              defaultName={doc.preparedFor.contact || doc.preparedFor.name}
              summary={<>You are accepting <strong>{p.title || p.projectName}</strong> for <strong className="tabular-nums">{usd(totals.totalCents)}</strong>{deposit ? <> with a {deposit.label.toLowerCase()} of <strong className="tabular-nums">{usd(deposit.amountCents)}</strong> due on acceptance</> : null}.</>}
              onAccept={async (signerName) => {
                const r = await post<{ publicationId: string; signToken: string | null }>(`${key}/accept`, { choices: choices ?? undefined, signerName });
                acceptedPub.current = r.publicationId;
                return r.signToken;
              }}
              onSigned={async () => {
                const next = acceptedPub.current;
                await qc.invalidateQueries({ queryKey: [base(token)] });
                if (next && next !== id) navigate(`/portal/${token}/proposals/${next}`);
                else await qc.invalidateQueries({ queryKey: [key] });
                window.scrollTo(0, 0);
              }}
            />}
          </CardContent>
        </Card>
      )}

      {data.canSign && !signingVisible && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur" data-testid="bar-accept">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
            <div><p className="text-xs text-muted-foreground">Total</p><p className="text-lg font-semibold tabular-nums">{usd(totals.totalCents)}</p></div>
            <Button className="h-12 px-5 text-base" onClick={reviewSigning} data-testid="button-review-sign">Review and sign</Button>
          </div>
        </div>
      )}
    </div>
  );
}
