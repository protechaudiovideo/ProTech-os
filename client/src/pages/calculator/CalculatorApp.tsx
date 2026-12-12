// One "Speaker & amp calculator" (plan 5.11, DES-001..006): a single page with an Origin | KGEAR switch that runs
// either existing engine unchanged. Origin lives at /calculator/origin/... (its Dashboard, Project builder, Database
// and Analytics), KGEAR at /calculator/kgear. Each engine keeps its own permission (module keys origin and kgear):
// the switch offers only the engines this person can open, and an engine they cannot open is "not found".
// /calculator opens the engine used last (remembered per browser), else the first one they can open.
import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Redirect, useLocation } from 'wouter';
import { useAuth } from '@/hooks/use-auth';
import { PageHeader } from '@/components/page-chrome';
import { cn } from '@/lib/utils';
import { CALCULATOR_ENGINES, ENGINE_LABELS, type CalculatorEngine } from '@/lib/module-nav';
import { NotFoundPage } from '../main';
import KgearCalculator from '../kgear/calculator';

const OriginApp = lazy(() => import('../origin/OriginApp'));

const LAST_ENGINE = 'calculator.engine';
const DESCRIPTIONS: Record<CalculatorEngine, string> = {
  origin: 'Origin Acoustics speakers on the cheapest rack of ProA amplifiers, channel by channel.',
  kgear: 'KGEAR speakers and the minimum number of KGEAR amplifiers for each zone.',
};

function remembered(): CalculatorEngine | null {
  try {
    const v = localStorage.getItem(LAST_ENGINE);
    return v === 'origin' || v === 'kgear' ? v : null;
  } catch {
    return null;
  }
}

function remember(engine: CalculatorEngine) {
  try {
    localStorage.setItem(LAST_ENGINE, engine);
  } catch {
    /* storage unavailable */
  }
}

/** The engines this person can open, in switch order. */
export function useCalculatorEngines(): CalculatorEngine[] {
  const { user } = useAuth();
  return CALCULATOR_ENGINES.filter((e) => (user?.access[e] ?? 'none') !== 'none');
}

export function engineFromPath(location: string): CalculatorEngine | null {
  const m = /^\/calculator\/(origin|kgear)(\/|$)/.exec(location);
  return (m?.[1] as CalculatorEngine | undefined) ?? null;
}

/** The Origin | KGEAR switch (a two-button segmented control; one button when only one engine is open to you). */
export function EngineSwitch({ engine, engines }: { engine: CalculatorEngine; engines: CalculatorEngine[] }) {
  // A job chosen in the address (?job=<id>) carries over to the other engine's builder.
  const job = new URLSearchParams(window.location.search).get('job');
  const href = (e: CalculatorEngine) => (job ? `/calculator/${e}${e === 'origin' ? '/project-builder' : ''}?job=${encodeURIComponent(job)}` : `/calculator/${e}`);
  return (
    <div role="group" aria-label="Calculator" className="inline-flex rounded-md border bg-muted p-0.5" data-testid="switch-engine">
      {engines.map((e) => (
        <Link
          key={e}
          href={href(e)}
          onClick={() => remember(e)}
          aria-current={e === engine ? 'page' : undefined}
          className={cn(
            'rounded-[calc(var(--radius)-4px)] px-3 py-1.5 text-sm font-medium transition-colors',
            e === engine ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
          data-testid={`switch-engine-${e}`}
        >
          {ENGINE_LABELS[e]}
        </Link>
      ))}
    </div>
  );
}

export function CalculatorHeader({ engine, engines }: { engine: CalculatorEngine; engines: CalculatorEngine[] }) {
  return <PageHeader title="Speaker & amp calculator" description={DESCRIPTIONS[engine]} actions={<EngineSwitch engine={engine} engines={engines} />} />;
}

export default function CalculatorApp() {
  const [location] = useLocation();
  const engines = useCalculatorEngines();
  const engine = engineFromPath(location);
  if (!engines.length) return <NotFoundPage />;
  if (!engine) {
    if (location !== '/calculator') return <NotFoundPage />;
    const last = remembered();
    const pick = last && engines.includes(last) ? last : engines[0]!;
    // Opened from a job (?job=<id>): straight to the builder, where the design is saved to that job.
    const builder = pick === 'origin' && new URLSearchParams(window.location.search).has('job') ? '/project-builder' : '';
    return <Redirect to={`/calculator/${pick}${builder}${window.location.search}`} replace />;
  }
  if (!engines.includes(engine)) return <NotFoundPage />;
  remember(engine);
  const header: ReactNode = <CalculatorHeader engine={engine} engines={engines} />;
  return (
    <div data-testid={`calculator-${engine}`}>
      {engine === 'origin' ? (
        <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
          <OriginApp header={header} />
        </Suspense>
      ) : (
        <KgearCalculator header={header} />
      )}
    </div>
  );
}

/** Old addresses (/origin/..., /kgear, /m/origin, /m/kgear) open the same place on the new page, query kept. */
export function calculatorRedirect(location: string): string {
  const search = typeof window === 'undefined' ? '' : window.location.search;
  if (location === '/m/origin') return '/calculator/origin';
  if (location === '/m/kgear') return '/calculator/kgear';
  if (location.startsWith('/kgear')) return `/calculator/kgear${search}`;
  return `${location.replace(/^\/origin/, '/calculator/origin')}${search}`;
}
