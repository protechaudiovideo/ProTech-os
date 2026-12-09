import { useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, RotateCcw } from 'lucide-react';
import type { RackValidationResult } from '@/pages/rackbuilder/api';
import { cn } from '@/lib/utils';

export type ValidationState =
  | { status: 'idle' }
  | { status: 'pending'; last?: RackValidationResult }
  | { status: 'error'; message: string; last?: RackValidationResult }
  | { status: 'done'; result: RackValidationResult };

interface Props {
  className?: string;
  defaultOpen?: boolean;
  state: ValidationState;
  excluded: { id: string; name: string; source: 'sample' | 'missing' }[];
  onRetry: () => void;
  onSelect: (ids: string[]) => void;
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function ValidationDock({ state, excluded, onRetry, onSelect, className, defaultOpen = true }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const result = state.status === 'done' ? state.result : state.status !== 'idle' ? state.last : undefined;
  const errors = result?.findings.filter((f) => f.severity === 'error') ?? [];
  const warnings = result?.findings.filter((f) => f.severity === 'warning') ?? [];
  const t = result?.totals;

  return (
    <div className={cn("absolute bottom-3 left-3 right-3 md:right-auto md:w-[380px] z-20 rounded-lg border bg-card/95 backdrop-blur shadow-md text-[12px]", className)} data-testid="panel-validation">
      <button onClick={() => setOpen((x) => !x)} className="w-full flex items-center gap-2 px-3 h-9 max-md:h-11 text-left min-w-0" data-testid="button-toggle-validation">
        {state.status === 'pending' ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
          : state.status === 'error' ? <AlertOctagon className="h-3.5 w-3.5 text-destructive" />
          : errors.length ? <AlertOctagon className="h-3.5 w-3.5 text-destructive" />
          : warnings.length ? <AlertTriangle className="h-3.5 w-3.5 text-[hsl(var(--warn))]" />
          : <CheckCircle2 className="h-3.5 w-3.5 text-[hsl(var(--ok))]" />}
        <span className="font-semibold">Server check</span>
        <span className="text-muted-foreground truncate" data-testid="status-validation">
          {state.status === 'idle' ? 'Waiting for library'
            : state.status === 'pending' ? 'Checking layout'
            : state.status === 'error' ? 'Check failed'
            : errors.length || warnings.length ? `${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`
            : 'No issues found'}
        </span>
        <span className="ml-auto text-muted-foreground">{open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}</span>
      </button>
      {open && (
        <div className="border-t px-3 py-2.5 space-y-2.5 max-h-[38dvh] overflow-y-auto">
          {state.status === 'error' && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-destructive" role="alert">
              <span className="flex-1">{state.message}. Local collision checks still apply.</span>
              <button onClick={onRetry} className="h-6 px-1.5 rounded inline-flex items-center gap-1 hover:bg-destructive/15 font-medium" data-testid="button-retry-validation"><RotateCcw className="h-3 w-3" /> Retry</button>
            </div>
          )}
          {t && (
            <dl className="grid grid-cols-3 gap-1.5" data-testid="text-validation-totals">
              <Tot k="Power" v={`${fmt(t.knownWatts)}W`} unk={t.unknownWatts} />
              <Tot k="Heat" v={`${fmt(t.knownBtu)} BTU/h`} unk={t.unknownWatts} />
              <Tot k="Weight" v={`${fmt(t.knownWeightLb)} lb`} unk={t.unknownWeight} />
            </dl>
          )}
          {[...errors, ...warnings].map((f, i) => (
            <button
              key={`${f.code}-${i}`}
              onClick={() => f.placementIds.length && onSelect(f.placementIds)}
              className={cn('w-full text-left flex items-start gap-2 rounded-md px-2 py-1.5 border', f.severity === 'error' ? 'border-destructive/35 bg-destructive/[.06]' : 'border-[hsl(var(--warn)/.45)] bg-[hsl(var(--warn)/.08)]')}
              data-testid={`finding-${f.code}-${i}`}
            >
              {f.severity === 'error' ? <AlertOctagon className="h-3.5 w-3.5 mt-[1px] shrink-0 text-destructive" /> : <AlertTriangle className="h-3.5 w-3.5 mt-[1px] shrink-0 text-[hsl(var(--warn))]" />}
              <span className="flex-1 leading-snug">{f.message}</span>
              <span className="font-mono text-[9.5px] text-muted-foreground uppercase">{f.code}</span>
            </button>
          ))}
          {excluded.length > 0 && (
            <div className="rounded-md border border-dashed px-2 py-1.5 text-muted-foreground leading-snug" data-testid="text-validation-excluded">
              <b className="text-foreground font-semibold">{excluded.length} item{excluded.length === 1 ? '' : 's'} not checked by the server:</b>{' '}
              {excluded.slice(0, 4).map((x) => x.name).join(', ')}{excluded.length > 4 ? ` and ${excluded.length - 4} more` : ''}.
              {' '}These have no matching ProTech library ID ({excluded.some((x) => x.source === 'sample') ? 'legacy sample items' : 'archived or removed records'}), so power, weight and depth are unknown.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Tot({ k, v, unk }: { k: string; v: string; unk: number }) {
  return (
    <div className="rounded-md bg-muted px-2 py-1.5">
      <dt className="text-[9.5px] uppercase tracking-wider text-muted-foreground">{k}</dt>
      <dd className="font-mono tnum text-[12px]">{v}</dd>
      {unk > 0 && <dd className="text-[10.5px] text-[hsl(var(--warn))]">+{unk} unknown</dd>}
    </div>
  );
}
