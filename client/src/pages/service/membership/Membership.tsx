import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarCheck2,
  CalendarClock,
  ClipboardCheck,
  FileText,
  Headset,
  Mail,
  MapPin,
  MessageSquareText,
  MonitorCog,
  Phone,
  Route,
  Tags,
  Timer,
} from 'lucide-react';
import { support } from '@shared/support-contact';
import { SupportContact } from './SupportContact';
import { priorityBenefits, type MembershipPlan } from '@shared/service-membership';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LayoutRow } from '@/components/ui/layout-stack';
import '@/pages/proposals/components/proposal/cover.css';
import '@/pages/proposals/components/proposal/proposal.css';
import { Review, dollars, type Enrollment } from './Review';
import { Terms } from './Terms';
import './membership.css';
import { ComparePlans } from './ComparePlans';

const icons = [Headset, Timer, MonitorCog, CalendarClock, CalendarCheck2, Tags, ClipboardCheck, Route];
const brand = 'ProTech Audio & Video';

function Contact({ preview }: { preview: boolean }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Questions about your plan?</DialogTitle>
        <DialogDescription>
          Reply to Ben’s email or call the office. We’ll walk you through the coverage and price.
        </DialogDescription>
      </DialogHeader>
      <LayoutRow wrap={false}>
        <Phone className="size-icon shrink-0 text-brand" />
        {preview ? '(267) 398-3756' : <a href="tel:+12673983756">(267) 398-3756</a>}
      </LayoutRow>
      <LayoutRow wrap={false}>
        <Mail className="size-icon shrink-0 text-brand" />
        {preview ? (
          'ben@protechaudiovideo.com'
        ) : (
          <a href="mailto:ben@protechaudiovideo.com">ben@protechaudiovideo.com</a>
        )}
      </LayoutRow>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Done</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function Folio({ number, children }: { number: string; children: ReactNode }) {
  return (
    <div className="folio">
      <span>{number}</span>
      <i />
      {children}
    </div>
  );
}

function HowItWorks({ sports }: { sports: boolean }) {
  return (
    <section className="process">
      <div className="bounds chapter">
        <Folio number="02">How support works</Folio>
        <h2>{sports ? 'It’s game night. The TVs won’t switch.' : 'When something stops working'}</h2>
        <ol>
          <li>
            <b>1</b>
            <div>
              <h3>Get in touch</h3>
              <p>
                Call or text {support.phone}.{' '}
                {sports
                  ? 'Tell us which TVs are stuck and ask us to mark it urgent.'
                  : 'Tell us what’s happening and whether it’s urgent.'}
              </p>
            </div>
          </li>
          <li>
            <b>2</b>
            <div>
              <h3>We troubleshoot with you</h3>
              <p>
                Within 30 minutes, you’ll hear from us. We’ll check the system remotely where possible
                {sports ? ' and help you switch sources' : ''}.
              </p>
            </div>
          </li>
          <li>
            <b>3</b>
            <div>
              <h3>We arrange a specialist</h3>
              <p>
                If the issue needs more work, we’ll arrange Advanced Support remotely or on site. We bill this work
                separately.
              </p>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}

function Pricing({ plan }: { plan: MembershipPlan }) {
  const annual = plan.cadence === 'annual';
  const full = plan.monthly * 12;
  const saving = full - plan.amount;
  const discount = annual && saving > 0 ? Math.round((100 * saving) / full) : 0;
  return (
    <>
      <div>
        <Folio number="03">{annual ? 'Annual' : 'Monthly'} billing</Folio>
        <h2>Your price</h2>
        <p className="section-copy">
          {plan.replacesBilling
            ? 'This replaces billing for your existing Priority Support at ' +
              plan.property +
              '. Your new billing period excludes time already invoiced.'
            : 'Your membership covers ' + (annual ? 'one year' : 'one month') + ' at ' + plan.property + '.'}
          {discount > 0 && ' Paying annually saves you ' + discount + '%.'}
        </p>
      </div>
      <div className="ledger">
        {annual && (
          <div>
            <span>12 months at {dollars(plan.monthly)}</span>
            <span>{dollars(full)}</span>
          </div>
        )}
        {discount > 0 && (
          <div className="saving">
            <span>Annual discount · {discount}%</span>
            <span>−{dollars(saving)}</span>
          </div>
        )}
        <div className="total">
          <strong>{annual ? 'Annual' : 'Monthly'} membership</strong>
          <strong>{dollars(plan.amount)}</strong>
        </div>
        <p>
          {annual
            ? 'Equivalent to ' + dollars(plan.amount / 12) + ' a month, billed once a year. '
            : 'Billed monthly. '}
          {plan.tax === 'inclusive'
            ? 'Tax is included.'
            : plan.tax === 'exempt'
              ? 'No tax applies.'
              : 'Applicable tax is additional.'}
        </p>
      </div>
    </>
  );
}

function Questions({ plan }: { plan: MembershipPlan }) {
  const questions = [
    {
      title: 'How quickly will someone follow up?',
      paras: [
        'Call or text ' + support.phone + ' or email ' + support.email + '.',
        'Our remote support team responds within 30 minutes, 24 hours a day. If we need to bring in Advanced Support, the following times apply to coordinating next steps. All times are Eastern.',
        'For a routine issue escalated before 3 p.m. on a weekday, expect follow-up that business day. Later requests and weekend escalations receive a response by noon the next business day. We schedule routine technical work based on availability.',
        'For an urgent issue, tell us it’s urgent. If we escalate it between 9 a.m. and 8 p.m., expect follow-up within two hours. For overnight escalations, the terms specify 11 a.m. the next day. An urgent on-site appointment is available within five days.',
        'These commitments cover the initial response, coordination and appointment availability. A repair may take longer. Priority does not guarantee night or weekend appointments.',
      ],
    },
    {
      title: 'What does Advanced Support cost?',
      paras: [
        'Basic remote troubleshooting is included. We bill Advanced Support separately for work such as diagnostics, programming and on-site service. One technician costs $125 per hour during business hours or $250 per hour after hours. The preferred rate for two technicians is $200 per hour during business hours.',
        'The minimum is 30 minutes for remote work and one hour on site. After the minimum, we bill in 15-minute increments. We waive the standard trip fee. Travel time can still be billed separately.',
        'These are the rates in the attached service terms. Rates can change, so confirm the current hourly rate before requesting work.',
      ],
    },
    {
      title: 'Which equipment and services are covered?',
      paras: [
        'This membership covers the ProTech system at ' +
          plan.property +
          '. We can troubleshoot equipment we installed and any other equipment we’ve specifically agreed to support. Remote access requires a working internet connection and your permission when needed.',
        'Parts, warranty work, personal devices, account passwords and new installation projects are outside the membership. Priority does not include proactive system monitoring, automatic firmware updates or alarm monitoring.',
      ],
    },
    {
      title: 'How do renewal and cancellation work?',
      paras: [
        'Your membership renews automatically every ' +
          (plan.cadence === 'annual' ? '12 months' : 'month') +
          '. We’ll give you at least 30 days’ notice of any membership price increase.',
        'You can contact support at any time to cancel without a fee or advance notice. Your benefits continue through the end of your current term. Unused time is nonrefundable.',
      ],
    },
  ];
  return (
    <div className="qa">
      {questions.map(({ title, paras }) => (
        <details key={title}>
          <DisclosureSummary density="inline">{title}</DisclosureSummary>
          <div>
            {paras.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

export function Membership({
  plan,
  live,
  sample,
  children,
}: {
  plan: MembershipPlan;
  live?: Enrollment;
  sample?: { checkoutUrl: string | null; returned: boolean };
  children?: ReactNode;
}) {
  const [panel, setPanel] = useState<'terms' | 'review' | 'contact' | 'support' | null>(
    sample?.returned ? 'support' : null,
  );
  const seen = useRef('');
  const signed = !!live?.accepted || !!sample?.returned;
  const supportStatus = live?.paid ? 'paid' : live?.verified ? 'verified' : 'manual';
  const receiptKey =
    signed && live && supportStatus !== 'manual' ? 'protech:support:' + live.agreement + ':' + supportStatus : '';
  useEffect(() => {
    if (
      !receiptKey ||
      live?.payment ||
      (panel && panel !== 'review' && panel !== 'support') ||
      seen.current === receiptKey
    )
      return;
    seen.current = receiptKey;
    try {
      if (localStorage.getItem(receiptKey)) return;
      localStorage.setItem(receiptKey, '1');
    } catch {
      /* Private browsing can disable storage. Use the in-memory marker. */
    }
    setPanel('support');
  }, [receiptKey, panel, live?.payment]);
  const [reviewNumber, nextReview] = useState(0);
  const [comparison, setComparison] = useState<'response' | 'visit' | 'all' | null>(null);
  const chart = useRef<HTMLDivElement>(null);
  function compare(row: NonNullable<typeof comparison>) {
    setComparison(row);
    requestAnimationFrame(() => jump(chart.current));
  }
  const benefits = useRef<HTMLElement>(null);
  const pricing = useRef<HTMLElement>(null);
  const management = useRef<HTMLElement>(null);
  function jump(element: HTMLElement | null) {
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'start' });
  }
  const sports = plan.theme === 'sports';
  const annual = plan.cadence === 'annual';
  const manage = live?.accepted && (live.verified || !live.consent) && !live.payment;
  function review() {
    if (sample?.returned) return setPanel('support');
    if (manage) return jump(management.current);
    // Start afresh even if reopened during the previous dismissal animation.
    nextReview((value) => value + 1);
    setPanel('review');
  }
  const action = sample?.returned
    ? 'Save support contact'
    : manage
      ? 'View details'
      : live?.payment || live?.accepted
        ? 'Set up payment'
        : 'Review and sign';

  return (
    <>
      <div className="membership-page paper light">
        <header className="cover">
          {sports && (
            <div aria-hidden="true" className="cover-photo">
              <img src="/membership/game-night.webp" alt="" />
            </div>
          )}
          <div className="bounds hero-inner">
            <div className="topline">
              <img alt={brand} src="/brand/protech-logo-trim-dark.png" />
              <nav aria-label="Membership">
                <Button type="button" surface="document" className="jump" onClick={() => jump(benefits.current)}>
                  Benefits
                </Button>
                <Button type="button" surface="document" className="jump" onClick={() => jump(pricing.current)}>
                  Pricing
                </Button>
                <Button type="button" surface="document" onClick={() => setPanel('terms')}>
                  Terms <ArrowUpRight size={15} />
                </Button>
                <Button type="button" variant="media" onClick={() => setPanel(signed ? 'support' : 'contact')}>
                  {signed ? (
                    <>
                      <Headset size={16} /> 24/7 support
                    </>
                  ) : (
                    <>
                      <MessageSquareText size={16} /> Ask Ben
                    </>
                  )}
                </Button>
              </nav>
            </div>
            <div className="titlebox">
              <div className="eyebrow">
                <i /> Prepared for {plan.name}
              </div>
              <h1>Priority Support</h1>
              <p>
                24/7 help for {sports ? 'the TVs, sound and control system' : 'your ProTech system'} at {plan.property}.
              </p>
            </div>
            <div className="hero-base">
              <div className="site-line">
                <MapPin size={16} />
                <span>{plan.address}</span>
              </div>
              <div data-proposal-review="" className="pc-glass review-total">
                <div className="amount">
                  <span>
                    {annual ? 'Annual' : 'Monthly'}{' '}
                    <span className={sample?.returned ? '@max-md/membership:sr-only' : undefined}>membership</span>
                  </span>
                  <strong>{dollars(plan.amount)}</strong>
                </div>
                <Button type="button" id="review" surface="proposal-review" onClick={review}>
                  {action} <ArrowRight size={17} />
                </Button>
              </div>
            </div>
          </div>
        </header>
        {live?.accepted && (
          <div className="bounds account-note" role="status">
            <div>
              <strong>Agreement signed{plan.signed ? ' by ' + plan.signed.name : ''}</strong>
              <p>
                {live.paid
                  ? 'First payment received. Your receipt is below.'
                  : live.result ||
                    (live.verified
                      ? 'Your payment method is verified. Check your coverage and receipts below.'
                      : 'Payment method verification is incomplete. Bank verification may take several days. Check your status before trying again.')}
              </p>
            </div>
            <Button type="button" variant="secondary" onClick={() => jump(management.current)}>
              View agreement
            </Button>
          </div>
        )}
        <section ref={benefits} tabIndex={-1} id="coverage" className="chapter bounds">
          <Folio number="01">Your membership</Folio>
          <h2>What’s included</h2>
          <div className="benefits">
            {(plan.benefits ?? priorityBenefits).map(({ title, body }, index) => {
              const Icon = icons[index] || Headset;
              return (
                <article key={title}>
                  <Icon size={28} strokeWidth={1.55} />
                  <h3>{title}</h3>
                  <p>{body}</p>
                  {!signed && (title === '30-minute response' || title === 'Urgent on-site help') && (
                    <Button
                      type="button"
                      variant="link"
                      size="inline"
                      tone="brand"
                      className="compare-link"
                      onClick={() => compare(title === '30-minute response' ? 'response' : 'visit')}
                    >
                      {title === '30-minute response' ? 'Need a faster response?' : 'Need an earlier visit?'}
                      <ArrowUpRight />
                    </Button>
                  )}
                </article>
              );
            })}
          </div>
          {!signed && (
            <div className="plan-choice">
              <Button
                type="button"
                variant="secondary"
                aria-expanded={!!comparison}
                onClick={() => (comparison ? setComparison(null) : compare('all'))}
              >
                {comparison ? 'Hide comparison' : 'Compare support plans'}
                {!comparison && <ArrowRight />}
              </Button>
              {comparison && (
                <div ref={chart} tabIndex={-1} className="plan-anchor">
                  <ComparePlans plan={plan} focus={comparison} live={live} />
                </div>
              )}
            </div>
          )}
        </section>
        <HowItWorks sports={sports} />
        <section ref={pricing} tabIndex={-1} className="chapter bounds split" id="pricing">
          <Pricing plan={plan} />
        </section>
        <section className="chapter bounds split rules" id="terms">
          <div>
            <Folio number="04">Agreement</Folio>
            <h2>Terms &amp; details</h2>
            <p className="section-copy">
              Your plan renews {annual ? 'annually' : 'monthly'}. Cancel anytime without a fee. You’ll keep your
              benefits through the current term. Unused time is nonrefundable.
            </p>
            <Button
              type="button"
              variant="link"
              size="inline"
              tone="brand"
              className="doc-link"
              onClick={() => setPanel('terms')}
            >
              <FileText size={19} />
              Read full service terms <ArrowUpRight size={16} />
            </Button>
          </div>
          <Questions plan={plan} />
        </section>
        <section className="closing-panel">
          <div className="bounds flex-end">
            <div>
              <h2>{signed ? 'Your membership' : plan.replacesBilling ? 'Ready to switch?' : 'Ready to join?'}</h2>
              <p>
                Priority Support for {plan.property} · {dollars(plan.amount)} per {annual ? 'year' : 'month'}
                {plan.tax === 'unresolved' ? ', plus applicable tax' : ''}.
              </p>
            </div>
            <Button type="button" size="action" className="max-sm:w-full" onClick={review}>
              {action} <ArrowRight />
            </Button>
          </div>
        </section>
        <footer className="bounds fine">
          <img src="/brand/protech-logo-trim.png" alt={brand} />
          <Button type="button" surface="document" onClick={() => setPanel(signed ? 'support' : 'contact')}>
            {signed ? 'Contact support' : 'Questions? Contact Ben'} <ArrowUpRight size={15} />
          </Button>
        </footer>
      </div>
      {children && (
        <section ref={management} tabIndex={-1} aria-label="Agreement and support">
          {children}
        </section>
      )}
      <Terms version={plan.termsVersion} open={panel === 'terms'} onOpenChange={(open) => setPanel(open ? 'terms' : null)} />
      <Dialog
        open={panel === 'contact' || panel === 'review' || panel === 'support'}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
      >
        <DialogContent closeFirst inset="compact" className="[overflow-wrap:anywhere]">
          {panel === 'support' ? (
            <SupportContact state={sample ? 'sample' : supportStatus} />
          ) : panel === 'contact' ? (
            <Contact preview={!live} />
          ) : (
            <Review key={reviewNumber} plan={plan} live={live} sample={sample} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
