// Pay invoices (web/components/PayInvoicesDialog.tsx, BAL-036 – BAL-041): pick invoices, pick a saved card, type
// the CVV, see the total and the credit applied first (Origin), then Pay or Validate (dry run). Same layout.
// Changed for ProTech OS (D-33):
//  - the invoices pre-selected are the SOP's: every open invoice due through the 15th of next month (the app
//    pre-ticked only past-due ones);
//  - over $25,000 selected, the dialog stops and Ben must confirm (a second, explicit confirmation);
//  - while paying is switched off (OUTBOUND_ENABLED and BALANCES_PAYMENTS_ENABLED), only Validate is possible and
//    the dialog says so; ?dryRun=true still forces Validate;
//  - invoices with a payment whose result is not confirmed yet can't be picked until a refresh (A-BAL-06).
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ds';
import { ApiError } from '@/lib/api';
import { formatCents, formatCentsOrDash } from '@shared/balances/money';
import { sopPreselect } from '@shared/balances/sop';
import { SITE_HOSTS, type PayResult, type SiteView } from '@shared/balances/types';
import { BALANCES_KEY, payInvoices } from './api';
import { isPastDue } from './invoices';

function urlForcesDryRun(): boolean {
  try {
    return new URL(window.location.href).searchParams.get('dryRun') === 'true';
  } catch {
    return false;
  }
}

interface Props {
  open: boolean;
  onClose: () => void;
  site: SiteView;
  paymentsLive: boolean;
  confirmOverCents: number;
}

export default function PayInvoicesDialog({ open, onClose, site, paymentsLive, confirmOverCents }: Props) {
  const qc = useQueryClient();
  const invoices = site.data?.invoices ?? [];
  const paymentMethods = site.data?.paymentMethods ?? [];
  const creditMemos = site.data?.creditMemos ?? [];
  const blocked = useMemo(() => new Set(site.payBlocked), [site.payBlocked]);
  const forceDryRun = !paymentsLive || urlForcesDryRun();

  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [walletRawValue, setWalletRawValue] = useState('');
  const [cvv, setCvv] = useState('');
  const [benConfirmed, setBenConfirmed] = useState(false);
  const [result, setResult] = useState<PayResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    // SOP pre-selection (D-33), leaving out invoices whose last payment is still unconfirmed.
    setChecked(new Set(sopPreselect(invoices.filter((i) => !blocked.has(i.invoiceNumber))).map((i) => i.invoiceNumber)));
    setWalletRawValue(paymentMethods[0]?.rawValue ?? '');
    setCvv('');
    setBenConfirmed(false);
    setResult(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lock the page behind the modal (mobile Safari keeps scrolling the page otherwise).
  useEffect(() => {
    if (!open) return;
    const body = document.body;
    const scrollY = window.scrollY;
    const prev = { position: body.style.position, top: body.style.top, left: body.style.left, right: body.style.right, width: body.style.width };
    Object.assign(body.style, { position: 'fixed', top: `-${scrollY}px`, left: '0', right: '0', width: '100%' });
    return () => {
      Object.assign(body.style, prev);
      window.scrollTo(0, scrollY);
    };
  }, [open]);

  const selectedCard = paymentMethods.find((c) => c.rawValue === walletRawValue);
  const selectedNumbers = invoices.filter((i) => checked.has(i.invoiceNumber)).map((i) => i.invoiceNumber);
  const totalCents = invoices.filter((i) => checked.has(i.invoiceNumber)).reduce((s, i) => s + (i.balanceCents ?? 0), 0);
  // Origin applies its credit memos before charging the card (BAL-037, BAL-040).
  const availableCreditCents = site.id === 'origin' ? creditMemos.reduce((s, m) => s + Math.max(0, m.remainingCents ?? 0), 0) : 0;
  const cardChargeCents = Math.max(0, totalCents - availableCreditCents);
  const creditAppliedCents = totalCents - cardChargeCents;
  const creditCoversAll = site.id === 'origin' && totalCents > 0 && cardChargeCents === 0 && availableCreditCents > 0;
  const overLimit = totalCents > confirmOverCents;
  const cvvValid = /^\d{3,4}$/.test(cvv);
  const canSubmit = selectedNumbers.length > 0 && (creditCoversAll || (!!selectedCard && cvvValid)) && (!overLimit || benConfirmed);

  const toggle = (n: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  const onSubmit = async () => {
    if (!canSubmit) return;
    setResult(null);
    setSubmitting(true);
    try {
      const out = await payInvoices(site.id, {
        invoiceNumbers: selectedNumbers,
        walletRawValue: creditCoversAll ? '' : selectedCard!.rawValue,
        cardLabel: creditCoversAll ? '' : selectedCard!.label,
        cvv: creditCoversAll ? '' : cvv,
        dryRun: forceDryRun,
        confirmOverLimit: overLimit ? benConfirmed : undefined,
      });
      setResult(out);
      // Only a confirmed live payment refreshes the numbers (already_paid proves nothing, BAL-041).
      if (out.status === 'ok' && !out.dryRun) void qc.invalidateQueries({ queryKey: BALANCES_KEY });
    } catch (err) {
      const body = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
      setResult({ status: 'error', dryRun: forceDryRun, totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error: body });
      void qc.invalidateQueries({ queryKey: BALANCES_KEY });
    } finally {
      setCvv('');
      setSubmitting(false);
    }
  };

  if (!open) return null;
  const success = result?.status === 'ok';
  const alreadyPaid = result?.status === 'already_paid';
  const failed = result?.status === 'error';
  const done = success || alreadyPaid || Boolean(result?.ambiguous);

  return (
    <div data-covers-bar="" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="pay-invoices-title" data-testid="pay-invoices-dialog">
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-xl border bg-card shadow-2xl">
        <div className="flex items-start justify-between border-b border-border/50 p-4 sm:p-6">
          <div>
            <h2 id="pay-invoices-title" className="text-xl font-bold text-foreground">Pay invoices</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {site.name}
              {forceDryRun && <StatusBadge tone="warn" className="ml-2" testId="badge-dry-run">Dry run</StatusBadge>}
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={submitting} iconOnly="always" aria-label="Close" data-testid="pay-dialog-close">
            <X />
          </Button>
        </div>

        <div className="flex flex-col gap-4 p-4 sm:gap-6 sm:p-6">
          {!paymentsLive && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300" data-testid="pay-off-banner">
              Paying is switched off in ProTech OS. <strong>Validate</strong> walks the whole payment on {SITE_HOSTS[site.id]} without submitting it; nothing is charged.
            </div>
          )}

          <section>
            <h3 className="mb-1 text-sm font-semibold text-muted-foreground">Invoices ({selectedNumbers.length} selected)</h3>
            <p className="mb-3 text-xs text-muted-foreground">Pre-selected: every open invoice due through the 15th of next month.</p>
            <div className="overflow-x-auto rounded-lg border border-border/50">
              {/* A single accessible invoice row per selection. On phones, the date
                  sits below the identifier and the amount keeps its own column. */}
              <table role="table" className="w-full text-sm max-sm:block">
                <thead role="rowgroup" className="border-b border-border/50 bg-muted/30 max-sm:sr-only">
                  <tr role="row">
                    <th scope="col" className="w-10 px-3 py-2 text-left"><span className="sr-only">Pay</span></th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2 text-left text-xs font-semibold text-muted-foreground">Invoice #</th>
                    <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground">Due</th>
                    <th scope="col" className="px-3 py-2 text-right text-xs font-semibold text-muted-foreground">Balance</th>
                  </tr>
                </thead>
                <tbody role="rowgroup" className="max-sm:block">
                  {invoices.map((inv) => {
                    const overdue = isPastDue(inv.dueDate);
                    const isBlocked = blocked.has(inv.invoiceNumber);
                    const blockedId = isBlocked ? `payment-hold-${encodeURIComponent(inv.invoiceNumber)}` : undefined;
                    return (
                      <Fragment key={inv.invoiceNumber}>
                        <tr role="row" className={cn(
                          'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-2 max-sm:gap-y-0.5 max-sm:p-2',
                          !isBlocked && 'border-b border-border/30 last:border-0',
                          overdue && 'bg-destructive/5',
                        )}>
                          <td role="cell" className="sm:px-3 sm:py-2">
                            <Checkbox
                              checked={checked.has(inv.invoiceNumber)}
                              onChange={() => toggle(inv.invoiceNumber)}
                              disabled={submitting || isBlocked}
                              data-testid={`invoice-checkbox-${inv.invoiceNumber}`}
                              aria-label={`Pay invoice ${inv.invoiceNumber}`}
                              aria-describedby={blockedId}
                            />
                          </td>
                          <td role="cell" className="min-w-0 font-mono text-foreground [overflow-wrap:anywhere] sm:px-3 sm:py-2">
                            {inv.invoiceNumber}
                          </td>
                          <td role="cell" className={cn(
                            'text-xs max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 sm:px-3 sm:py-2',
                            overdue ? 'font-medium text-destructive' : 'text-muted-foreground',
                          )}>
                            <span className="sm:hidden" aria-hidden="true">Due </span>{inv.dueDate ?? '—'}
                            {overdue && <StatusBadge tone="danger" className="ml-2">Past due</StatusBadge>}
                          </td>
                          <td role="cell" className="whitespace-nowrap text-right font-mono tabular-nums text-foreground max-sm:col-start-3 max-sm:row-start-1 sm:px-3 sm:py-2">
                            {formatCentsOrDash(inv.balanceCents)}
                          </td>
                        </tr>
                        {isBlocked && (
                          <tr role="row" className={cn('border-b border-border/30 last:border-0 max-sm:block', overdue && 'bg-destructive/5')}>
                            <td role="cell" colSpan={4} className="px-2 pb-2 max-sm:block sm:px-3">
                              <StatusBadge id={blockedId} tone="warn" wrap testId={`blocked-${inv.invoiceNumber}`}>Payment unconfirmed — refresh first</StatusBadge>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {overLimit && (
            <section className="rounded-lg border border-destructive/40 bg-destructive/10 p-4" data-testid="over-limit-stop">
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
                <div className="flex-1">
                  <p className="text-sm font-semibold text-destructive">Over $25,000: Ben must confirm this payment run.</p>
                  <p className="mt-1 text-xs text-foreground/80">The selected invoices total {formatCents(totalCents)}. The SnapAV ordering SOP stops here for Ben's go-ahead.</p>
                  <label className="mt-3 flex items-center gap-2 text-sm">
                    <Checkbox checked={benConfirmed} onChange={(e) => setBenConfirmed(e.target.checked)} disabled={submitting} data-testid="confirm-over-limit" />
                    Ben confirms paying {formatCents(totalCents)}
                  </label>
                </div>
              </div>
            </section>
          )}

          {creditCoversAll && (
            <section className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4" data-testid="credit-covers-all-banner">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="flex-1">
                  <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">Account credit covers this payment</p>
                  <p className="mt-1 text-xs text-emerald-700/90 dark:text-emerald-300/90">
                    {site.name} will automatically apply <span className="font-mono tabular-nums">{formatCents(creditAppliedCents)}</span> of available credit to the selected {selectedNumbers.length === 1 ? 'invoice' : 'invoices'} — <span className="font-semibold">$0.00 will be charged to your card.</span>
                  </p>
                  <ul className="mt-3 flex flex-col gap-1 text-xs" data-testid="credit-covers-all-memos">
                    {creditMemos.filter((m) => (m.remainingCents ?? 0) > 0).map((m) => (
                      <li key={m.memoNumber} className="flex justify-between gap-3 text-emerald-800/90 dark:text-emerald-200/90">
                        <span className="font-mono">Credit Memo #{m.memoNumber}</span>
                        <span className="font-mono tabular-nums">{formatCentsOrDash(m.remainingCents)} available</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          )}

          {!creditCoversAll && (
            <section>
              <h3 className="mb-3 text-sm font-semibold text-muted-foreground">Pay with</h3>
              {site.id === 'origin' && creditAppliedCents > 0 && (
                <p className="mb-3 text-xs text-muted-foreground" data-testid="credit-partial-note">
                  Account credit of <span className="font-mono tabular-nums text-foreground">{formatCents(creditAppliedCents)}</span> will be applied first; your card will be charged <span className="font-mono tabular-nums text-foreground">{formatCents(cardChargeCents)}</span> for the remaining balance.
                </p>
              )}
              <RadioGroup aria-label="Pay with" name="card" className="flex flex-col gap-2" value={walletRawValue}
                onValueChange={setWalletRawValue} disabled={submitting}>
                {paymentMethods.map((card) => (
                  <label key={card.rawValue} className={cn('flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors', walletRawValue === card.rawValue ? 'border-primary bg-primary/5' : 'border-border/50 hover:bg-muted/30')}>
                    <RadioGroupItem value={card.rawValue} data-testid={`card-radio-${card.last4}`} />
                    <span className="font-mono text-sm">{card.brand} •••• {card.last4}</span>
                  </label>
                ))}
              </RadioGroup>
            </section>
          )}

          {!creditCoversAll && (
            <FieldStack>
              <Label htmlFor="cvv-input">CVV</Label>
              <Input
                id="cvv-input"
                aria-describedby="cvv-help"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={cvv}
                onChange={(e) => setCvv(e.target.value.replace(/\D/g, '').slice(0, 4))}
                disabled={submitting}
                className="w-32"
                placeholder="•••"
                data-testid="cvv-input"
                aria-invalid={!!cvv && !cvvValid}
              />
              <p id="cvv-help" className="text-xs text-muted-foreground">3 or 4 digits. Never saved.</p>
            </FieldStack>
          )}

          {result && (
            <div
              className={cn('flex items-start gap-3 rounded-md border p-4', success ? 'border-emerald-500/30 bg-emerald-500/10' : alreadyPaid || result.ambiguous ? 'border-amber-500/30 bg-amber-500/10' : 'border-destructive/20 bg-destructive/10')}
              data-testid={success ? 'pay-success' : alreadyPaid ? 'pay-already-paid' : 'pay-error'}
            >
              {success ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <AlertCircle className={cn('mt-0.5 h-5 w-5 shrink-0', alreadyPaid || result.ambiguous ? 'text-amber-600 dark:text-amber-400' : 'text-destructive')} />}
              <div className="text-sm">
                {success ? (
                  <>
                    <p className="font-medium text-emerald-700 dark:text-emerald-300" data-testid="pay-success-text">
                      {result.dryRun ? `Dry run complete — would have paid ${formatCentsOrDash(result.totalChargedCents)}.` : `Payment submitted for ${formatCentsOrDash(result.totalChargedCents)}.`}
                    </p>
                    {site.id === 'origin' && result.creditAppliedCents !== null && (
                      <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-300" data-testid="pay-credit-applied">
                        {result.cardCharged === false
                          ? result.dryRun ? `Account credit of ${formatCents(result.creditAppliedCents)} would cover the full balance — your card would not be charged.` : `Account credit of ${formatCents(result.creditAppliedCents)} covered the full balance — your card was not charged.`
                          : result.dryRun ? `Account credit of ${formatCents(result.creditAppliedCents)} would be applied first; your card would be charged for the remaining balance.` : `Account credit of ${formatCents(result.creditAppliedCents)} was applied first; your card was charged for the remaining balance.`}
                      </p>
                    )}
                    {result.confirmationNumber && <p className="mt-1 text-xs text-muted-foreground">Confirmation: {result.confirmationNumber}</p>}
                  </>
                ) : alreadyPaid ? (
                  <>
                    <p className="font-medium text-amber-700 dark:text-amber-300">{site.name} rejected the submission as a duplicate — payment status is unknown.</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      This is <strong>not</strong> a confirmation that any previous attempt succeeded. Log in to {SITE_HOSTS[site.id]} and check your <em>Payments</em> / <em>Order History</em> page (not just the open balance list) and your card statement before retrying. If nothing posted, contact {site.name} to clear the duplicate guard.
                    </p>
                  </>
                ) : (
                  <>
                    <p className={cn('font-medium', result.ambiguous ? 'text-amber-700 dark:text-amber-300' : 'text-destructive')}>{result.ambiguous ? 'Payment status unknown.' : 'Payment failed.'}</p>
                    <p className={cn('mt-1 text-xs', result.ambiguous ? 'text-foreground/80' : 'text-destructive/80')} data-testid="pay-error-text">{result.error ?? 'Unknown error'}</p>
                    {result.ambiguous && <p className="mt-1 text-xs text-muted-foreground">These invoices can't be paid again here until a refresh shows them.</p>}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-border/50 bg-muted/10 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground font-medium">{creditCoversAll ? 'Card charge' : 'Total'}</p>
            <p className="font-mono text-2xl font-bold tabular-nums text-foreground" data-testid="pay-total">{creditCoversAll ? '$0.00' : formatCents(cardChargeCents)}</p>
            {creditCoversAll ? (
              <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-400" data-testid="pay-total-credit-note">{formatCents(creditAppliedCents)} covered by account credit</p>
            ) : (
              <>
                {creditAppliedCents > 0 && <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-400">{formatCents(creditAppliedCents)} credit applied first</p>}
                {selectedCard && cardChargeCents > 0 && <p className="mt-0.5 truncate text-xs text-muted-foreground">with {selectedCard.brand} ending {selectedCard.last4}</p>}
              </>
            )}
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button variant="outline" onClick={onClose} disabled={submitting} className="sm:w-auto" data-testid="pay-cancel">
              {done || failed ? 'Close' : 'Cancel'}
            </Button>
            {!done && (
              <Button onClick={() => void onSubmit()} disabled={!canSubmit || submitting} data-testid="pay-submit" className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere] sm:flex-none">
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {forceDryRun ? 'Validating…' : creditCoversAll ? 'Applying credit…' : 'Paying…'}
                  </>
                ) : creditCoversAll ? (
                  forceDryRun ? `Validate (apply ${formatCents(creditAppliedCents)} credit)` : `Apply ${formatCents(creditAppliedCents)} credit`
                ) : forceDryRun ? (
                  `Validate ${formatCents(cardChargeCents)}`
                ) : (
                  `Pay ${formatCents(cardChargeCents)}`
                )}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
