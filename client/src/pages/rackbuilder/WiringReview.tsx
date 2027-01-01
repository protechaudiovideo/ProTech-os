import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { LayoutRow } from '@/components/ui/layout-stack';
import type { WiringPlan } from '@shared/rack-wiring';
import type { SignalEdit, Terminal } from '@shared/signal-types';
import { describe } from '@shared/signal-wiring';
import { wiringReview, type SuggestedCable } from '@shared/wiring-review';
import { hasSpeakerFace } from './SpeakerFace';
import { hasTerminalFace } from './TerminalFace';

interface Props {
  wiring: WiringPlan;
  busy?: boolean;
  onOpen: (terminal: Terminal) => void;
  onPanel?: (id: string) => void;
  onApply?: (edit: SignalEdit) => Promise<unknown> | void;
}

export function WiringReview({ wiring, busy, onOpen, onPanel, onApply }: Props) {
  const { suggestions: proposed, groups } = useMemo(() => wiringReview(wiring), [wiring]);
  const suggestions = onApply ? proposed : [];
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const plan = wiring.signals;
  if (!plan?.units.length) return null;
  const units = new Map(expanded ? plan.units.map(u => [u.id, u] as const) : []);
  const panels = new Map(wiring.panels.map(p => [p.sourceKey, p.deviceId]));
  const disabled = busy || pending;
  const save = async ({ terminal, connect }: SuggestedCable) => {
    if (!onApply || disabled) return;
    setPending(true);
    setError('');
    try {
      await onApply({ terminal, connect });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not plan the cable. Refresh the rack and try again.');
    } finally {
      setPending(false);
    }
  };

  return <details data-testid="wiring-review" onToggle={e => setExpanded(e.currentTarget.open)}>
    <DisclosureSummary>
      Equipment review · {suggestions.length
        ? suggestions.length + (suggestions.length === 1 ? ' suggestion' : ' suggestions')
        : plan.units.length + (plan.units.length === 1 ? ' device' : ' devices')}
    </DisclosureSummary>
    {error && <p role="alert" className="text-small text-destructive">{error}</p>}
    {expanded && suggestions.length > 0 && <div className="divide-y">
      {suggestions.map(s => {
        const from = describe(plan, s.terminal);
        const to = describe(plan, s.connect);
        return <div className="space-y-1 py-2" key={JSON.stringify(s.terminal)}>
          <p className="text-control font-semibold">{from} → {to}</p>
          <p className="text-small text-ink-muted">{s.reason}</p>
          <LayoutRow className="justify-between">
            <Button variant="link" size="inline" disabled={disabled} onClick={() => onOpen(s.terminal)}
              aria-label={'View port on ' + from}>View port</Button>
            {onApply && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void save(s)}
              aria-label={'Plan cable from ' + from + ' to ' + to}>Plan cable</Button>}
          </LayoutRow>
        </div>;
      })}
    </div>}
    {expanded && groups.map(group => <details key={group.kind} className="pl-3">
      <DisclosureSummary>{group.title} · {group.items.length}</DisclosureSummary>
      <div className="divide-y">
        {group.items.map(item => {
          const unit = units.get(item.unit)!;
          const panel = panels.get(unit.sourceKey);
          const face = hasSpeakerFace(unit) || hasTerminalFace(unit) || (unit.label === 'Control4 CORE 3' && unit.ports.length > 0);
          const reason = face ? item.reason + ' · Tappable panel' : item.reason;
          const text = <span className="min-w-0 flex-1">
            <span className="block text-control font-medium">{item.name}</span>
            <span className="block text-small text-ink-muted">{reason}</span>
          </span>;
          if (group.kind === 'passive' || (group.kind === 'service' && !(panel && onPanel))) {
            return <div key={item.unit} className="py-1 text-control">{text}</div>;
          }
          return <Button key={item.unit} surface="index-row" disabled={disabled}
            onClick={() => panel && onPanel && group.kind === 'service'
              ? onPanel(panel) : onOpen({ unit: unit.id, port: unit.ports[0]?.id ?? '' })}>
            {text}<ChevronRight aria-hidden className="shrink-0 text-ink-muted"/>
          </Button>;
        })}
      </div>
    </details>)}
  </details>;
}
