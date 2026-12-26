import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import type { PendingProduct } from '@shared/estimating';
import type { QuoteLine } from '@shared/proposals/schemas';
import { formatCents } from '@shared/proposals/money';
import { LIMITS } from '@shared/proposals/constants';
import { lineFromProduct } from '../../lib/quoteView';
import { Badge, Button, ConfirmDialog } from '../ui';
import { ProductPicker } from './ProductPicker';
import './quote.css';

type Editor = {
  lines: QuoteLine[];
  resolve: (item: PendingProduct, line?: QuoteLine) => void;
};

const statusLabels = { needs_price: 'Needs price', needs_match: 'Needs match', needs_review: 'Needs review' };

/** Internal only. Research is never a selling price. An explicit match adds a normal catalog line. */
export function PendingProducts({ items, editor, review = false }: { items?: PendingProduct[]; editor?: Editor; review?: boolean }) {
  const [expanded, setExpanded] = useState(review);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!review) return;
    toggle.current?.focus({ preventScroll: true });
    toggle.current?.scrollIntoView({ block: 'center' });
  }, [review]);
  const [matching, setMatching] = useState<PendingProduct>();
  const [removing, setRemoving] = useState<PendingProduct>();
  if (!items?.length) return null;
  const full = !!editor && editor.lines.length >= LIMITS.quoteLines;
  return (
    <section className="pending-products" aria-label="Pending products">
      <Button ref={toggle} size="s" inset="tight" variant="ghost" className="pending-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        <Badge tone="signal">{items.length} pending {items.length === 1 ? 'product' : 'products'}</Badge>
        <span className="xs muted">Excluded from total</span>
      </Button>
      {expanded && <>
        {editor && <p className="xs muted">{full ? 'Remove a proposal line to make room for a match.' : 'Match each item to a priced catalog product or remove it before presenting.'}</p>}
        <ul>
          {items.map(item => (
            <li key={JSON.stringify([item.query, item.room])}>
              <div className="grow">
                <div className="small">
                  {item.quantity && <span className="muted">{item.quantity}× </span>}
                  <strong>{item.name}</strong>
                </div>
                <div className="xs muted">
                  {[item.room, item.manufacturer, item.sku, statusLabels[item.status]].filter(Boolean).join(' · ')}
                  {!!item.referencePriceCents && <> · <span className="pending-reference">Reference {formatCents(item.referencePriceCents)}</span></>}
                  {item.sourceUrl?.startsWith('https://') && <> · <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">Source</a></>}
                  {editor && <> · <Link to={item.productId ? '/catalog?focus=' + encodeURIComponent(item.productId) : '/catalog?q=' + encodeURIComponent(item.sku || item.query)}
                    target="_blank" rel="noopener noreferrer">{item.productId ? 'Edit price' : 'Open catalog'}</Link></>}
                </div>
                {item.evidence && <div className="xs muted">{item.evidence}</div>}
              </div>
              {editor && <>
                <Button size="s" disabled={full} onClick={() => setMatching(item)}>Match</Button>
                <Button size="s" variant="ghost" iconOnly icon={<Trash2 aria-hidden />} aria-label={'Remove ' + item.name} onClick={() => setRemoving(item)} />
              </>}
            </li>
          ))}
        </ul>
      </>}
      {matching && editor && items.includes(matching) && (
        <ProductPicker open pending={matching} title={'Match ' + matching.name} defaultLocation={matching.room}
          locations={[...new Set(editor.lines.map(l => l.location).filter(Boolean))]}
          onOpenChange={open => { if (!open) setMatching(undefined); }}
          onPick={([product], room, quantity) => editor.resolve(matching, { ...lineFromProduct(product, room), quantity: quantity ?? 1 })} />
      )}
      {removing && editor && items.includes(removing) && (
        <ConfirmDialog open title="Remove pending product?" danger confirmLabel="Remove"
          body={<>Remove <strong>{removing.name}</strong> from this proposal? This leaves the catalog unchanged.</>}
          onOpenChange={open => { if (!open) setRemoving(undefined); }}
          onConfirm={() => editor.resolve(removing)} />
      )}
    </section>
  );
}
