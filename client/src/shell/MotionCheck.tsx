import { useLayoutEffect, useState } from 'react';
import { useSearchParams } from 'wouter';
import { enableIosPilot } from '@/components/ds/motion';

const modes = [
  { mode: 'slow', label: '¼ speed', percent: 25 },
  { mode: '35', label: '35%', percent: 35 },
  { mode: 'ios', label: 'iOS feel' },
  { mode: 'normal', label: 'Normal', percent: 100 },
] as const;

const instructions: Record<string, string> = {
  '/inventory': 'Tap the funnel next to Locations, then close Filters.',
  '/sign/contacts': 'Open Add contact, then tap Cancel.',
  '/protrack': 'Switch between grid and list to replay the fade.',
};

// Accessible only via a comparison link on the demo or local test server.
// Never persist the speed, reload a draft or send measurements off-device.
export function MotionCheck({ path }: { path: string }) {
  const [params, update] = useSearchParams();
  const mode = params.get('motion');
  const hint = instructions[path];
  const selected = modes.find(speed => speed.mode === mode);
  if (!hint || !selected) return null;
  if (!['protech-os-demo.vercel.app', 'localhost', '127.0.0.1'].includes(window.location.hostname)) return null;
  function choose(speed?: string) {
    const next = new URLSearchParams(params);
    if (speed) next.set('motion', speed);
    else next.delete('motion');
    update(next, { replace: true });
  }
  return <Comparison key={path} selected={selected} hint={hint} choose={choose} />;
}

function Comparison({ selected, hint, choose }: {
  selected: typeof modes[number];
  hint: string;
  choose: (speed?: string) => void;
}) {
  const [preference] = useState(() => matchMedia('(prefers-reduced-motion: reduce)'));
  const [reduced, setReduced] = useState(preference.matches);
  const [message, setMessage] = useState('');

  useLayoutEffect(() => {
    const root = document.documentElement;
    // Portaled surfaces and the drawer's JS settle timer use the same multiplier.
    const disableIos = !reduced && selected.mode === 'ios' ? enableIosPilot(root) : undefined;
    if (!reduced && selected.mode !== 'ios') root.style.setProperty('--pt-duration-scale', String(100 / selected.percent));
    setMessage('');
    const changed = () => { setReduced(preference.matches); setMessage(''); };
    // Only count an actual completed entrance. Configured CSS durations alone
    // can't tell us whether the browser played anything.
    const finished = (event: TransitionEvent | AnimationEvent) => {
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      const ms = Math.round(event.elapsedTime * 1000);
      if (!ms) return;
      if ('animationName' in event) {
        if (event.animationName === 'pt-results-in') setMessage(`Packages faded in · ${ms} ms`);
        return;
      }
      if (event.propertyName !== 'transform' || el.dataset.state !== 'open') return;
      if (el.matches('[data-pt-side]')) setMessage(`Filters opened · ${ms} ms`);
      if (el.matches('.pt-motion-center')) setMessage(`Contact opened · ${ms} ms`);
      if (el.matches('[data-apps-panel-root] [role="dialog"]')) setMessage(`Apps opened · ${ms} ms`);
    };
    preference.addEventListener('change', changed);
    document.addEventListener('transitionend', finished);
    document.addEventListener('animationend', finished);
    return () => {
      disableIos?.();
      root.style.removeProperty('--pt-duration-scale');
      preference.removeEventListener('change', changed);
      document.removeEventListener('transitionend', finished);
      document.removeEventListener('animationend', finished);
    };
  }, [preference, reduced, selected]);

  return (
    <section aria-label="Motion pilot" data-testid="motion-check" className="mb-6 rounded-2xl border border-line bg-surface px-3 pb-3 pt-1 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong>Motion pilot</strong>
        {!reduced && <div className="flex rounded-xl bg-surface-sunk p-0.5 max-[480px]:order-last max-[480px]:w-full">
          {modes.map(speed => (
            <button key={speed.mode} type="button" aria-pressed={selected === speed}
              onClick={() => choose(speed.mode)} className="min-h-10 min-w-11 flex-auto whitespace-nowrap rounded-[10px] px-1.5 sm:px-2 font-medium aria-pressed:bg-surface aria-pressed:text-primary">
              {speed.label}
            </button>
          ))}
        </div>}
        <button type="button" className="min-h-11 font-medium text-primary" onClick={() => choose()}>Done</button>
      </div>
      <p role="status" className="mt-1 text-ink-muted">{reduced ? 'Reduce Motion is on. The pilot respects this setting.' : message || hint}</p>
    </section>
  );
}
