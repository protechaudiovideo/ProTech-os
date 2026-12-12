// One proposal on the customer's private page (plan 5.9): the fixed copy ProTech presented, "Accept and sign"
// (opens ProTech Sign's signing page for this proposal), then the deposit instructions. Card/ACH payment of the
// deposit appears only when ProTech set up Stripe and switched online payments on (default off).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, CreditCard, PenLine } from 'lucide-react';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import type { CustomerDocument } from '@shared/proposals/document';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ApiError, post } from '@/lib/api';
import { ProposalDocument } from './proposals/components/proposal/ProposalDocument';
import './proposals/styles/tokens.css';
import { STATE_LABELS, type SharedProposal } from './customer-link';

interface Detail {
  id: string;
  number: string;
  version: number;
  state: SharedProposal['state'];
  canSign: boolean;
  reason: string | null;
  document: CustomerDocument;
  deposit: { label: string; amountCents: number; due: string; instructions: string; online: boolean } | null;
  acceptedAt: string | null;
  signedBy: string | null;
}

const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export default function CustomerProposal({ token, publicationId, onBack }: { token: string; publicationId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const key = `/api/public/customer-link/${token}/proposals/${publicationId}`;
  const { data, error, isLoading } = useQuery<Detail>({ queryKey: [key], retry: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<{ clientSecret: string; publishableKey: string } | null>(null);

  const sign = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await post<{ signUrl: string | null; accepted: boolean }>(`${key}/sign`);
      if (r.signUrl) window.location.assign(r.signUrl);
      else await qc.invalidateQueries({ queryKey: [key] });
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'This could not start. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const pay = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setCheckout(await post<{ clientSecret: string; publishableKey: string }>(`${key}/deposit`));
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Online payment could not start. Please follow the deposit instructions.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack} data-testid="button-back-to-page"><ArrowLeft /> All documents</Button>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <Card><CardContent className="py-8 text-center text-sm">{error instanceof ApiError && error.status === 404 ? 'This proposal is not on your page any more.' : 'This proposal could not load. Please try again later.'}</CardContent></Card>}
      {data && (
        <>
          <Card data-testid="card-proposal-status">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-3">
              <CardTitle className="text-lg">{data.document.proposal.title || data.document.proposal.projectName}</CardTitle>
              <Badge variant={data.state === 'accepted' ? 'default' : 'secondary'} data-testid="badge-proposal-state">{STATE_LABELS[data.state]}</Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p className="text-muted-foreground">Version {data.version} · total {money(data.document.totals.totalCents)}{data.document.proposal.expiresOn ? ` · valid through ${data.document.proposal.expiresOn}` : ''}</p>
              {data.state === 'accepted' ? (
                <p className="flex items-center gap-2 font-medium" data-testid="text-accepted"><CheckCircle2 className="size-4 text-primary" /> Accepted{data.signedBy ? ` and signed by ${data.signedBy}` : ''}{data.acceptedAt ? ` on ${new Date(data.acceptedAt).toLocaleDateString()}` : ''}. Thank you!</p>
              ) : data.canSign ? (
                <div className="space-y-2">
                  <p>Read the proposal below. When you are ready, accept it by signing. Signing opens a secure page where you sign on the last page.</p>
                  <Button onClick={() => void sign()} disabled={busy} data-testid="button-accept-sign"><PenLine /> {data.state === 'signing' ? 'Continue signing' : 'Accept and sign'}</Button>
                </div>
              ) : (
                <p className="text-muted-foreground" data-testid="text-cannot-sign">{data.reason}</p>
              )}
              {message && <p className="text-destructive" role="alert">{message}</p>}
            </CardContent>
          </Card>

          {data.deposit && (
            <Card data-testid="card-deposit">
              <CardHeader className="pb-3"><CardTitle className="text-base">{data.state === 'accepted' ? 'Your deposit' : 'Deposit'}</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p><span className="font-medium">{data.deposit.label}: {money(data.deposit.amountCents)}</span>{data.deposit.due ? ` (${data.deposit.due.toLowerCase()})` : ''}</p>
                <p className="text-muted-foreground" data-testid="text-deposit-instructions">{data.deposit.instructions}</p>
                {data.deposit.online && !checkout && <Button variant="outline" onClick={() => void pay()} disabled={busy} data-testid="button-pay-deposit"><CreditCard /> Pay the deposit online</Button>}
                {checkout && (
                  <div className="rounded-md border p-2">
                    <EmbeddedCheckoutProvider stripe={loadStripe(checkout.publishableKey)} options={{ clientSecret: checkout.clientSecret }}>
                      <EmbeddedCheckout />
                    </EmbeddedCheckoutProvider>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <div className="fl-root overflow-x-auto rounded-lg" data-testid="proposal-document">
            <ProposalDocument document={data.document} />
          </div>
        </>
      )}
    </div>
  );
}
