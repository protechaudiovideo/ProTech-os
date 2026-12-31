import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { invitationEmail, invitationFile } from '@shared/membership-email';
import type { MembershipDraft, MembershipPlan, MembershipReview } from '@shared/service-membership';
import { planPriceCents } from '@shared/service';
import { post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { errorText, longDay, usd } from '../money/common';

const Membership = lazy(() => import('./membership/Membership').then((m) => ({ default: m.Membership })));
const endpoint = '/api/service/contracts/invitations';
const panel = 'min-w-0 rounded-surface border bg-card p-4 [overflow-wrap:anywhere]';
const check = 'flex items-start gap-2';
type Open = (id?: string) => void;
type Site = { id: string; name: string; address: string; customerName: string };
type Issued = { url: string; contractId: string; expiresAt: string };

export function PriorityInvitations({ id, open }: { id: string; open: Open }) {
  const list = id === 'all';
  const query = useQuery<MembershipDraft[]>({
    queryKey: [list ? endpoint : endpoint + '?id=' + encodeURIComponent(id)],
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const draft = query.data?.[0];
  return (
    <LayoutStack>
      <LayoutRow className="justify-between">
        <h2 className="text-pane-title font-semibold">Priority invitation</h2>
        <Button variant="link" size="inline" onClick={() => open(list ? undefined : 'all')}>
          {list ? 'Standalone agreement' : 'All drafts'}
        </Button>
      </LayoutRow>
      {query.error ? (
        <LayoutRow>
          <p role="alert">Couldn’t load drafts.</p>
          <Button variant="outline" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </LayoutRow>
      ) : !query.data ? (
        <p role="status">Loading…</p>
      ) : list ? (
        <Directory drafts={query.data} open={open} />
      ) : !draft ? (
        <p role="alert">This draft is no longer available.</p>
      ) : draft.contractId ? (
        <AgreementLink id={draft.contractId} />
      ) : (
        <Review draft={draft} open={open} />
      )}
    </LayoutStack>
  );
}

function Directory({ drafts, open }: { drafts: MembershipDraft[]; open: Open }) {
  const sites = useQuery<{ sites: Site[] }>({ queryKey: ['/api/service/sites'] });
  const [cadence, setCadence] = useState<'monthly' | 'annual'>('annual');
  const [sports, setSports] = useState(false);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const draft = await post<MembershipDraft>(endpoint, {
        requestId,
        siteId: fields.get('siteId'),
        theme: sports ? 'sports' : 'standard',
        cadence,
        replacesBilling: replace,
        billedThrough: fields.get('billedThrough') || undefined,
        monthlyRequest: fields.get('monthlyRequest') || undefined,
        note: fields.get('note'),
      });
      open(draft.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
      <LayoutStack className={panel}>
        <h3 className="font-semibold">Private drafts</h3>
        {!drafts.length && (
          <p className="text-muted-foreground">
            No open invitations. Save one to preview the email and membership page.
          </p>
        )}
        {drafts.map((d) => (
          <Button surface="row" key={d.id} onClick={() => open(d.id)}>
            <span className="min-w-0 flex-1">
              <strong className="block">
                {d.plan.name} · {d.plan.property}
              </strong>
              <span className="text-small text-muted-foreground">
                {d.plan.address} · {usd(d.plan.amount)} {d.plan.cadence}
              </span>
            </span>
            <ChevronRight className="size-icon shrink-0" />
          </Button>
        ))}
      </LayoutStack>
      <form className={panel} onSubmit={create}>
        <LayoutStack>
          <h3 className="font-semibold">New invitation</h3>
          <label className={fieldLabelClass}>
            Property
            <ChoiceField name="siteId" required>
              <option value="">Select a site</option>
              {sites.data?.sites.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.customerName} · {s.name} · {s.address}
                </option>
              ))}
            </ChoiceField>
          </label>
          {sites.error && (
            <Button type="button" variant="outline" onClick={() => void sites.refetch()}>
              Retry loading sites
            </Button>
          )}
          {sites.data && !sites.data.sites.length && (
            <Link href="/service/sites" className="text-brand">
              Add a service site first
            </Link>
          )}
          <label className={fieldLabelClass}>
            Email style
            <ChoiceField
              name="theme"
              value={sports ? 'sports' : 'standard'}
              onChange={(e) => setSports(e.target.value === 'sports')}
            >
              <option value="standard">Standard</option>
              <option value="sports">Sports bar</option>
            </ChoiceField>
          </label>
          {sports && (
            <p className="text-small text-muted-foreground">
              Mentions a delayed reply and TVs stuck on one cable box during a game.
            </p>
          )}
          <label className={fieldLabelClass}>
            Billing
            <ChoiceField
              name="cadence"
              value={cadence}
              onChange={(e) => setCadence(e.target.value === 'monthly' ? 'monthly' : 'annual')}
            >
              <option value="annual">Annual · {usd(planPriceCents('priority', 'annual'))}</option>
              <option value="monthly">Monthly by request · {usd(planPriceCents('priority', 'monthly'))}</option>
            </ChoiceField>
          </label>
          {cadence === 'monthly' && (
            <label className={fieldLabelClass}>
              When and how did the client request monthly billing?
              <Textarea name="monthlyRequest" minLength={5} maxLength={300} required />
            </label>
          )}
          <label className={check}>
            <Checkbox name="replacesBilling" checked={replace} onCheckedChange={setReplace} />
            Replace existing billing for the same coverage
          </label>
          {replace && (
            <label className={fieldLabelClass}>
              Billed through, if known
              <Input name="billedThrough" type="date" />
            </label>
          )}
          <label className={fieldLabelClass}>
            Private note
            <Textarea name="note" minLength={5} maxLength={650} required />
          </label>
          {error && <p role="alert">{error}</p>}
          <LayoutRow>
            <Button type="submit" disabled={busy || !sites.data?.sites.length}>
              {busy ? 'Saving…' : 'Save draft'}
            </Button>
            <p className="text-small text-muted-foreground">No email or payment link is created.</p>
          </LayoutRow>
        </LayoutStack>
      </form>
    </div>
  );
}

// Keep the generated email's layout and media queries independent of app styles.
// The template escapes recipient data. Insert only its style and body, with an inert preview link.
function Email({ plan, recipient, preview }: { plan: MembershipPlan; recipient: string; preview: () => void }) {
  const email = invitationEmail(plan, location.origin);
  const host = useRef<HTMLDivElement>(null);
  const latestPreview = useRef(preview);
  latestPreview.current = preview;
  useEffect(() => {
    const node = host.current!;
    const root = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
    const doc = new DOMParser().parseFromString(email.html, 'text/html');
    const action = doc.querySelector<HTMLAnchorElement>('a[href="#membership"]');
    action?.addEventListener('click', (event) => {
      event.preventDefault();
      latestPreview.current();
    });
    root.replaceChildren(...Array.from(doc.querySelectorAll('head style')), ...Array.from(doc.body.childNodes));
    return () => root.replaceChildren();
  }, [email.html]);
  return (
    <LayoutStack className="min-w-0 [overflow-wrap:anywhere]">
      <LayoutStack space="tight">
        <h3 className="text-heading font-semibold">{email.subject}</h3>
        <p className="text-small text-muted-foreground">
          Ben Longjohn to {plan.name} · {recipient}
        </p>
      </LayoutStack>
      <div ref={host} role="region" aria-label="Invitation email" className="min-w-0 [color-scheme:light]" />
    </LayoutStack>
  );
}

function AgreementLink({ id }: { id: string }) {
  return (
    <Link className="text-brand" href={'/service/contracts/' + id}>
      View pending agreement
    </Link>
  );
}

function Export({ issued, review }: { issued: Issued; review: MembershipReview }) {
  const [message, setMessage] = useState('');
  function download() {
    try {
      const email = invitationEmail(review.plan, new URL(issued.url).origin, issued.url);
      const file = invitationFile(email, review.recipient);
      const url = URL.createObjectURL(new Blob([file], { type: 'message/rfc822' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Priority Support.eml';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      setMessage((err as Error).message);
    }
  }
  return (
    <LayoutStack className={panel}>
      <h3 className="font-semibold">Private link created · unsent</h3>
      <p>
        Save the email or copy the link before leaving. Only {review.recipient} should receive it. It expires{' '}
        {new Date(issued.expiresAt).toLocaleString()}.
      </p>
      <LayoutRow>
        <Button onClick={download}>Download email</Button>
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(issued.url);
              setMessage('Link copied.');
            } catch {
              setMessage('Select and copy the link below.');
            }
          }}
        >
          Copy link
        </Button>
      </LayoutRow>
      {message && <p role="status">{message}</p>}
      <Input
        readOnly
        variant="readout"
        aria-label="Private enrollment link"
        value={issued.url}
        onFocus={(e) => e.target.select()}
      />
      <AgreementLink id={issued.contractId} />
    </LayoutStack>
  );
}

type Settings = { starts: string; tax: string; priorEnd?: string; taxRateId?: string };
function Review({ draft, open }: { draft: MembershipDraft; open: Open }) {
  const [review, setReview] = useState<MembershipReview>();
  const [issued, setIssued] = useState<Issued>();
  const [show, setShow] = useState(false);
  const [viewed, setViewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState<Settings>({ starts: '', tax: 'unresolved' });
  const plan = review?.plan ?? draft.plan;
  const url = endpoint + '/' + draft.id;
  const client = useQueryClient();
  const form = useRef<HTMLElement>(null);
  const preview = () => {
    setShow(true);
  };
  function change(changes: Partial<Settings>) {
    setSettings({ ...settings, ...changes });
    setReview(undefined);
    setViewed(false);
    setError('');
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  function refresh() {
    void client.invalidateQueries({
      predicate: (q) => String(q.queryKey[0]).startsWith('/api/service/contracts?') || q.queryKey[0] === endpoint,
    });
  }
  function checkBilling(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void run(async () => {
      const result = await post<MembershipReview>(url + '/review', settings);
      setReview(result);
      setViewed(false);
      if (!result.blocked.length) preview();
    });
  }
  function issue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!review || review.blocked.length || !viewed) return;
    const fields = new FormData(e.currentTarget);
    void run(async () => {
      const result = await post<Issued>(url + '/issue', {
        ...settings,
        reviewKey: review.reviewKey,
        evidence: fields.get('evidence'),
        priorStopped: fields.has('priorStopped'),
        verifiedCredits: fields.has('verifiedCredits'),
        approved: fields.has('approved'),
      });
      setIssued(result);
      refresh();
      form.current?.scrollIntoView({ block: 'start' });
    });
  }
  const ready = review && !review.blocked.length;
  return (
    <>
      <LayoutRow className="justify-between">
        <p className="text-small text-muted-foreground">
          Private preview · {usd(plan.amount)} {plan.cadence} · Unsent
        </p>
        <Button variant="outline" size="sm" onClick={preview}>
          Preview membership
        </Button>
      </LayoutRow>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <Email plan={plan} recipient={draft.recipient} preview={preview} />
        <section ref={form} className="min-w-0">
          {issued && review ? (
            <Export issued={issued} review={review} />
          ) : (
            <LayoutStack className={panel}>
              <LayoutStack space="tight">
                <h3 className="font-semibold">Billing review</h3>
                <p>
                  {draft.plan.property} · {draft.plan.address}
                </p>
                <p className="text-small text-muted-foreground">Private note · {draft.note}</p>
                {draft.monthlyRequest && <p>Monthly request · {draft.monthlyRequest}</p>}
                {draft.billedThrough && <p>Billed through {longDay(draft.billedThrough)}</p>}
              </LayoutStack>
              <form onSubmit={checkBilling}>
                <fieldset className="min-w-0" disabled={busy}>
                  <LayoutStack>
                    {plan.replacesBilling && (
                      <label className={fieldLabelClass}>
                        Last day covered by prior billing
                        <Input
                          name="priorEnd"
                          type="date"
                          required
                          min={draft.billedThrough ?? undefined}
                          value={settings.priorEnd ?? ''}
                          onChange={(e) => change({ priorEnd: e.target.value })}
                        />
                      </label>
                    )}
                    <label className={fieldLabelClass}>
                      First billing date
                      <Input
                        name="starts"
                        type="date"
                        required
                        value={settings.starts}
                        onChange={(e) => change({ starts: e.target.value })}
                      />
                    </label>
                    <label className={fieldLabelClass}>
                      Tax treatment
                      <ChoiceField
                        name="tax"
                        value={settings.tax}
                        onChange={(e) => change({ tax: e.target.value, taxRateId: undefined })}
                      >
                        <option value="unresolved">Needs review</option>
                        <option value="exempt">Exempt</option>
                        <option value="inclusive">Included in price</option>
                      </ChoiceField>
                    </label>
                    {settings.tax === 'inclusive' && (
                      <label className={fieldLabelClass}>
                        Inclusive Stripe tax rate ID
                        <Input
                          name="taxRateId"
                          pattern="txr_[a-zA-Z0-9]+"
                          required
                          value={settings.taxRateId ?? ''}
                          onChange={(e) => change({ taxRateId: e.target.value })}
                        />
                      </label>
                    )}
                    {!ready && (
                      <LayoutRow>
                        <Button type="submit">Review billing</Button>
                        <span className="text-small text-muted-foreground">No email or payment will be sent.</span>
                      </LayoutRow>
                    )}
                  </LayoutStack>
                </fieldset>
              </form>
              {review && !!review.blocked.length && (
                <ul role="alert" className="list-disc pl-4 text-warn">
                  {review.blocked.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
              {ready && (
                <form onSubmit={issue}>
                  <LayoutStack>
                    <p className="font-semibold">
                      {usd(plan.amount)} {plan.cadence} starting {longDay(plan.starts)} ·{' '}
                      {plan.tax === 'inclusive' ? 'Includes tax' : 'Tax exempt'}
                    </p>
                    {!viewed && <p>Check the updated membership preview before approval.</p>}
                    <label className={fieldLabelClass}>
                      Evidence
                      <Textarea
                        name="evidence"
                        minLength={8}
                        maxLength={300}
                        placeholder="Record the billing, credit and tax checks"
                        required
                        disabled={busy}
                      />
                    </label>
                    <label className={check}>
                      <Checkbox name="priorStopped" required disabled={busy} />
                      Prior billing has stopped or does not apply.
                    </label>
                    <label className={check}>
                      <Checkbox name="verifiedCredits" required disabled={busy} />I verified credits and confirmed that
                      billed periods do not overlap.
                    </label>
                    <label className={check}>
                      <Checkbox name="approved" required disabled={busy || !viewed} />I reviewed the final email,
                      membership, terms and recipient and approve this link.
                    </label>
                    <p className="text-small text-muted-foreground">
                      Creates a pending agreement and a seven-day private link. Delivery stays manual.
                    </p>
                    <LayoutRow>
                      <Button type="submit" disabled={busy || !viewed}>
                        Create private link
                      </Button>
                    </LayoutRow>
                  </LayoutStack>
                </form>
              )}
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <LayoutRow>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button size="inline" variant="link" tone="destructive" disabled={busy}>
                      Discard draft
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Discard this invitation?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This removes the unsent draft for {plan.property}. Existing coverage stays in place.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep draft</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() =>
                          void run(async () => {
                            await post(url + '/discard', { confirmed: true });
                            refresh();
                            open('all');
                          })
                        }
                      >
                        Discard draft
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </LayoutRow>
            </LayoutStack>
          )}
        </section>
      </div>
      <Dialog
        open={show}
        onOpenChange={(value) => {
          setShow(value);
          if (!value && ready) setViewed(true);
        }}
      >
        <DialogContent
          closeFirst
          inset="none"
          viewport="preview"
          className="w-full max-w-screen-2xl grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden"
        >
          <DialogHeader className="px-4 py-3">
            <DialogTitle>Membership preview</DialogTitle>
            <DialogDescription>Signing and payments are disabled.</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 overflow-auto">
            <Suspense fallback={<p>Loading preview…</p>}>
              <Membership plan={plan} />
            </Suspense>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
