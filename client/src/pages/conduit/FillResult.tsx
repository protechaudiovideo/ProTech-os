import { useState } from 'react';
import { StatusBadge, toneText } from '@/components/ds/status-badge';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Switch } from '@/components/ui/switch';
import { type calculate, type Run } from '@shared/conduit/engine';
import { conduits } from '@shared/conduit/profiles';

type Result = ReturnType<typeof calculate>;
const tone = { comfortable: 'ok', tight: 'warn', over: 'danger' } as const;
const wording = { comfortable: 'Comfortable', tight: 'Tight', over: 'Over 40%' };
export const inches = (size: string) => size === 'custom' ? 'Custom' : size + '″';
const percent = (fill: number) => Number(fill.toFixed(1)).toLocaleString() + '%';

export function FillResult({ run, result, edit }: {
  run: Run; result: Result; edit?: (change: Partial<Run>) => void;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const { status, fill, recommended, target, comparisons, details } = result;
  const family = conduits.find(c => c.id === run.type);
  const distinct = [...new Map(result.remaining.map((c, i) => [c.name + '|' + details[i].odMm, c])).values()];
  const remaining = distinct.filter(c => c.qty > 0);
  const populated = details.length > 0;
  const count = details.reduce((total, c) => total + c.qty, 0);
  const label = !populated ? 'Empty' : wording[status];
  const color = populated ? tone[status] : 'neutral';
  const showSize = family && recommended && recommended !== run.size;

  return <LayoutStack space="related" className="[overflow-wrap:anywhere]">
    <LayoutRow space="group" wrap={false} aria-live="polite">
      <div className="relative size-24 shrink-0">
        <svg viewBox="0 0 100 100" aria-hidden className="size-full">
          <circle cx="50" cy="50" r="43" fill="none" strokeWidth="9" stroke="currentColor" className="text-line" />
          <circle cx="50" cy="50" r="43" fill="none" strokeWidth="9" stroke="currentColor" pathLength="100"
            strokeDasharray={Math.min(fill, 100) + ' 100'} transform="rotate(-90 50 50)" className={toneText[color]} />
          <path d="M 50 0 V 14" stroke="currentColor" strokeWidth="2" transform={'rotate(' + target * 3.6 + ' 50 50)'} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <strong data-testid="conduit-fill" className="text-title tabular-nums">{fill >= 1000 ? '999%+' : percent(fill)}</strong>
          <span className="text-small text-ink-muted">Fill</span>
        </div>
      </div>
      <LayoutStack space="tight">
        <LayoutRow>
          <StatusBadge tone={color} testId="conduit-status">{label}</StatusBadge>
          <span className="text-small text-ink-muted">{target}% target</span>
        </LayoutRow>
        <div className="text-body font-semibold" data-testid="conduit-recommendation">
          {!populated ? 'Add cables to check fit' : !family
            ? status === 'comfortable' ? 'Within target' : 'Use a larger bore'
            : recommended ? <>Recommended <span className="whitespace-nowrap">{inches(recommended)}</span></> : 'Try a larger type or split the run'}
        </div>
        {showSize && edit && <Button size="inline" variant="link" className="self-start"
          onClick={() => edit({ size: recommended })}>Use {inches(recommended)} {family.name}</Button>}
        {!showSize && <span className="text-small text-ink-muted">{count} {count === 1 ? 'cable' : 'cables'} · {Number(result.idMm.toFixed(3))} mm inside</span>}
      </LayoutStack>
    </LayoutRow>
    {populated && <p className="text-body" data-testid="conduit-capacity">
      {distinct.length === 1
        ? <><strong>{distinct[0].maxAlone.toLocaleString()} {distinct[0].name}</strong> fit at {target}%{remaining.length ? ' · room for ' + remaining[0].qty.toLocaleString() + ' more' : ''}.</>
        : remaining.length ? <>Room for <strong>{remaining[0].qty} more {remaining[0].name}</strong>
        {remaining.length > 1 && <> or <strong>{remaining[1].qty} more {remaining[1].name}</strong></>}.</>
        : 'No more of these cables at ' + target + '%.'}
    </p>}
    <LayoutRow className="justify-between" wrap={false}>
      <label htmlFor="conduit-expansion" className="text-body">Leave room for later <span className="text-ink-muted">· 25%</span></label>
      <Switch id="conduit-expansion" disabled={!edit} checked={run.expansion} onCheckedChange={expansion => edit?.({ expansion })} />
    </LayoutRow>
    <details onToggle={e => setShowDetails(e.currentTarget.open)}>
      <DisclosureSummary>{family ? 'Compare sizes & dimensions' : 'Check dimensions'}</DisclosureSummary>
      {showDetails && <LayoutStack space="related" className="text-small">
        {family && <div className="divide-y divide-line">
          {comparisons.map(c => <LayoutRow key={c.size} className="justify-between py-1">
            {c.size === run.size || !edit ? <span className="font-semibold">{inches(c.size)}{c.size === run.size && ' · Current'}</span>
              : <Button size="inline" variant="link" onClick={() => edit({ size: c.size })}>Use {inches(c.size)}</Button>}
            <span className="text-ink-muted">{Number(c.idMm.toFixed(3))} mm</span>
            <span className={toneText[tone[c.status]]}>{percent(c.fill)}{populated && ' · ' + wording[c.status]}</span>
          </LayoutRow>)}
        </div>}
        {family && <p className="text-ink-muted">{family.source}</p>}
        {remaining.length > 2 && <p>Other alternatives at {target}% fill · {remaining.slice(2).map(c => c.qty + ' more ' + c.name).join(' or ')}</p>}
        <p className="text-ink-muted">Based on jacket area. Check actual dimensions, connector clearance and local requirements before installation.</p>
      </LayoutStack>}
    </details>
    {result.estimated && <p className="text-small text-warn">Includes estimated dimensions. Verify before ordering.</p>}
  </LayoutStack>;
}
