import { AppOpening, loadApp } from '@/shell/AppOpening';
// One "Speaker & amp calculator" (plan 5.11, DES-001..006): a single page with an Origin | KGEAR switch that runs
// either existing engine unchanged. Origin lives at /calculator/origin/... (its Dashboard, Project builder, Database),
// KGEAR at /calculator/kgear. Each engine keeps its own permission (module keys origin and kgear):
// the switch offers only the engines this person can open, and an engine they cannot open is "not found".
// /calculator opens the engine used last (remembered per browser), else the first one they can open.
import { Suspense, type ReactNode } from 'react';
import { Redirect, useLocation, useSearch } from 'wouter';
import { useAuth } from '@/hooks/use-auth';
import { ModuleTabs, PageHeader } from '@/components/page-chrome';
import { Database, Home, LayoutDashboard, Speaker } from 'lucide-react';
import { useOriginAccess } from '../origin/lib/access';
import { originPath } from '../origin/lib/paths';
import { CALCULATOR_ENGINES, type CalculatorEngine } from '@/lib/module-nav';
import { NotFoundPage } from '../main';
import KgearCalculator from '../kgear/calculator';

const OriginApp = loadApp(() => import('../origin/OriginApp'));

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

/** Keep the current job when crossing between builders. The same section menu
 * covers both engines and the Origin pages permitted for this user. */
export function CalculatorHeader({ engine, engines }: { engine: CalculatorEngine; engines: CalculatorEngine[] }) {
  const [location] = useLocation();
  const { canManage } = useOriginAccess();
  const job = new URLSearchParams(useSearch()).get('job');
  const suffix = job ? '?job=' + encodeURIComponent(job) : '';
  const builder = originPath('project-builder');
  const origin = engines.includes('origin');
  const title = engine === 'kgear' ? 'KGEAR' : location === builder ? 'Project builder' :
    location === originPath('database') ? 'Origin database' : 'Origin';
  const description = location === builder ? 'Calculate how many speakers fit on each ProA amplifier at RMS power.' :
    location === originPath('database') ? 'Manage Origin speakers and amplifiers.' : DESCRIPTIONS[engine];
  return <>
    <ModuleTabs label="Calculator sections" tabs={[
      { href: originPath(), label: 'Origin', icon: Home, testId: 'link-origin-dashboard', hidden: !origin, active: 'exact' },
      { href: builder + suffix, label: 'Project builder', icon: LayoutDashboard, testId: 'link-origin-project-builder', hidden: !origin, active: location === builder },
      { href: originPath('database'), label: 'Origin database', icon: Database, testId: 'link-origin-database', hidden: !canManage },
      { href: '/calculator/kgear' + suffix, label: 'KGEAR', icon: Speaker, testId: 'switch-engine-kgear', hidden: !engines.includes('kgear'), active: engine === 'kgear' },
    ]} />
    <PageHeader title={title} description={description} />
  </>;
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
        <Suspense fallback={<AppOpening />}>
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
