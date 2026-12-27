// One change order on the client's portal (CLP-050..058): what changes, the price difference and the new contract
// total; accept and sign, or decline with a reason; then pay.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { AlertTriangle, ArrowLeft, CheckCircle2, CreditCard, XCircle } from 'lucide-react';
import { StatusBadge } from '@/components/ds/status-badge';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { FieldStack } from '@/components/ui/field-stack';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, post } from '@/lib/api';
import { AcceptAndSign } from './AcceptAndSign';
import { base, day, openPayLink, paymentHold, usd, usdSigned, type ChangeOrderDetail } from './api';
import { CO_STATE, PortalStatus } from './PortalHome';

function ContractLine({ label, amount, total = false }: { label: string; amount: string; total?: boolean }) {
  return (
    <LayoutRow wrap={false} className={total ? 'justify-between border-t pt-2 text-base font-semibold' : 'justify-between'}>
      <span>{label}</span>
      <span className="max-w-full shrink-0 text-right tabular-nums" data-testid={total ? 'text-new-contract' : undefined}>{amount}</span>
    </LayoutRow>
  );
}

export function ChangeOrderPage({ token, id }: { token: string; id: string }) {
  const key = `${base(token)}/change-orders/${id}`;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { data, error, isLoading } = useQuery<ChangeOrderDetail>({ queryKey: [key], retry: false, staleTime: 0, gcTime: 0 });
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => { void post(`${key}/view`).catch(() => undefined); }, [key]);

  if (isLoading || error || !data) return <PortalStatus loading={isLoading} error={error} />;
  const state = CO_STATE[data.state];
  const scope = data.fixedScope;
  const hold = paymentHold(data.payment);
  const canAct = data.state === 'open' || data.state === 'signing';
  const refresh = async () => { await qc.invalidateQueries({ queryKey: [key] }); await qc.invalidateQueries({ queryKey: [base(token)] }); };

  const decline = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await post(`${key}/decline`, { reason });
      setDeclining(false);
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'This could not be sent. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const pay = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await post<{ payUrl: string }>(`${key}/pay`);
      openPayLink(r.payUrl);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Payment could not start. Please try again.');
      setBusy(false);
    }
  };

  return (
    <LayoutStack space="section" className="[overflow-wrap:anywhere]">
      <Button variant="ghost" size="lg" inset="standard" className="-ml-2 self-start" onClick={() => navigate(`/portal/${token}`)} data-testid="button-portal-back"><ArrowLeft /> Your project</Button>
      <section className="overflow-hidden rounded-xl border bg-background">
        <div className="h-2 bg-primary" />
        <LayoutStack space="related" className="p-5">
          <LayoutRow><StatusBadge tone={state.tone} dot={false} wrap testId="badge-co-state">{state.label}</StatusBadge><span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{data.jobName}</span></LayoutRow>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight" data-testid="text-co-title">{data.title}</h1>
          <p className="text-3xl font-semibold tabular-nums" data-testid="text-co-total">{usdSigned(data.totalCents)}</p>
          <p className="text-sm text-muted-foreground">{scope ? 'Fixed price for this change.' : data.totalCents < 0 ? 'A credit on your project.' : 'Added to your project.'}</p>
        </LayoutStack>
      </section>

      {data.state === 'accepted' && (
        <Card variant="highlight" data-testid="card-co-accepted">
          <CardContent className="space-y-3 py-5">
            <p className="flex items-start gap-2 font-medium"><CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" /> Accepted{data.signedBy ? ` and signed by ${data.signedBy}` : ''}{data.acceptedAt ? ` on ${day(data.acceptedAt)}` : ''}. Thank you!</p>
            {data.payment && (data.payment.paid
              ? <p className="text-sm" data-testid="text-co-paid">Paid. Thank you!</p>
              : hold ? <p role="status" className="text-sm">{hold}</p>
              : <>
                {data.payment.paidCents > 0 && <p className="text-sm">{usd(data.payment.paidCents)} applied to this invoice.</p>}
                <Button size="action" className="w-full sm:w-auto" disabled={busy} onClick={() => void pay()} data-testid="button-pay-co"><CreditCard /> Pay {usd(data.payment.balanceCents)} by card or bank</Button>
              </>)}
          </CardContent>
        </Card>
      )}
      {data.state === 'declined' && (
        <Card data-testid="card-co-declined"><CardContent className="flex items-start gap-2 py-4 text-sm"><XCircle className="mt-0.5 size-4 shrink-0" /> You declined this change order{data.declinedAt ? ` on ${day(data.declinedAt)}` : ''}{data.declineReason ? `: “${data.declineReason}”` : ''}. ProTech will follow up.</CardContent></Card>
      )}
      {data.state === 'withdrawn' && data.reason && (
        <Card><CardContent className="flex items-start gap-2 py-4 text-sm"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /> {data.reason}</CardContent></Card>
      )}
      {message && <p className="text-sm text-amber-700 dark:text-amber-400" role="status" data-testid="text-co-message">{message}</p>}

      {scope ? (
        <Card data-testid="card-co-lines">
          <CardHeader className="pb-2"><CardTitle className="text-base">What changes</CardTitle></CardHeader>
          <CardContent className="space-y-4 [overflow-wrap:anywhere]">
            {scope.additional && <p>This price covers only the additional work. The previously approved change stays in effect.</p>}
            <p className="whitespace-pre-line">{scope.description}</p>
            {scope.equipment.length > 0 && (
              <div>
                <h3 className="font-medium">Equipment included</h3>
                <ul className="mt-1 divide-y">
                  {scope.equipment.map((item, i) => (
                    <li key={i} className="flex gap-2 py-1.5"><span className="shrink-0 tabular-nums text-muted-foreground">{item.quantity} ×</span>{item.name}</li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h3 className="font-medium">Schedule</h3>
              <p className="mt-1 whitespace-pre-line">{scope.schedule}</p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card data-testid="card-co-lines">
            <CardHeader className="pb-1"><CardTitle className="text-base">What changes</CardTitle></CardHeader>
            <CardContent>
              <ul className="divide-y">
                {data.lines.map((l, n) => (
                  <li key={n} className="flex justify-between gap-3 py-3 text-sm">
                    <span className="min-w-0"><span className="block font-medium">{l.description}</span><span className="block text-xs text-muted-foreground">{[l.kindLabel, l.detail].filter(Boolean).join(' · ')}</span></span>
                    <span className="max-w-full shrink-0 text-right tabular-nums">{l.amountCents < 0 ? `−${usd(-l.amountCents)}` : usd(l.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card data-testid="card-co-contract">
            <CardHeader className="pb-2"><CardTitle className="text-base">Your contract</CardTitle></CardHeader>
            <CardContent className="space-y-1.5 text-sm">
              {data.contractBeforeCents != null && <ContractLine label="Contract before this change" amount={usd(data.contractBeforeCents)} />}
              <ContractLine label="This change order" amount={usdSigned(data.totalCents)} />
              {data.newContractCents != null && <ContractLine total label="New contract total" amount={usd(data.newContractCents)} />}
              {data.totalCents > 0 && <p className="pt-1 text-xs text-muted-foreground">The change-order amount is due when you accept it.</p>}
            </CardContent>
          </Card>
        </>
      )}

      {canAct && (
        <Card id="accept" className="scroll-mt-6" data-testid="card-co-accept">
          <CardHeader className="pb-2"><CardTitle className="text-base">Accept and sign</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <AcceptAndSign
              what="change order"
              defaultName={data.signerDefault}
              summary={scope ? <>You approve this work for <strong className="tabular-nums">{usd(data.totalCents)}</strong>{data.totalCents > 0 && ', due when you sign'}. Additional work requires your approval.</> : <>You are accepting <strong>{data.title}</strong>: <strong className="tabular-nums">{usdSigned(data.totalCents)}</strong>{data.newContractCents != null ? <>, making your contract <strong className="tabular-nums">{usd(data.newContractCents)}</strong></> : null}.</>}
              onAccept={async (signerName) => (await post<{ signToken: string | null }>(`${key}/accept`, { signerName })).signToken}
              onSigned={async () => { await refresh(); window.scrollTo(0, 0); }}
            />
            <div className="border-t pt-4">
              {!declining ? (
                <Button variant="outline" size="row" className="w-full sm:w-auto" onClick={() => setDeclining(true)} data-testid="button-decline-co">Decline this change order</Button>
              ) : (
                <div className="space-y-2">
                  <FieldStack>
                    <Label htmlFor="decline-reason">Tell us why, so we can adjust it</Label>
                    <Textarea id="decline-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} rows={3} data-testid="input-decline-reason" />
                  </FieldStack>
                  <LayoutRow>
                    <Button variant="destructive" size="row" disabled={busy || !reason.trim()} onClick={() => void decline()} data-testid="button-confirm-decline">Decline</Button>
                    <Button variant="ghost" size="row" onClick={() => setDeclining(false)}>Cancel</Button>
                  </LayoutRow>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </LayoutStack>
  );
}
