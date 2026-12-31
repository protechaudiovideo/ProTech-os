import type { UpgradeTier } from '@shared/membership-comparison';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, Eye, FileText, LockKeyhole, PenLine } from 'lucide-react';
import { priorityConsent, type MembershipPlan } from '@shared/service-membership';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Terms } from './Terms';

// Only the token-bound customer route supplies these capabilities. A staff preview
// cannot sign an agreement or load the payment provider, even with both boxes checked.
export type Enrollment = {
  agreement: string;
  paid: boolean;
  accepted: boolean;
  verified: boolean;
  consent: string | null;
  result: string;
  payment: ReactNode;
  requestUpgrade: (tier: UpgradeTier) => Promise<{ status: 'sent' }>;
  begin: (payer: string, email: string, accept: boolean) => Promise<void>;
};
export const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export function Review({
  plan,
  live,
  sample: demo,
}: {
  plan: MembershipPlan;
  live?: Enrollment;
  sample?: { checkoutUrl: string | null };
}) {
  const [terms, setTerms] = useState(false);
  const [sample, setSample] = useState(false);
  const [previewEnd, setPreviewEnd] = useState(false);
  const [accept, setAccept] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const annual = plan.cadence === 'annual';
  const needsSignature = !live?.accepted;
  const amount = dollars(plan.amount);
  const start =
    plan.starts &&
    new Date(plan.starts + 'T12:00:00').toLocaleDateString('en-US', {
      dateStyle: 'medium',
    });
  const ready = (!needsSignature || accept) && consent && (live ? !!live.consent : sample);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    if (!live) return setPreviewEnd(true);
    const data = new FormData(event.currentTarget);
    const payer = String(data.get('payer') || '').trim();
    if (payer.length < 2) return setError('Enter your full name.');
    setError('');
    setBusy(true);
    try {
      await live.begin(payer, String(data.get('email') || '').trim(), accept);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Please check your details and try again.');
    } finally {
      setBusy(false);
    }
  }

  if (previewEnd && demo && !live)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{demo.checkoutUrl ? 'Try a $1 test payment' : 'Preview the support contact'}</DialogTitle>
          <DialogDescription>Test only. No agreement, subscription or real charge.</DialogDescription>
        </DialogHeader>
        {demo.checkoutUrl && (
          <LayoutStack space="related">
            <p>Use Stripe’s test card. Never enter a real card here.</p>
            <div className="rounded-surface bg-muted p-3">
              <p className="text-heading font-semibold tabular-nums select-all">4242 4242 4242 4242</p>
              <p className="text-control">Any future date · Any three-digit CVC</p>
            </div>
            <p className="text-control">After checkout, you’ll see the contact card customers can save.</p>
          </LayoutStack>
        )}
        <LayoutStack space="related">
          {demo.checkoutUrl && (
            <Button asChild>
              <a href={demo.checkoutUrl} rel="noreferrer">
                Open $1 test checkout <ArrowRight />
              </a>
            </Button>
          )}
          <Button variant={demo.checkoutUrl ? 'secondary' : 'default'} asChild>
            <a href="#support">Preview support contact</a>
          </Button>
        </LayoutStack>
      </>
    );

  if (previewEnd || live?.result || live?.payment)
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {previewEnd ? 'Secure payment preview' : live?.payment ? 'Set up payment' : 'Payment method'}
          </DialogTitle>
          <DialogDescription>Priority Support · {plan.property}</DialogDescription>
        </DialogHeader>
        {previewEnd ? (
          <>
            <LayoutRow wrap={false} className="text-brand-ink">
              <LockKeyhole className="shrink-0" />
              Preview only. Nothing was signed, saved or charged.
            </LayoutRow>
            <p>
              After signing, you’ll enter your payment details securely with Stripe. ProTech will bill {amount} per{' '}
              {annual ? 'year' : 'month'}
              {plan.tax === 'unresolved' ? ' plus applicable tax' : ''}
              {start ? ' starting ' + start : ' on your confirmed start date'}.
            </p>
          </>
        ) : live?.payment ? (
          <>
            <p>
              Your agreement is signed. Stripe saves your payment method for automatic billing. ProTech bills separately
              when service is due.
            </p>
            {live.payment}
          </>
        ) : (
          <p role="status">{live?.result}</p>
        )}
        {!live?.payment && (
          <DialogFooter>
            <DialogClose asChild>
              <Button>Return to membership</Button>
            </DialogClose>
          </DialogFooter>
        )}
      </>
    );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{needsSignature ? 'Review and sign' : 'Set up payment'}</DialogTitle>
        <DialogDescription>Priority Support · {plan.property}</DialogDescription>
      </DialogHeader>
      {!live && (
        <LayoutRow wrap={false} className="rounded-lg bg-brand-soft px-3 py-2 text-small text-brand-ink">
          <Eye size={16} className="shrink-0" />
          Preview only. No signature or payment will be collected.
        </LayoutRow>
      )}
      <LayoutStack space="related" className="border-b pb-3 text-control tabular-nums">
        <LayoutRow className="justify-between">
          <span>{annual ? 'Annual' : 'Monthly'} membership</span>
          <strong>{amount}</strong>
        </LayoutRow>
        <LayoutRow className="justify-between">
          <span>First bill</span>
          <span>{start || 'To be confirmed'}</span>
        </LayoutRow>
        <LayoutRow className="justify-between">
          <span>Tax</span>
          <span>{plan.tax === 'inclusive' ? 'Included' : plan.tax === 'exempt' ? 'Exempt' : 'To be confirmed'}</span>
        </LayoutRow>
        <LayoutRow className="justify-between">
          <span>Renewal</span>
          <span>{annual ? 'Every 12 months' : 'Every month'}</span>
        </LayoutRow>
      </LayoutStack>
      {plan.replacesBilling && (
        <p className="text-control">
          This replaces billing for your existing Priority Support at {plan.property}. You won’t be billed again for any
          period already invoiced.
        </p>
      )}
      {live && !live.consent ? (
        <p role="status">Payment setup is unavailable for this agreement. Please contact ProTech before continuing.</p>
      ) : (
        <form onSubmit={submit}>
          <LayoutStack space="section">
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldStack>
                <Label htmlFor="sign-name">Full name</Label>
                <Input
                  id="sign-name"
                  name="payer"
                  required
                  minLength={2}
                  maxLength={150}
                  autoComplete={live ? 'name' : 'off'}
                  readOnly={!live}
                  defaultValue={live ? '' : plan.name}
                />
              </FieldStack>
              <FieldStack>
                <Label htmlFor="sign-email">Email on this invitation</Label>
                <Input
                  id="sign-email"
                  name="email"
                  type={live ? 'email' : 'text'}
                  required
                  maxLength={250}
                  autoComplete={live ? 'email' : 'off'}
                  readOnly={!live}
                  defaultValue={live ? '' : 'Hidden in preview'}
                />
              </FieldStack>
            </div>
            <LayoutStack space="related">
              <LayoutRow className="justify-between">
                <strong className="text-control">
                  {needsSignature ? 'Electronic signature' : 'Payment authorization'}
                </strong>
                <Button type="button" variant="ghost" size="inline" tone="brand" onClick={() => setTerms(true)}>
                  <FileText /> Read terms
                </Button>
              </LayoutRow>
              {!live && (
                <Button
                  id="sample-sig"
                  type="button"
                  variant="outline"
                  aria-pressed={sample}
                  onClick={() => setSample((value) => !value)}
                >
                  <PenLine />
                  {sample ? 'Clear sample signature' : 'Show sample signature'}
                </Button>
              )}
              {sample && <p className="text-center text-heading">Sample signature</p>}
            </LayoutStack>
            {needsSignature && (
              <label className="authorize flex cursor-pointer items-start gap-2 text-control">
                <Checkbox name="accept" required checked={accept} onCheckedChange={setAccept} />
                <span>
                  I agree to the service plan terms and sign electronically with the name above
                  {plan.theme === 'sports' ? ' on behalf of ' + plan.property : ''}.
                </span>
              </label>
            )}
            <label className="authorize flex cursor-pointer items-start gap-2 text-control">
              <Checkbox name="consent" required checked={consent} onCheckedChange={setConsent} />
              <span>{live?.consent || priorityConsent(plan)}</span>
            </label>
            {error && (
              <p role="alert" className="text-danger">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button id="continue" type="submit" size="lg" disabled={!ready || busy}>
                {busy ? 'Opening secure setup…' : live && needsSignature ? 'Sign and continue' : 'Continue to payment'}{' '}
                <ArrowRight />
              </Button>
            </DialogFooter>
          </LayoutStack>
        </form>
      )}
      <Terms version={plan.termsVersion} open={terms} onOpenChange={setTerms} />
    </>
  );
}
