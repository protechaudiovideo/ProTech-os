import { formatPhone } from '@shared/phone';
import { Button } from '@/components/ui/button';
import { Table } from '@/components/ui/table';
import { ChoiceField } from '@/components/ui/choice-field';
import { RadioChoiceGroup } from '@/components/ui/radio-group';
import { modelLabel, resolvePresentation } from '@shared/proposals/presentation';
import { Fragment, useContext, useState, type ReactNode } from 'react';
import { investmentSummary, proposalBreakdown, systemRows, type CustomerDocument, type CustomerDocumentItem } from '@shared/proposals/document';
import { formatBps, formatCents } from '@shared/proposals/money';
import { proposalSections, proposalTextBlocks } from '@shared/proposals/proposal-text';
import { monitoringOffers, policyLines, recurrence } from '@shared/proposals/service-plans';
import { Check, ChevronDown } from 'lucide-react';
import { SectionExcerpt } from './SectionExcerpt';
import { ProposalCover } from './ProposalCover';
import { proposalGallery } from '@shared/proposals/artwork';
import { CurrentChapter, usePresenter } from './presentation';
import './proposal.css';
import './presentation.css';
import './reader.css';

/**
 * Customer-style proposal. Renders ONLY the allowlisted CustomerDocument DTO —
 * it never receives unit costs, internal labor cost, margin, tenant or catalog IDs.
 */
export interface ProposalDocumentProps {
  document: CustomerDocument;
  /** Optional banner content (e.g. approval context) rendered near the top. */
  notice?: ReactNode;
  toolbar?: ReactNode;
  presenting?: boolean;
  onExitPresentation?: () => void;
  /** Optional slot rendered after the payment schedule (e.g. TEST payment panel). */
  paymentSlot?: ReactNode;
  optionsSlot?: ReactNode;
  priceStatus?: ReactNode;
  planChoice?: {
    selected: string | null; select: (key: string | null) => void;
    cadence: 'annual' | 'monthly'; frequency: (value: 'annual' | 'monthly') => void;
    monitoring: string | null; monitor: (key: string | null) => void;
  };
  accepted?: boolean;
}

const GROUP_NOUN: Record<CustomerDocument['presentation']['groupBy'], [string, string]> = {
  location: ['room', 'rooms'],
  system: ['system', 'systems'],
  phase: ['phase', 'phases'],
};

function cssString(s: string): string {
  return `"${s.replace(/[\\"]/g, (m) => `\\${m}`).replace(/[\r\n<>]+/g, ' ')}"`;
}

function hours(h: number): string {
  return `${h.toLocaleString('en-US', { maximumFractionDigits: 2 })} hr`;
}

function qty(q: number): string {
  return q.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Text nodes only. Keep the source numbering and punctuation in legal clauses. */
export function RichText({ text, className = '', headings = true, roomNames }: { text: string; className?: string; headings?: boolean; roomNames?: ReadonlySet<string> }) {
  return (
    <div className={`pdoc-rich ${className}`}>
      {proposalTextBlocks(text, headings, roomNames).map((block, i) => {
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={i} role="list">
              {block.items.map((item, j) => (
                <li key={j}><span className="pdoc-marker">{item.marker}</span>{' '}{item.text}</li>
              ))}
            </List>
          );
        }
        if (block.kind === 'section') return <h3 key={i}>{block.text}</h3>;
        if (block.kind === 'heading') return <h4 key={i}>{block.text}</h4>;
        return <p key={i}>{block.text}</p>;
      })}
    </div>
  );
}

export function DevicePhoto({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return (
    <span className="pdoc-photo">
      <img src={src} alt={alt} loading="eager" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </span>
  );
}

function Chips({ item, skip }: { item: CustomerDocumentItem; skip: string }) {
  const chips: [string, string][] = [];
  if (skip !== 'nested' && skip !== 'location' && item.location) chips.push(['Room', item.location]);
  if (skip !== 'nested' && skip !== 'system' && item.system) chips.push(['System', item.system]);
  if (skip !== 'phase' && item.phase) chips.push(['Phase', item.phase]);
  if (!chips.length) return null;
  return (
    <div className="pdoc-chips">
      {chips.map(([k, v]) => (
        <span key={k} className="pdoc-chip">
          <span className="pdoc-chip-k">{k}</span> {v}
        </span>
      ))}
    </div>
  );
}

function SummaryRow({ name, amountCents, children }: { name: string; amountCents: number | null; children?: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <tr className="pdoc-summary-row">
      <th scope="row">
        {name}
        {children && <>
          <Button surface="document" className="pdoc-item-toggle" type="button" aria-expanded={expanded}
            aria-label={`Details for ${name}`} onClick={() => setExpanded(value => !value)}>
            Details <ChevronDown size={14} aria-hidden />
          </Button>
          <div className="pdoc-summary-detail">{children}</div>
        </>}
      </th>
      <td>{amountCents !== null && formatCents(amountCents)}</td>
    </tr>
  );
}

function ItemRow({ item, doc, variant = 'equipment' }: { item: CustomerDocumentItem; doc: CustomerDocument; variant?: 'equipment' | 'option' }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = variant === 'equipment' && !!item.description;
  const view = resolvePresentation(doc.presentation);
  const model = modelLabel(item, doc.presentation);
  const grouping = view.groupBySystem ? 'nested' : view.groupBy;
  const showHours = doc.presentation.showLaborHours;
  // Older signed documents retain the display rules of their original presentation.
  return (
    <li className={`pdoc-item pdoc-item-${variant}`}>
      <DevicePhoto key={item.imageUrl} src={item.imageUrl} alt={item.name} />
      <div className="pdoc-item-main">
        <div className="pdoc-item-title">
          <span className="pdoc-item-name">{item.name}</span>
          {item.kind === 'allowance' && <span className="pdoc-tag">Allowance</span>}
          {item.optional && item.included && <span className="pdoc-tag pdoc-tag-accent">Selected option</span>}
          {variant === 'option' && <span className="pdoc-tag pdoc-tag-muted">Not included in total</span>}
          {hasDetails && (
            <Button surface="document" className="pdoc-item-toggle" type="button" aria-expanded={expanded}
              aria-label={`Details for ${item.name}`} onClick={() => setExpanded(value => !value)}>
              Details <ChevronDown size={14} aria-hidden />
            </Button>
          )}
        </div>
        {model && <div className="pdoc-item-note">{model}</div>}
        <Chips item={item} skip={variant === 'equipment' ? grouping : ''} />
        {item.description && <RichText className="pdoc-item-desc" text={item.description} headings={false} />}
        {item.optionGroup && variant === 'option' && <div className="pdoc-item-note">Alternative for: {item.optionGroup}</div>}
      </div>
      <div className="pdoc-item-fig">
        {view.showQuantity && <div className="pdoc-qty">Qty {qty(item.quantity)}</div>}
        {item.extendedCents !== undefined && <div className="pdoc-ext">{formatCents(item.extendedCents)}</div>}
        {item.unitPriceCents !== undefined && (item.quantity !== 1 || item.extendedCents === undefined) && (
          <div className="pdoc-unit">{formatCents(item.unitPriceCents)} each</div>
        )}
        {showHours && item.laborHours !== undefined && item.laborHours > 0 && <div className="pdoc-unit">Install {hours(item.laborHours)}</div>}
      </div>
    </li>
  );
}

const sectionIds: Record<string, string> = {
  equipment: 'card-included', investment: 'card-investment', support: 'card-plans', terms: 'card-terms', options: 'card-options',
};

/** Keep contract titles intact while giving standard section names a display line. */
function ChapterTitle({ title, id }: { title: string; id: string }) {
  const chapter = useContext(CurrentChapter);
  if (id === 'summary' && /^About ProTech Audio (&|and) Video$/i.test(title)) {
    return <>About <em>ProTech</em><span className="sr-only"> Audio &amp; Video</span></>;
  }
  if (id === 'scope') {
    const scope = chapter && title.match(/^(Scope of) (Work)(?:\s*[-–—:]\s*(.+))?$/i);
    return scope ? <>{scope[1]} <em>{scope[2]}</em>{scope[3] && <small>{scope[3]}</small>}</> : <>{title}</>;
  }
  const breakAt = title.lastIndexOf(' ');
  return breakAt > 0 ? <>{title.slice(0,breakAt)} <em>{title.slice(breakAt+1)}</em></> : <>{title}</>;
}

function Section({ id, eyebrow, title, children, className = '' }: { id: string; eyebrow?: string; title: string; children: ReactNode; className?: string }) {
  const chapter = useContext(CurrentChapter);
  if (chapter && chapter.id !== id) return null;
  return (
    <section data-chapter={id} data-testid={sectionIds[id]} className={`pdoc-section ${className}`} aria-labelledby={`pdoc-${id}`}>
      <header className="pdoc-section-head">
        {chapter && <>
          <img src={chapter.photo} alt="" referrerPolicy="no-referrer" className="deck-scene" onError={e => { e.currentTarget.hidden = true; }} />
          <span className="deck-shade" aria-hidden />
        </>}
        <div className="pdoc-folio" aria-hidden>
          {chapter && <span className="deck-numeral">{String(chapter.step).padStart(2, '0')}</span>}
          {eyebrow && <span className="pdoc-eyebrow">{eyebrow}</span>}
        </div>
        <h2 aria-label={id === 'scope' ? undefined : title} tabIndex={-1} id={`pdoc-${id}`}><ChapterTitle title={title} id={id} /></h2>
      </header>
      <div className="pdoc-section-body" tabIndex={chapter ? 0 : undefined}>{children}{chapter && <span className="deck-end" aria-hidden />}</div>
    </section>
  );
}

function ContactLines({ email, phone, website, address }: { email?: string; phone?: string; website?: string; address?: string }) {
  return (
    <>
      {address && <div className="prewrap">{address}</div>}
      {phone && <div>{formatPhone(phone)}</div>}
      {email && <div>{email}</div>}
      {website && <div>{website.replace(/^https:\/\//, '').replace(/\/$/, '')}</div>}
    </>
  );
}

function ServicePlan({ plan, index, choice }: {
  plan: CustomerDocument['supportPlans'][number]; index: number; choice?: ProposalDocumentProps['planChoice'];
}) {
  const key = choice ? 'p' + index : undefined;
  const alarm = monitoringOffers.some(o => o.key === plan.tier);
  const active = choice ? (alarm ? choice.monitoring : choice.selected) === key : plan.selected && !!plan.clientChoice;
  const recommended = plan.recommended ?? (!plan.clientChoice && plan.selected);
  const pick = alarm ? choice?.monitor : choice?.select;
  const features = policyLines(plan.policy);
  const label = active ? 'Chosen' : recommended ? 'Recommended' : plan.recommended === false ? 'Alternative' : 'Available';
  return (
    <div className={`pdoc-plan ${recommended ? 'is-recommended' : ''} ${active ? 'is-active' : ''}`}
      data-testid={key ? `plan-${key}` : undefined} aria-checked={key ? active : undefined}
      role={key ? 'radio' : undefined} tabIndex={key ? (active ? 0 : -1) : undefined}
      aria-label={key ? `${plan.name}, ${label}, ${plan.annualCents ? formatCents(plan.annualCents) + ' per year or ' : ''}${formatCents(plan.monthlyCents)} per month` : undefined}
      onClick={key ? event => {
        if (event.defaultPrevented || (event.target instanceof Element && event.target.closest('a, button, input, textarea, select, [contenteditable]'))) return;
        // Re-selecting a plan must not reset the client's monthly billing choice.
        if (!active) pick?.(key);
      } : undefined}
      onKeyDown={key ? event => {
        if (event.target !== event.currentTarget || event.defaultPrevented || (event.key !== ' ' && event.key !== 'Enter')) return;
        event.preventDefault();
        event.currentTarget.click();
      } : undefined}>
      <div className="pdoc-plan-head">
        <div className="pdoc-tier">
          <h3 className="pdoc-plan-name">{plan.name}</h3>
          <span className="pdoc-tag">{label}</span>
        </div>
        <div className="pdoc-plan-pay">
          <div className="pdoc-plan-price">{formatCents(plan.monthlyCents)}<span> / month</span></div>
          {!!plan.annualCents && (
            <div className="pdoc-plan-price pdoc-plan-annual">{formatCents(plan.annualCents)}<span> / year</span></div>
          )}
        </div>
      </div>
      {plan.description && <RichText text={plan.description} headings={false} />}
      {!!features.length && (
        <ul className="pdoc-plan-features" aria-label={`Included in ${plan.name}`}>
          {features.map((feature, i) => <li key={i}><Check aria-hidden strokeWidth={1.7} size={17}/>{feature}</li>)}
        </ul>
      )}
      {active && plan.clientChoice && <p>{recurrence(plan)}</p>}
      {plan.terms && (
        <div className="pdoc-plan-terms">
          <div className="pdoc-label">Coverage &amp; terms</div>
          <RichText text={plan.terms} />
        </div>
      )}
    </div>
  );
}

export function ProposalDocument({ document: doc, notice, toolbar, presenting = false, onExitPresentation, paymentSlot, optionsSlot, priceStatus, planChoice, accepted }: ProposalDocumentProps) {
  const t = doc.totals;
  const view = resolvePresentation(doc.presentation);
  const [groupNoun] = GROUP_NOUN[doc.presentation.groupBy];
  const company = doc.preparedBy;
  const client = doc.preparedFor;
  const p = doc.proposal;
  const running = `${company.name} · Proposal ${p.number} v${p.version} · ${client.name}`;

  const { intro, scope, payment, legal } = proposalSections(doc);
  // Keep the author's project overview visible even when the company profile is folded.
  const showOverview = !presenting && !!doc.companyIntro?.trim() && !!doc.summary.trim();
  const profile = showOverview ? intro.slice(0, -1) : intro;
  const hasSchedule = doc.paymentSchedule.length > 0;
  const scheduleTotal = doc.paymentSchedule.reduce((s, m) => s + m.amountCents, 0);
  const { groups } = proposalBreakdown(doc);
  const offers = doc.supportPlans.map((plan, index) => ({plan, index, alarm: monitoringOffers.some(o => o.key === plan.tier)}));
  const summary = [false, true].flatMap(alarm => {
    const set = offers.filter(o => o.alarm === alarm);
    const chosen = set.find(({plan, index}) => planChoice ? (alarm ? planChoice.monitoring : planChoice.selected) === 'p'+index : plan.selected && plan.clientChoice);
    const offer = chosen ?? (!accepted && !alarm ? set.find(({plan}) => plan.recommended ?? (!plan.clientChoice && plan.selected)) : undefined);
    if (!offer) return [];
    const annual = !alarm && !!offer.plan.annualCents && (planChoice?.cadence ?? offer.plan.cadence ?? 'annual') === 'annual';
    return [{ ...offer, chosen: !!chosen, annual }];
  });

  const destinations = [
    [intro.length ? 'summary' : '', intro[0]?.title === 'Summary' ? 'Overview' : 'About'], [doc.scope && 'scope', 'Scope'],
    [doc.assumptions || doc.exclusions ? 'clarifications' : '', 'Clarifications'],
    [groups.length ? 'equipment' : '', 'Products'],
    [optionsSlot || doc.options.length ? 'options' : '', 'Options'], ['investment', 'Pricing'],
    [doc.supportPlans.length ? 'support' : '', 'Service plans'], [hasSchedule || doc.paymentTerms ? 'payments' : '', 'Payments'],
    [doc.serviceTerms && 'terms', 'Terms'],
  ].filter(([id]) => id);
  const presenter = usePresenter(presenting, destinations.length, onExitPresentation);
  const step = presenter?.step ?? 0;
  const gallery = presenter ? proposalGallery(doc, p.coverImageUrl) : [];
  const currentId = step ? destinations[step - 1][0] : 'cover';
  // Brand details are illustrative. Other chapters use the client's authorized cover, when available.
  const detail = currentId === 'summary' ? 'keypad'
    : currentId === 'equipment' && /audio|theat(?:er|re)|speaker|music|cinema/i.test(p.title) ? 'acoustic' : null;
  const chapter = presenter ? {
    id: currentId, step,
    photo: detail ? '/proposal-art/' + detail + '.webp' : gallery[(step + 1) % gallery.length],
  } : null;
  return (
    <article className={presenter ? 'pdoc proposal-deck' : 'pdoc proposal-paper light'} aria-label={`Proposal ${p.number} version ${p.version}: ${p.title}`}>
      <style>{`@page { size: letter; margin: 15mm 13mm 17mm;
  @bottom-left { content: ${cssString(running)}; font: 7.5pt 'Poppins', sans-serif; color: #7b8088; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt 'Poppins', sans-serif; color: #7b8088; }
}`}</style>

      <ProposalCover presenter={presenter} doc={doc} destinations={destinations} toolbar={toolbar} accepted={accepted} />

      <CurrentChapter.Provider value={chapter}>
      {notice && <div className="pdoc-notice">{notice}</div>}

      {!presenter && p.revisionNote && (
        <aside className="pdoc-revision" aria-label="Revision note">
          <div className="pdoc-label">What changed in version {p.version}</div>
          <RichText text={p.revisionNote} headings={false} />
        </aside>
      )}

      {intro.length > 0 && (
        <Section id="summary" title={intro[0].title === 'Summary' ? 'Project Overview' : 'About ' + company.name} className="pdoc-about">
          <SectionExcerpt label={'about ' + company.name}
            text={!presenter && doc.companyIntro?.trim() ? profile.map(({body}) => body).join('\n\n') : ''}>
            <div className="pdoc-two">
              {profile.map(({title, body}, i) => <div key={i}>
                {title !== 'Summary' && <h3>{title}</h3>}
                <RichText text={body} />
              </div>)}
            </div>
          </SectionExcerpt>
          {showOverview && <div className="mt-3">
            <h3>Project overview</h3>
            <RichText text={doc.summary} />
          </div>}
        </Section>
      )}

      {doc.scope && (
        <Section id="scope" className="pdoc-prose" title={scope.title}>
          <SectionExcerpt label="of the scope of work" text={presenter ? '' : scope.body}>
            <RichText text={scope.body} roomNames={new Set(groups.flatMap(g => g.items.map(i => i.location.trim())))} />
          </SectionExcerpt>
        </Section>
      )}

      {(doc.assumptions || doc.exclusions) && (
        <Section id="clarifications" eyebrow="Clarifications" title="Assumptions & exclusions">
          <div className="pdoc-two">
            {doc.assumptions && (
              <div>
                <h3>Assumptions</h3>
                <RichText text={doc.assumptions} />
              </div>
            )}
            {doc.exclusions && (
              <div>
                <h3>Not included</h3>
                <RichText text={doc.exclusions} />
              </div>
            )}
          </div>
        </Section>
      )}

      {/* ------------------------------------------------------------ equipment */}
      {groups.length > 0 && (
        <Section id="equipment" eyebrow={view.groupBySystem ? 'By room and system' : `By ${groupNoun}`} title="Products" className="pdoc-break-before">
          <div className="pdoc-groups">
            {groups.map((g) => (
              <details open className="pdoc-group" key={g.label}>
                <summary className="pdoc-group-head">
                  <h3>{g.label}</h3>
                  <span className="pdoc-group-meta">
                    {g.itemCount} {g.itemCount === 1 ? 'item' : 'items'}
                    {g.subtotalCents !== undefined && <> · {formatCents(g.subtotalCents)}</>}
                  </span>
                  <ChevronDown aria-hidden size={20} strokeWidth={1.25} />
                </summary>
                {systemRows(g, view.groupBySystem).map(({ label, items, amount }) => (
                  <Fragment key={label}>
                    {label && <div className="pdoc-system-head">
                      <h4>{label}</h4>
                      {amount !== undefined && <span>{formatCents(amount)}</span>}
                    </div>}
                    <ul className="pdoc-items">
                      {items.map((it, i) => <ItemRow key={i} item={it} doc={doc} />)}
                    </ul>
                  </Fragment>
                ))}
              </details>
            ))}
          </div>
        </Section>
      )}

      {optionsSlot && <Section id="options" title="Your options">{optionsSlot}</Section>}
      {doc.options.length > 0 && (
        <Section id="options" eyebrow="Available upgrades" title="Optional items — not included">
          <p className="pdoc-small pdoc-options-note">These alternatives are not part of the project total. Ask us to include any of them in a revised proposal.</p>
          <ul className="pdoc-items pdoc-items-options">
            {doc.options.map((it, i) => (
              <ItemRow key={i} item={it} doc={doc} variant="option" />
            ))}
          </ul>
        </Section>
      )}

      {/* ------------------------------------------------------------ investment */}
      <Section id="investment" title="Project Summary" className="pdoc-keep">
        <Table layout="embedded" density="inherit" className="pdoc-table pdoc-totals">
          <tbody>
            {investmentSummary(doc).map((row, i) => (
              <SummaryRow key={i} name={row.label} amountCents={row.amountCents}>
                {row.description && <RichText text={row.description} headings={false} />}
              </SummaryRow>
            ))}
            {summary.map(({plan, index, alarm, chosen, annual}) => (
              <tr key={index} className="pdoc-summary-plan" data-testid={alarm ? 'summary-monitoring' : 'summary-plan'}>
                <th scope="row">
                  {plan.name}{!alarm && ' service plan'}
                  <span>{chosen ? 'Selected · Billed separately' : 'Recommended · Not selected'}</span>
                </th>
                <td>{formatCents(annual ? plan.annualCents! : plan.monthlyCents)}<span>/{annual ? 'year' : 'month'}</span></td>
              </tr>
            ))}
            {view.showDiscount && t.discountCents !== undefined && t.discountCents > 0 && (
              <tr>
                <th scope="row">Discount{view.discountAsPercent && t.discountBps !== undefined && ` (${formatBps(t.discountBps)})`}</th>
                <td>−{formatCents(t.discountCents)}</td>
              </tr>
            )}
            {t.adjustments.map((a, i) => (
              <tr key={i}>
                <th scope="row">{a.label}</th>
                <td>{a.amountCents < 0 ? `−${formatCents(-a.amountCents)}` : formatCents(a.amountCents)}</td>
              </tr>
            ))}
            {view.showSubtotal && <tr className="pdoc-rule">
              <th scope="row">Subtotal</th>
              <td>{formatCents(t.totalCents - t.taxCents)}</td>
            </tr>}
            <tr>
              <th scope="row">Sales tax{t.equipmentTaxBps > 0 && ` (${formatBps(t.equipmentTaxBps)})`}</th>
              <td>{formatCents(t.taxCents - (t.laborTaxCents || 0))}</td>
            </tr>
            {t.laborTaxCents > 0 && (
              <tr>
                <th scope="row">Labor tax ({formatBps(t.laborTaxBps)})</th>
                <td>{formatCents(t.laborTaxCents)}</td>
              </tr>
            )}
            <tr className="pdoc-grand">
              <th scope="row">Project Total</th>
              <td data-testid="text-total">{formatCents(t.totalCents)}</td>
            </tr>
          </tbody>
        </Table>
        {priceStatus}
      </Section>

      {doc.supportPlans.length > 0 && (
        <Section id="support" eyebrow="After installation" title="Service Plans">
          <p className="pdoc-small">Service plans are billed separately from the project total and payment schedule. Choosing a plan here does not start billing.</p>
          {[false, true].map(alarm => {
            const set = offers.filter(item => item.alarm === alarm);
            if (!set.length) return null;
            const title = alarm ? 'Alarm monitoring' : 'Service plan';
            const selected = alarm ? planChoice?.monitoring : planChoice?.selected;
            const pick = alarm ? planChoice?.monitor : planChoice?.select;
            return <div key={title} data-testid={alarm ? 'card-monitoring' : undefined}>
              {alarm && <h3>Alarm monitoring</h3>}
              {accepted && !set.some(({plan}) => plan.clientChoice && plan.selected) && <strong>No {title.toLowerCase()} selected.</strong>}
              <RadioChoiceGroup className="pdoc-plans" label={title} interactive={!!planChoice}>
                {set.map(({plan, index}) => <ServicePlan key={index} plan={plan} index={index} choice={planChoice} />)}
                {pick && <Button surface="document" type="button" role="radio" aria-checked={!selected} tabIndex={selected ? -1 : 0} className="pdoc-no-plan" data-testid={alarm ? 'monitoring-none' : 'plan-none'}
                  onClick={() => pick(null)}>No {title.toLowerCase()} for now</Button>}
              </RadioChoiceGroup>
              {!alarm && planChoice && set.some(({plan,index}) => selected === 'p'+index && plan.annualCents && plan.monthlyCents) &&
                <label className="light my-4 block">Support billing frequency
                  <ChoiceField className="mt-1 block w-full" value={planChoice.cadence} onChange={e => planChoice.frequency(e.target.value === 'monthly' ? 'monthly' : 'annual')}>
                    <option value="annual">Annually</option><option value="monthly">Monthly</option>
                  </ChoiceField>
                </label>}
            </div>;
          })}
        </Section>
      )}

      {(hasSchedule || doc.paymentTerms) && (
        <Section id="payments" eyebrow="Payments" title={payment.title}>
          {payment.body && <RichText text={payment.body} />}
          {hasSchedule && (
            <Table layout="embedded" density="inherit" data-testid="list-schedule" className="pdoc-table pdoc-schedule pdoc-keep">
              <thead>
                <tr>
                  <th scope="col">Milestone</th>
                  <th scope="col">When</th>
                  <th scope="col" className="r">
                    Share
                  </th>
                  <th scope="col" className="r">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.paymentSchedule.map((m, i) => (
                  <tr key={i}>
                    <td className="pdoc-strong">{m.label}</td>
                    <td>{m.due}</td>
                    <td className="r">{formatBps(m.basisPoints)}</td>
                    <td className="r pdoc-strong">{formatCents(m.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>Total</td>
                  <td className="r">100%</td>
                  <td className="r">{formatCents(scheduleTotal)}</td>
                </tr>
              </tfoot>
            </Table>
          )}
          {paymentSlot && <div className="pdoc-payment-slot">{paymentSlot}</div>}
        </Section>
      )}

      {doc.serviceTerms && (
        <Section id="terms" title={legal.title} className="pdoc-terms pdoc-break-before">
          <RichText text={legal.body} />
        </Section>
      )}

      </CurrentChapter.Provider>
      {!presenter && <footer className="pdoc-foot">
        <div>
          <div className="pdoc-label">Prepared by</div>
          <div className="pdoc-party-name">{company.name}</div>
          {company.tagline}
        </div>
        <div><ContactLines email={company.email} phone={company.phone} website={company.website} address={company.address} /></div>
      </footer>}
    </article>
  );
}
