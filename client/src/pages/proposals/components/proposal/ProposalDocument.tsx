import { feeRows } from '@shared/proposals/project-fees';
import { policyLines, recurrence } from '@shared/proposals/service-plans';
import { Fragment, useState, type CSSProperties, type ReactNode } from 'react';
import type { CustomerDocument, CustomerDocumentItem } from '@shared/proposals/document';
import { formatBps, formatCents } from '@shared/proposals/money';
import { formatDateOnly } from '@shared/proposals/dates';
import './proposal.css';

/**
 * Customer-style proposal. Renders ONLY the allowlisted CustomerDocument DTO —
 * it never receives unit costs, internal labor cost, margin, tenant or catalog IDs.
 */
export interface ProposalDocumentProps {
  document: CustomerDocument;
  /** Optional banner content (e.g. approval context) rendered near the top. */
  notice?: ReactNode;
  /** Optional slot rendered after the payment schedule (e.g. TEST payment panel). */
  paymentSlot?: ReactNode;
}

const GROUP_NOUN: Record<CustomerDocument['presentation']['groupBy'], [string, string]> = {
  location: ['room', 'rooms'],
  system: ['system', 'systems'],
  phase: ['phase', 'phases'],
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function cssString(s: string): string {
  return `"${s.replace(/[\\"]/g, (m) => `\\${m}`).replace(/[\r\n<>]+/g, ' ')}"`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? 'F').slice(0, 2)).toUpperCase();
}

function hours(h: number): string {
  return `${h.toLocaleString('en-US', { maximumFractionDigits: 2 })} hr`;
}

function qty(q: number): string {
  return q.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Plain text → paragraphs and bullet lists. Text only; never interpreted as HTML. */
export function RichText({ text, className = '' }: { text: string; className?: string }) {
  const blocks = text.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  return (
    <div className={`pdoc-rich ${className}`}>
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        const isList = lines.length > 0 && lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l));
        if (isList) {
          const ordered = /^\s*\d+[.)]/.test(lines[0]);
          const items = lines.map((l, j) => <li key={j}>{l.replace(/^\s*([-*•]|\d+[.)])\s+/, '')}</li>);
          return ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {l}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function Photo({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="pdoc-photo pdoc-photo-empty" role="img" aria-label="No product photo on file">
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 15h.01M11 15h6M7 9h10" />
        </svg>
        <span>No photo on file</span>
      </div>
    );
  }
  return (
    <div className="pdoc-photo">
      <img src={src} alt={alt} loading="eager" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </div>
  );
}

function Chips({ item, skip }: { item: CustomerDocumentItem; skip: string }) {
  const chips: [string, string][] = [];
  if (skip !== 'location' && item.location) chips.push(['Room', item.location]);
  if (skip !== 'system' && item.system) chips.push(['System', item.system]);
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

function ItemRow({ item, doc, variant = 'equipment' }: { item: CustomerDocumentItem; doc: CustomerDocument; variant?: 'equipment' | 'service' | 'option' }) {
  const showPrices = doc.presentation.showItemPrices;
  const showHours = doc.presentation.showLaborHours;
  // Preserve the signed document data. Only display the customer title and description.
  return (
    <li className={`pdoc-item pdoc-item-${variant}`}>
      {variant !== 'service' && <Photo key={item.imageUrl} src={item.imageUrl} alt={item.name} />}
      <div className="pdoc-item-main">
        <div className="pdoc-item-title">
          <span className="pdoc-item-name">{item.name}</span>
          {item.kind === 'allowance' && <span className="pdoc-tag">Allowance</span>}
          {item.optional && item.included && <span className="pdoc-tag pdoc-tag-accent">Selected option</span>}
          {variant === 'option' && <span className="pdoc-tag pdoc-tag-muted">Not included in total</span>}
        </div>
        {item.description && <RichText className="pdoc-item-desc" text={item.description} />}
        <Chips item={item} skip={variant === 'equipment' ? doc.presentation.groupBy : ''} />
        {item.optionGroup && variant === 'option' && <div className="pdoc-item-note">Alternative for: {item.optionGroup}</div>}
      </div>
      <div className="pdoc-item-fig">
        <div className="pdoc-qty">
          {variant === 'service' ? hours(item.quantity) : <>Qty {qty(item.quantity)}</>}
        </div>
        {showPrices && item.unitPriceCents !== undefined && (
          <>
            <div className="pdoc-ext">{formatCents(item.extendedCents ?? 0)}</div>
            {item.quantity !== 1 && (
              <div className="pdoc-unit">
                {formatCents(item.unitPriceCents)} {variant === 'service' ? '/ hr' : 'each'}
              </div>
            )}
          </>
        )}
        {showHours && variant !== 'service' && item.laborHours !== undefined && item.laborHours > 0 && <div className="pdoc-unit">Install {hours(item.laborHours)}</div>}
      </div>
    </li>
  );
}

function Section({ id, eyebrow, title, children, className = '' }: { id: string; eyebrow?: string; title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`pdoc-section ${className}`} aria-labelledby={`pdoc-${id}`}>
      <header className="pdoc-section-head">
        {eyebrow && <div className="pdoc-eyebrow">{eyebrow}</div>}
        <h2 id={`pdoc-${id}`}>{title}</h2>
      </header>
      {children}
    </section>
  );
}

function ContactLines({ email, phone, website, address }: { email?: string; phone?: string; website?: string; address?: string }) {
  return (
    <>
      {address && <div className="prewrap">{address}</div>}
      {phone && <div>{phone}</div>}
      {email && <div>{email}</div>}
      {website && <div>{website.replace(/^https:\/\//, '').replace(/\/$/, '')}</div>}
    </>
  );
}

export function ProposalDocument({ document: doc, notice, paymentSlot }: ProposalDocumentProps) {
  const accent = HEX.test(doc.preparedBy.accentColor) ? doc.preparedBy.accentColor : '#1d5c4f';
  const style = { '--doc-accent': accent } as CSSProperties;
  const t = doc.totals;
  const equipment = t.equipmentCents - (t.projectFeesCents ?? 0);
  const allowances = t.allowanceCents - (t.projectFeesCents ?? 0);
  const [groupNoun, groupNounPlural] = GROUP_NOUN[doc.presentation.groupBy];
  const namedGroups = doc.groups.filter((g) => g.label !== 'General').length;
  const company = doc.preparedBy;
  const client = doc.preparedFor;
  const p = doc.proposal;
  const running = `${company.name} · Proposal ${p.number} v${p.version} · ${client.name}`;
  const hasSchedule = doc.paymentSchedule.length > 0;
  const scheduleTotal = doc.paymentSchedule.reduce((s, m) => s + m.amountCents, 0);
  const showServicesPrices = doc.presentation.showItemPrices;

  return (
    <article className="pdoc" style={style} aria-label={`Proposal ${p.number} version ${p.version}: ${p.title}`}>
      <style>{`@page { size: letter; margin: 15mm 13mm 17mm;
  @bottom-left { content: ${cssString(running)}; font: 7.5pt 'Poppins', sans-serif; color: #7b8088; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt 'Poppins', sans-serif; color: #7b8088; }
}`}</style>

      {/* ------------------------------------------------------------ cover */}
      <header className="pdoc-cover">
        <div className="pdoc-masthead">
          <div className="pdoc-brand">
            {company.logoUrl ? (
              <img className="pdoc-logo" src={company.logoUrl} alt={`${company.name} logo`} referrerPolicy="no-referrer" />
            ) : (
              <span className="pdoc-monogram" aria-hidden>
                {initials(company.name)}
              </span>
            )}
            <div>
              <div className="pdoc-company">{company.name}</div>
              {company.tagline && <div className="pdoc-tagline">{company.tagline}</div>}
            </div>
          </div>
          <dl className="pdoc-meta">
            <div>
              <dt>Proposal</dt>
              <dd>
                {p.number} · v{p.version}
              </dd>
            </div>
            <div>
              <dt>Valid through</dt>
              <dd>{p.expiresOn ? formatDateOnly(p.expiresOn, 'long') : '—'}</dd>
            </div>
          </dl>
        </div>

        {p.coverImageUrl && (
          <div className="pdoc-cover-img">
            <img src={p.coverImageUrl} alt="" referrerPolicy="no-referrer" />
          </div>
        )}

        <div className="pdoc-titleblock">
          <div className="pdoc-eyebrow">Project proposal</div>
          <h1>{p.title}</h1>
          {p.projectName && p.projectName !== p.title && <div className="pdoc-subtitle">{p.projectName}</div>}
        </div>

        <div className="pdoc-parties">
          <div>
            <div className="pdoc-label">Prepared for</div>
            <div className="pdoc-party-name">{client.name}</div>
            {client.contact && <div>Attn: {client.contact}</div>}
            <ContactLines email={client.email} phone={client.phone} address={client.address} />
          </div>
          <div>
            <div className="pdoc-label">Prepared by</div>
            <div className="pdoc-party-name">{company.name}</div>
            <ContactLines email={company.email} phone={company.phone} website={company.website} address={company.address} />
          </div>
        </div>

        <div className="pdoc-invest">
          <div className="pdoc-invest-total">
            <div className="pdoc-label">Total investment</div>
            <div className="pdoc-big">{formatCents(t.totalCents)}</div>
            <div className="pdoc-small">One-time project investment{t.taxCents > 0 ? ', including tax' : ''}</div>
          </div>
          <div className="pdoc-invest-facts">
            <div>
              <span className="pdoc-fact">{doc.includedItemCount}</span>
              <span className="pdoc-fact-label">included {doc.includedItemCount === 1 ? 'item' : 'items'}</span>
            </div>
            {namedGroups > 0 && (
              <div>
                <span className="pdoc-fact">{namedGroups}</span>
                <span className="pdoc-fact-label">{namedGroups === 1 ? groupNoun : groupNounPlural}</span>
              </div>
            )}
            {doc.laborHours !== undefined && (
              <div>
                <span className="pdoc-fact">{doc.laborHours.toLocaleString('en-US', { maximumFractionDigits: 1 })}</span>
                <span className="pdoc-fact-label">estimated labor hours</span>
              </div>
            )}
            {doc.supportMonthlySelectedCents > 0 && (
              <div>
                <span className="pdoc-fact">{formatCents(doc.supportMonthlySelectedCents)}</span>
                <span className="pdoc-fact-label">per month support (separate)</span>
              </div>
            )}
          </div>
        </div>
      </header>

      {notice && <div className="pdoc-notice">{notice}</div>}

      {p.revisionNote && (
        <aside className="pdoc-revision" aria-label="Revision note">
          <div className="pdoc-label">What changed in version {p.version}</div>
          <RichText text={p.revisionNote} />
        </aside>
      )}

      {doc.summary && (
        <Section id="summary" eyebrow="Overview" title="Summary">
          <RichText className="pdoc-lede" text={doc.summary} />
        </Section>
      )}

      {doc.scope && (
        <Section id="scope" eyebrow="What we will do" title="Scope of work">
          <RichText text={doc.scope} />
        </Section>
      )}

      {/* ------------------------------------------------------------ equipment */}
      {doc.groups.length > 0 && (
        <Section id="equipment" eyebrow={`By ${groupNoun}`} title="Equipment & design" className="pdoc-break-before">
          <div className="pdoc-groups">
            {doc.groups.map((g) => (
              <div className="pdoc-group" key={g.label}>
                <div className="pdoc-group-head">
                  <h3>{g.label}</h3>
                  <span className="pdoc-group-meta">
                    {g.itemCount} {g.itemCount === 1 ? 'item' : 'items'}
                    {g.subtotalCents !== undefined && <> · {formatCents(g.subtotalCents)}</>}
                  </span>
                </div>
                <ul className="pdoc-items">
                  {g.items.map((it, i) => (
                    <ItemRow key={i} item={it} doc={doc} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      )}

      {doc.services.length > 0 && (
        <Section id="services" eyebrow="Installation & services" title="Labor and services">
          <ul className="pdoc-items pdoc-items-compact">
            {doc.services.map((it, i) => (
              <ItemRow key={i} item={it} doc={doc} variant="service" />
            ))}
          </ul>
          {!showServicesPrices && <p className="pdoc-small">Labor is included in the investment summary.</p>}
        </Section>
      )}

      {doc.options.length > 0 && (
        <Section id="options" eyebrow="Available upgrades" title="Optional items — not included">
          <p className="pdoc-small pdoc-options-note">These alternatives are not part of the total investment. Ask us to include any of them in a revised proposal.</p>
          <ul className="pdoc-items pdoc-items-options">
            {doc.options.map((it, i) => (
              <ItemRow key={i} item={it} doc={doc} variant="option" />
            ))}
          </ul>
        </Section>
      )}

      {/* ------------------------------------------------------------ investment */}
      <Section id="investment" eyebrow="Investment" title="Investment summary" className="pdoc-keep">
        <table className="pdoc-table pdoc-totals">
          <tbody>
            <tr>
              <th scope="row">Equipment{allowances > 0 ? ' (includes allowances)' : ''}</th>
              <td>{formatCents(equipment)}</td>
            </tr>
            {allowances > 0 && (
              <tr className="pdoc-sub">
                <th scope="row">Allowances included above</th>
                <td>{formatCents(allowances)}</td>
              </tr>
            )}
            <tr>
              <th scope="row">Installation & labor</th>
              <td>{formatCents(t.laborCents)}</td>
            </tr>
            {feeRows(t).map((fee, i) => (
              <tr key={i}>
                <th scope="row">{fee.label}</th>
                <td>{formatCents(fee.amountCents)}</td>
              </tr>
            ))}
            <tr className="pdoc-rule">
              <th scope="row">Subtotal</th>
              <td>{formatCents(t.subtotalCents)}</td>
            </tr>
            {t.discountCents > 0 && (
              <tr>
                <th scope="row">Discount ({formatBps(t.discountBps)})</th>
                <td>−{formatCents(t.discountCents)}</td>
              </tr>
            )}
            {t.adjustments.map((a, i) => (
              <tr key={i}>
                <th scope="row">{a.label}</th>
                <td>{a.amountCents < 0 ? `−${formatCents(-a.amountCents)}` : formatCents(a.amountCents)}</td>
              </tr>
            ))}
            {t.equipmentTaxCents > 0 && (
              <tr>
                <th scope="row">Equipment tax ({formatBps(t.equipmentTaxBps)})</th>
                <td>{formatCents(t.equipmentTaxCents)}</td>
              </tr>
            )}
            {t.laborTaxCents > 0 && (
              <tr>
                <th scope="row">Labor tax ({formatBps(t.laborTaxBps)})</th>
                <td>{formatCents(t.laborTaxCents)}</td>
              </tr>
            )}
            <tr className="pdoc-grand">
              <th scope="row">Total investment</th>
              <td>{formatCents(t.totalCents)}</td>
            </tr>
          </tbody>
        </table>
      </Section>

      {hasSchedule && (
        <Section id="payments" eyebrow="Payments" title="Payment schedule" className="pdoc-keep">
          <table className="pdoc-table pdoc-schedule">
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
          </table>
          {paymentSlot && <div className="pdoc-payment-slot">{paymentSlot}</div>}
        </Section>
      )}

      {doc.supportPlans.length > 0 && (
        <Section id="support" eyebrow="After installation" title="Ongoing support options">
          <p className="pdoc-small">{doc.supportPlans.some((sp) => sp.annualCents) ? 'Support' : 'Monthly support'} is billed separately from the one-time investment above and is not included in the total or the payment schedule. Choosing a plan here does not start billing.</p>
          <div className="pdoc-plans">
            {doc.supportPlans.map((sp, i) => (
              <div key={i} className={`pdoc-plan ${sp.selected ? 'is-selected' : ''}`}>
                <div className="pdoc-plan-head">
                  <div className="pdoc-plan-name">{sp.name}</div>
                  <span className={`pdoc-tag ${sp.selected ? 'pdoc-tag-accent' : 'pdoc-tag-muted'}`}>{sp.selected ? sp.clientChoice ? 'Chosen' : 'Recommended selection' : 'Available'}</span>
                </div>
                <div className="pdoc-plan-price">
                  {formatCents(sp.monthlyCents)}
                  <span> / month</span>
                </div>
                {sp.annualCents ? (
                  <div className="pdoc-plan-price pdoc-plan-annual">
                    {formatCents(sp.annualCents)}
                    <span> / year</span>
                  </div>
                ) : null}
                {sp.description && <RichText text={sp.description} />}
                {policyLines(sp.policy).map(line=><p className="pdoc-small" key={line}>{line}</p>)}
                {sp.clientChoice && sp.selected && <p>{recurrence(sp)}</p>}
                {sp.terms && (
                  <div className="pdoc-plan-terms">
                    <div className="pdoc-label">Coverage & terms</div>
                    <RichText text={sp.terms} />
                  </div>
                )}
              </div>
            ))}
          </div>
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

      {(doc.paymentTerms || doc.serviceTerms) && (
        <Section id="terms" eyebrow="Terms" title="Terms & conditions" className="pdoc-terms">
          {doc.paymentTerms && (
            <div>
              <h3>Payment terms</h3>
              <RichText text={doc.paymentTerms} />
            </div>
          )}
          {doc.serviceTerms && (
            <div>
              <h3>Terms of service</h3>
              <RichText text={doc.serviceTerms} />
            </div>
          )}
        </Section>
      )}

      <Section id="next" eyebrow="Next steps" title="Moving forward" className="pdoc-keep">
        <ol className="pdoc-steps">
          <li>Review the scope, equipment and investment in this proposal.</li>
          <li>Send us any questions or changes — we will issue a revised version if needed.</li>
          <li>Let {company.name} know you approve this proposal. We will confirm the schedule and the first payment milestone.</li>
        </ol>
        <div className="pdoc-contact">
          <div>
            <div className="pdoc-label">Questions? Contact</div>
            <div className="pdoc-party-name">{company.name}</div>
          </div>
          <div className="pdoc-contact-lines">
            <ContactLines email={company.email} phone={company.phone} website={company.website} />
          </div>
        </div>
      </Section>

      <footer className="pdoc-foot">
        Proposal {p.number} v{p.version} · {p.title} · Prepared for {client.name} by {company.name}
        {p.expiresOn ? ` · Valid through ${formatDateOnly(p.expiresOn, 'long')}` : ''}
      </footer>
    </article>
  );
}
