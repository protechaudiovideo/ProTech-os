import { modelLabel } from '@shared/proposals/presentation';
import type { Presentation } from '@shared/proposals/schemas';
import { sameChoices, type ChoiceOption } from '@shared/proposals/client-choices';
import { recurrence } from '@shared/proposals/service-plans';
// One proposal on the client's portal (CLP-020..029), mobile first: cover, summary and scope, what's included by
// area with pictures, optional items and alternates the client can tick (the total follows), the service plan,
// the investment and payment schedule, terms, then Accept and sign → pay the deposit.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { AlertTriangle, ArrowLeft, CheckCircle2, CreditCard, Download, LoaderCircle } from 'lucide-react';
import type { CustomerDocumentItem } from '@shared/proposals/document';
import { StatusBadge } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { GlassLayer, useGlassHost } from '@/components/ui/glass';
import { RadioChoiceGroup } from '@/components/ui/radio-group';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { DevicePhoto, ProposalDocument } from '@/pages/proposals/components/proposal/ProposalDocument';
import { AcceptAndSign } from './AcceptAndSign';
import { base, day, downloadProposalPdf, imageUrl, openPayLink, paymentHold, usd, type ClientChoices, type PricedChoices, type ProposalDetail } from './api';
import { PortalStatus, PROPOSAL_STATE } from './PortalHome';

function Choice({ selected, disabled, onClick, kind, children, testId }: { selected: boolean; disabled: boolean; onClick: () => void; kind: 'check' | 'radio'; children: React.ReactNode; testId: string }) {
  return (
    <Button surface="document" type="button" role={kind === 'radio' ? 'radio' : 'checkbox'} aria-checked={selected} disabled={disabled} onClick={onClick} data-testid={testId}
      tabIndex={kind === 'radio' ? (selected ? 0 : -1) : undefined} className="pdoc-choice">
      <span className={cn('pdoc-indicator', kind)} aria-hidden>{selected && '✓'}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </Button>
  );
}

function OptionDetails({ option, token, presentation }: { option: ChoiceOption; token: string; presentation: Presentation }) {
  const model = modelLabel(option, presentation);
  const src = imageUrl(token, option.imageUrl);
  return (
    <span className="pdoc-option-details">
      <DevicePhoto key={src} src={src} alt="" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap justify-between gap-2">
          <span className="font-medium">{presentation.showQuantity !== false && option.quantity !== 1 && `${option.quantity} × `}{option.name}</span>
          {option.priceCents !== null && <span className="shrink-0 tabular-nums">{usd(option.priceCents)}</span>}
        </span>
        {model && <span className="block pdoc-small">{model}</span>}
        {option.description && <span className="block text-sm pdoc-small">{option.description}</span>}
      </span>
    </span>
  );
}

// Keep status messages on the portal grid while leaving the cover full width.
function ProposalNotice({ accepted, children }: { accepted?: boolean; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl p-4 [overflow-wrap:anywhere]">
      <Card variant={accepted ? 'highlight' : 'standard'} data-testid={accepted ? 'card-accepted' : undefined}>
        {children}
      </Card>
    </div>
  );
}

// The review capsule navigates to signing. Only its shell gets the lens.
// Preserve the actual safe area and wrapped height for keyboard navigation.
function ReviewBar({ reader, children }: { reader: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const bar = useRef<HTMLElement>(null);
  const host = useGlassHost<HTMLDivElement>(true);
  useLayoutEffect(() => {
    const paper = reader.current;
    const footer = bar.current;
    if (!paper || !footer) return;
    const reserve = () => { paper.style.scrollPaddingBottom = footer.offsetHeight + 'px'; };
    reserve();
    const size = new ResizeObserver(reserve);
    size.observe(footer);
    // WebKit can consider a button behind the floating capsule visible.
    const reveal = (event: FocusEvent) => {
      const item = event.target;
      if (!(item instanceof HTMLElement) || !item.matches(':focus-visible') || item.id === 'accept') return;
      if (item.getBoundingClientRect().bottom > footer.getBoundingClientRect().top) {
        item.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
    };
    paper.addEventListener('focusin', reveal);
    return () => {
      paper.removeEventListener('focusin', reveal);
      size.disconnect();
      paper.style.removeProperty('scroll-padding-bottom');
    };
  }, [reader]);
  return (
    <footer ref={bar} className="proposal-accept-bar" data-testid="bar-accept">
      <div ref={host.ref} data-proposal-review="" data-glass-host={host.on ? '' : undefined}
        className="pc-glass relative ml-auto flex w-fit max-w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 p-1.5 pl-4 sm:gap-x-6 sm:pl-5 lg:gap-x-7 lg:pl-6">
        {host.on && <GlassLayer material="clear" floating tint={0.74} optics={{ tintColor: "#1b1b1a" }}
          swell={false} pull={false} disabled={host.covered} backdrop=".proposal-page" />}
        {children}
      </div>
    </footer>
  );
}

export function ProposalPage({ token, id, statusFrame: StatusFrame }: {
  token: string;
  id: string;
  statusFrame: ComponentType<{ token: string; children: ReactNode }>;
}) {
  const source = `${base(token)}/proposals/${id}`;
  const { data, error, isLoading } = useQuery<ProposalDetail>({
    queryKey: [source], retry: false, staleTime: 0, gcTime: 0,
  });
  // Only the document itself uses the full-width light canvas.
  if (isLoading || error || !data) return (
    <StatusFrame token={token}><PortalStatus loading={isLoading} error={error} /></StatusFrame>
  );

  // Keep a bookmarked URL stable. Choices, signature and consent belong to one
  // exact published offer and must never carry into another after a refresh.
  return (
    <main className="proposal-page light">
      <PublishedProposal key={data.id} token={token} data={data} source={source} />
    </main>
  );
}

function PublishedProposal({ token, data, source }: { token: string; data: ProposalDetail; source: string }) {
  const key = `${base(token)}/proposals/${data.id}`;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);
  const [choices, setChoices] = useState<ClientChoices | null>(data.choices?.current ?? null);
  const [estimate, setEstimate] = useState<{ choices: ClientChoices; price?: PricedChoices; error?: string } | null>(null);
  const [payMessage, setPayMessage] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const reader = useRef<HTMLDivElement>(null);
  // In print the entire paper is visible. WebKit can restore that as a scroll
  // to the very end of the document, straight into the signature form.
  useEffect(() => {
    const paper = reader.current;
    if (!paper || !data?.canSign) return;
    const print = window.matchMedia('print');
    let position = paper.scrollTop;
    const remember = () => {
      if (!print.matches) position = paper.scrollTop;
    };
    const restore = () => {
      if (!print.matches) paper.scrollTop = position;
    };
    paper.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('beforeprint', remember);
    print.addEventListener('change', restore);
    return () => {
      paper.removeEventListener('scroll', remember);
      window.removeEventListener('beforeprint', remember);
      print.removeEventListener('change', restore);
    };
  }, [data?.canSign, key]);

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

  const viewed = useRef<string | null>(null);
  useEffect(() => {
    if (viewed.current === key) return;
    viewed.current = key;
    void post(`${key}/view`).catch(() => undefined);
  }, [key]);

  const changed = useMemo(() => {
    if (!data?.choices || !choices) return false;
    const a = data.choices.current;
    return !sameChoices(a, choices);
  }, [data, choices]);

  // Resolve totals only against the exact set of choices that was priced. Changing
  // an option disables signing immediately, even during the debounce window.
  const estimateForChoices = changed && estimate?.choices === choices ? estimate : null;
  const pricing = changed && !estimateForChoices;
  const priced = estimateForChoices?.price;
  const priceError = estimateForChoices?.error;
  useEffect(() => {
    if (!changed || !choices) return;
    let cancelled = false;
    const t = setTimeout(() => {
      post<PricedChoices>(`${key}/price`, { choices }).then(
        price => { if (!cancelled) setEstimate({ choices, price }); },
        e => {
          if (cancelled) return;
          if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: [source] });
          setEstimate({ choices, error: e instanceof ApiError ? e.message : 'The total could not update.' });
        },
      );
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [changed, choices, key, qc, source]);

  const doc = data.document;
  const p = doc.proposal;
  const live = data.canSign && !!data.choices;
  const optionKeys = new Set((data.choices?.options ?? []).map((o) => o.name + '|' + o.model));
  // Legacy proposals list selected upgrades only in the chooser. Grouped proposals
  // include them in the relevant rooms, using server-repriced amounts.
  const regroup = doc.presentation.groupBySystem || doc.presentation.showGroupTotals !== undefined;
  const groups = regroup ? (priced?.groups ?? doc.groups) : doc.groups.map((g) => ({ ...g, items: live ? g.items.filter((i) => !(i.optional && optionKeys.has(i.name + '|' + i.model))) : g.items })).filter((g) => g.items.length);
  const plainOptions = (data.choices?.options ?? []).filter((o) => !o.group);
  const alternates = [...new Set((data.choices?.options ?? []).filter((o) => o.group).map((o) => o.group))];
  const totals = { ...doc.totals, ...priced?.totals, adjustments: doc.totals.adjustments };
  const schedule = priced?.paymentSchedule ?? doc.paymentSchedule;
  const hold = paymentHold(data.payment);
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

  const scoped = (item: CustomerDocumentItem) => ({ ...item, imageUrl: imageUrl(token, item.imageUrl) });
  const current = choices ?? data.choices?.current;
  const allowDownload = doc.presentation.allowPdfDownload === true && (live || data.state === 'accepted');
  async function savePdf() {
    if (download.current || !allowDownload || pricing || priceError) return;
    setDownloadError('');
    setDownloading(true);
    const controller = new AbortController();
    download.current = controller;
    try {
      await downloadProposalPdf(`${key}/pdf`, live ? current : undefined, controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return;
      setDownloadError('Could not download the PDF. Please try again.');
      if (e instanceof ApiError && [404, 409, 410].includes(e.status)) {
        void qc.invalidateQueries({ queryKey: [source] });
      }
    } finally {
      download.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }

  const customerView = {
    ...doc, totals,
    supportPlans: doc.supportPlans.map((plan, i) => ({
      ...plan, recommended: data.choices?.plans[i]?.recommended ?? (!plan.clientChoice && plan.selected),
    })),
    allowances: priced?.allowances ?? doc.allowances, paymentSchedule: schedule,
    proposal: { ...p, coverImageUrl: imageUrl(token, p.coverImageUrl) },
    preparedBy: { ...doc.preparedBy, logoUrl: imageUrl(token, doc.preparedBy.logoUrl) },
    groups: groups.map(g => ({
      ...g, items: g.items.map(scoped), itemCount: g.items.length,
      subtotalCents: !regroup && live && optionKeys.size ? undefined : g.subtotalCents,
    })),
    services: doc.services.filter(i => !live || !i.optional).map(scoped),
    options: live ? [] : doc.options.map(scoped),
  };
  const options = live && (plainOptions.length || alternates.length) ? (
    <div className="space-y-4">
      <p className="pdoc-small">Choose what you would like. The total updates as you go.</p>
            {plainOptions.length > 0 && (
              <div className="space-y-2">
                {plainOptions.map((o) => (
                  <Choice key={o.key} kind="check" selected={!!choices?.options.includes(o.key)} disabled={false} onClick={() => toggle(o.key)} testId={`option-${o.key}`}>
                    <OptionDetails option={o} token={token} presentation={doc.presentation} />
                  </Choice>
                ))}
              </div>
            )}
            {alternates.map((g) => {
              const items = data.choices!.options.filter((o) => o.group === g);
              const picked = items.find((o) => choices?.options.includes(o.key))?.key ?? null;
              return (
                <RadioChoiceGroup key={g} label={g} className="space-y-2">
                  <p className="text-sm font-medium">{g}: choose one</p>
                  {items.map((o) => (
                    <Choice key={o.key} kind="radio" selected={picked === o.key} disabled={false} onClick={() => pickAlternate(g, o.key)} testId={`option-${o.key}`}>
                      <OptionDetails option={o} token={token} presentation={doc.presentation} />
                    </Choice>
                  ))}
                  <Choice kind="radio" selected={picked === null} disabled={false} onClick={() => pickAlternate(g, null)} testId={`option-none-${g}`}><span className="text-sm">None of these</span></Choice>
                </RadioChoiceGroup>
              );
            })}
    </div>
  ) : null;
  const priceStatus = pricing ? <p role="status">Updating total…</p>
    : priceError ? <p role="alert">{priceError}</p>
    : changed ? <p data-testid="text-total-updated">Updated for your choices.</p> : null;
  return (
    <>
    <div ref={reader} className="proposal-reader">
      {data.state === 'accepted' && (
        <ProposalNotice accepted>
          <CardContent className="space-y-3 py-5">
            <p className="flex items-start gap-2 font-medium" data-testid="text-accepted"><CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" /> Accepted{data.signedBy ? ` and signed by ${data.signedBy}` : ''}{data.acceptedAt ? ` on ${day(data.acceptedAt)}` : ''}. Thank you!</p>
            {data.deposit && (
              data.payment?.paid ? <p className="text-sm" data-testid="text-deposit-paid">Your deposit of {usd(data.deposit.amountCents)} is paid. We will be in touch to schedule.</p>
              : hold ? <p role="status" className="text-sm">{hold}</p> : (
                <div className="space-y-2 rounded-lg bg-muted/60 p-4">
                  <p className="text-sm text-muted-foreground">{data.payment?.paidCents
                    ? `${usd(data.payment.paidCents)} applied to your deposit · Remaining balance`
                    : `${data.deposit.label} due now`}</p>
                  <p className="text-2xl font-semibold tabular-nums">{usd(data.payment?.balanceCents ?? data.deposit.amountCents)}</p>
                  <Button size="action" className="w-full sm:w-auto" disabled={paying} onClick={() => void payDeposit()} data-testid="button-pay-deposit"><CreditCard /> {data.payment?.paidCents ? 'Pay balance' : 'Pay deposit'} by card or bank</Button>
                  {payMessage && <p className="text-sm text-amber-700 dark:text-amber-400" role="status" data-testid="text-pay-message">{payMessage}</p>}
                  <p className="text-xs text-muted-foreground" data-testid="text-deposit-instructions">{data.deposit.instructions}</p>
                </div>
              )
            )}
          </CardContent>
        </ProposalNotice>
      )}
      {!data.canSign && data.state !== 'accepted' && data.reason && (
        <ProposalNotice>
          <CardContent className="flex items-start gap-2 py-4 text-sm" data-testid="text-cannot-sign">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /> {data.reason}
          </CardContent>
        </ProposalNotice>
      )}

      <ProposalDocument document={customerView} optionsSlot={options} priceStatus={priceStatus} accepted={data.state === 'accepted'}
        toolbar={<div className={cn('proposal-toolbar', allowDownload && 'max-md:flex-1')}>
          <Button surface="media-command" data-tap="inline" type="button" onClick={() => navigate(`/portal/${token}`)} data-testid="button-portal-back" aria-label="Your project">
            <ArrowLeft /><span className="@max-3xs:hidden">Your project</span>
          </Button>
          <StatusBadge tone={state.tone} className={allowDownload ? 'max-md:hidden' : undefined} dot={false} wrap testId="badge-proposal-state">{state.label}</StatusBadge>
          {allowDownload && <Button type="button" surface="media-command" data-tap="inline" className="max-md:mx-auto"
            onClick={savePdf} data-testid="button-download-proposal" aria-label="Download PDF"
            disabled={downloading || pricing || !!priceError} aria-busy={downloading}>
            {downloading ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <Download aria-hidden />}
            <span className="@max-3xs:hidden"><span className="hidden md:inline">Download </span>PDF</span>
          </Button>}
          {downloadError && <p role="alert" className="absolute inset-x-0 top-full mt-1 rounded-surface bg-surface p-2 text-center text-small text-ink shadow-sm">{downloadError}</p>}
        </div>}
        planChoice={live && data.choices && current ? {
          selected: current.plan, cadence: current.cadence ?? 'annual',
          select: plan => setChoices(c => c && { ...c, plan, cadence:'annual' }),
          frequency: cadence => setChoices(c => c && { ...c, cadence }),
          monitoring: current.monitoring ?? null,
          monitor: monitoring => setChoices(c => c && { ...c, monitoring }),
        } : undefined} />

      {data.canSign && (
        <Card id="accept" data-glass-off="" tabIndex={-1} className="proposal-sign scroll-mt-6" data-testid="card-accept">
          <CardHeader className="pb-2"><CardTitle className="proposal-sign-heading">Accept and sign</CardTitle></CardHeader>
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
                try {
                  const r = await post<{ publicationId: string; signToken: string | null }>(`${key}/accept`, { choices: choices ?? undefined, signerName });
                  acceptedPub.current = r.publicationId;
                  return r.signToken;
                } catch (error) {
                  if (error instanceof ApiError && error.status === 409) {
                    await qc.invalidateQueries({ queryKey: [source] });
                  }
                  throw error;
                }
              }}
              onSigned={async () => {
                const next = acceptedPub.current;
                await qc.invalidateQueries({ queryKey: [base(token)] });
                if (next && next !== data.id) navigate(`/portal/${token}/proposals/${next}`);
                else await qc.invalidateQueries({ queryKey: [source] });
                window.scrollTo(0, 0);
              }}
            />}
          </CardContent>
        </Card>
      )}
    </div>
    {data.canSign && !signingVisible && (
      <ReviewBar reader={reader}>
        <div className="relative min-w-0">
          <span className="block text-label">Project Total</span>
          <strong className="block text-heading font-medium tabular-nums sm:text-title sm:font-medium" data-testid="text-cover-total">{pricing ? 'Updating…' : priceError ? 'Unavailable' : usd(totals.totalCents)}</strong>
        </div>
        <Button surface="proposal-review" type="button" disabled={!!priceError || pricing} onClick={reviewSigning} data-testid="button-review-sign">{deposit ? 'Accept & Pay' : 'Review and sign'}</Button>
      </ReviewBar>
    )}
    </>
  );
}
