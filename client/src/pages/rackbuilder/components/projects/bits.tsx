import type { ReactNode } from 'react';
import type { DeviceSnapshot, ProjectStatus, SummaryTotals } from '@/pages/rackbuilder/api';
import { getModel, snapModel } from '@/pages/rackbuilder/lib/rack/library';
import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';
import { STATUS_LABEL, fmtNum, type PoeBudget } from '@/pages/rackbuilder/lib/projects/adapters';
import { cn } from '@/lib/utils';

const STATUS_TONE: Record<ProjectStatus, string> = {
  preliminary: 'border-border bg-muted text-muted-foreground',
  design: 'border-primary/40 bg-accent text-accent-foreground',
  approved: 'border-[hsl(var(--ok)/.5)] bg-[hsl(var(--ok)/.12)] text-[hsl(152_58%_26%)] dark:text-[hsl(152_50%_62%)]',
  'as-built': 'border-[hsl(var(--warn)/.55)] bg-[hsl(var(--warn)/.12)] text-[hsl(32_80%_30%)] dark:text-[hsl(38_90%_62%)]',
};

export function StatusBadge({ status, className }: { status: ProjectStatus; className?: string }) {
  return (
    <span className={cn('inline-flex items-center h-5 px-1.5 rounded border text-[10.5px] font-semibold uppercase tracking-wider', STATUS_TONE[status], className)} data-testid={`status-project-${status}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Tag({ children, tone = 'muted', title }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'bad' | 'primary'; title?: string }) {
  const t = {
    muted: 'border-border text-muted-foreground',
    ok: 'border-[hsl(var(--ok)/.5)] text-[hsl(var(--ok))] bg-[hsl(var(--ok)/.08)]',
    warn: 'border-[hsl(var(--warn)/.6)] text-[hsl(32_80%_34%)] dark:text-[hsl(38_90%_62%)] bg-[hsl(var(--warn)/.1)]',
    bad: 'border-destructive/50 text-destructive bg-destructive/10',
    primary: 'border-primary/40 text-primary bg-accent',
  }[tone];
  return <span title={title} className={cn('inline-flex items-center gap-1 h-5 px-1.5 rounded border text-[10.5px] font-medium whitespace-nowrap', t)}>{children}</span>;
}

function Metric({ label, value, unit, unknown, unknownNoun, extra }: { label: string; value: number | null; unit: string; unknown: number; unknownNoun: string; extra?: ReactNode }) {
  return (
    <div className="min-w-0 px-2.5 py-2 border-r last:border-r-0">
      <div className="text-[10.5px] uppercase tracking-[0.12em] text-muted-foreground font-semibold">{label}</div>
      <div className="mt-0.5 font-mono tnum text-[13px] font-medium">
        {value == null ? <span className="text-muted-foreground">unknown</span> : <>{fmtNum(value)}<span className="text-muted-foreground text-[11px] ml-0.5">{unit}</span></>}
        {extra}
      </div>
      <div className={cn('text-[10.5px] leading-tight', unknown ? 'text-[hsl(32_80%_36%)] dark:text-[hsl(38_90%_62%)]' : 'text-muted-foreground')}>
        {unknown ? `+${unknown} ${unknownNoun} unknown` : 'all specs known'}
      </div>
    </div>
  );
}

/** Known totals with explicit unknown counts. Unknown specs are never counted as zero. */
export function TotalsGrid({ totals, poe, capacityU, className }: { totals: SummaryTotals; poe?: PoeBudget; capacityU?: number; className?: string }) {
  const onlyUnknown = (known: number, unknown: number) => (known === 0 && unknown > 0 ? null : known);
  return (
    <div className={cn('grid grid-cols-3 md:grid-cols-6 rounded-md border bg-card overflow-hidden', className)} data-testid="grid-totals">
      <Metric label="Rack units" value={onlyUnknown(totals.knownRu, totals.unknownRu)} unit="U" unknown={totals.unknownRu} unknownNoun="items" extra={capacityU != null ? <span className="text-muted-foreground text-[11px]"> / {capacityU}U</span> : undefined} />
      <Metric label="Power" value={onlyUnknown(totals.knownWatts, totals.unknownWatts)} unit="W" unknown={totals.unknownWatts} unknownNoun="items" />
      <Metric label="Heat" value={onlyUnknown(totals.knownBtu, totals.unknownBtu)} unit="BTU/h" unknown={totals.unknownBtu} unknownNoun="items" />
      <Metric label="Weight" value={onlyUnknown(totals.knownWeightLb, totals.unknownWeight)} unit="lb" unknown={totals.unknownWeight} unknownNoun="items" />
      <Metric label="PoE used" value={onlyUnknown(totals.knownPoeDrawW, totals.unknownPoeDraw)} unit="W" unknown={totals.unknownPoeDraw} unknownNoun="items" />
      {poe ? (
        <Metric label="PoE budget" value={poe.known === 0 && poe.unknownSources > 0 ? null : poe.known} unit="W" unknown={poe.unknownSources} unknownNoun="PoE-capable devices" />
      ) : (
        <div className="px-2.5 py-2"><div className="text-[10.5px] uppercase tracking-[0.12em] text-muted-foreground font-semibold">PoE budget</div><div className="text-[11px] text-muted-foreground mt-1">not reported</div></div>
      )}
    </div>
  );
}

/** Compact read-only rack elevation. */
export function RackMini({ doc, uPx = 7, width = 132, className, snapshots }: { doc: RackDoc; uPx?: number; width?: number; className?: string; snapshots?: DeviceSnapshot[] }) {
  // Resolve from this rack version's own captured snapshots first; never from another rack's registration.
  const own = new Map((snapshots ?? []).filter((s) => !s.missing).map((s) => [s.id, { m: snapModel(s), archived: s.archived }]));
  const resolve = (id: string) => {
    const o = own.get(id);
    if (o) return { m: o.m, off: o.archived };
    const m = getModel(id);
    return { m, off: !m || m.source !== 'db' || !!snapshots };
  };
  const h = doc.rack.heightU * uPx;
  return (
    <div className={cn('rounded-[3px] bg-[hsl(var(--rack-frame))] p-[5px] shadow-sm', className)} style={{ width: width + 10 }} aria-label={`${doc.rack.name}, ${doc.rack.heightU}U elevation`}>
      <div className="relative bg-[hsl(var(--mount))] overflow-hidden" style={{ height: h, width }}>
        {Array.from({ length: doc.rack.heightU }, (_, i) => (
          <div key={i} className="absolute left-0 right-0 border-t border-white/[.04]" style={{ top: i * uPx }} />
        ))}
        {doc.devices.map((d) => {
          const { m, off } = resolve(d.modelId);
          const ru = m?.ru ?? 1;
          const top = (doc.rack.heightU - (d.uBottom + ru - 1)) * uPx;
          return (
            <div
              key={d.id}
              title={`${d.name} · U${d.uBottom}${off ? ' · not a current library record' : ''}`}
              className={cn('absolute left-[3px] right-[3px] rounded-[1.5px] border', off ? 'border-dashed border-[hsl(var(--warn))]' : 'border-black/30')}
              style={{ top: top + 0.5, height: ru * uPx - 1, background: `hsl(var(--cat-${m?.category ?? 'accessories'}) / ${off ? 0.35 : 0.85})` }}
            />
          );
        })}
      </div>
    </div>
  );
}

export function Field({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string }) {
  return (
    <label className="block">
      <span className="text-[11.5px] font-medium">{label}</span>
      <div className="mt-1">{children}</div>
      {error ? <span className="text-[11px] text-destructive">{error}</span> : hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export const inputCls = 'w-full h-8 rounded-[8px] border border-input bg-card px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-ring/40';

export function SkeletonRows({ n = 4 }: { n?: number }) {
  return (
    <div className="space-y-2" aria-busy="true">
      {Array.from({ length: n }, (_, i) => <div key={i} className="h-14 rounded-md bg-muted skeleton-shimmer" />)}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-[13px]" role="alert">
      <p className="font-medium text-destructive">{message}</p>
      {onRetry && <button onClick={onRetry} className="mt-2 h-7 px-2.5 rounded-md border text-[12px] hover:bg-muted" data-testid="button-retry">Retry</button>}
    </div>
  );
}
