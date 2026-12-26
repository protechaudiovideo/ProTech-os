import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { BatteryCharging, Cable, ExternalLink, Gauge, Zap } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { calculatePower, powerSchema, UPS_PROFILES, type PowerInput } from '@shared/network-power';
import { hardwareFor } from '@shared/network-planner';
import type { NetworkPlan } from '@shared/network-types';

type Values = Partial<
  Record<'measured' | 'other' | 'efficiency' | 'factor' | 'volts' | 'target' | 'watts' | 'va' | 'half' | 'full', string>
>;
const format = (x: number | null | undefined, unit: string) =>
  x == null ? '—' : x.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ' + unit;
const show = (n?: string) => (n ? Number(n) : undefined);

export function Power({ plan, stale, visible }: { plan: NetworkPlan; stale: boolean; visible: boolean }) {
  const [ups, setUps] = useState<PowerInput['ups']>(() =>
    plan.nodes.some((n) => !n.dark && hardwareFor(n.sku)?.sku === 'UPS-2U-US') ? 'UPS-2U-US' : 'UPS-Tower-US',
  );
  const [measured, setMeasured] = useState(false);
  const [v, set] = useState<Values>({ efficiency: '90', factor: '0.9', volts: '120' });
  if (!visible) return null;
  const field = (key: keyof Values, label: string, placeholder = '', max?: number) => (
    <label className={fieldLabelClass}>
      {label}
      <Input
        type="number"
        min={key === 'other' ? 0 : 0.01}
        max={max}
        step="any"
        value={v[key] ?? ''}
        placeholder={placeholder}
        onChange={(e) => set({ ...v, [key]: e.target.value })}
      />
    </label>
  );
  const preset = ups === 'custom' ? null : UPS_PROFILES[ups];
  const input = powerSchema.safeParse({
    ups,
    custom: preset
      ? undefined
      : { watts: show(v.watts), va: show(v.va), halfMinutes: show(v.half), fullMinutes: show(v.full) },
    measuredWatts: measured ? Number(v.measured || 0) : undefined,
    otherWatts: measured ? undefined : show(v.other),
    poeEfficiency: measured ? undefined : show(v.efficiency),
    powerFactor: show(v.factor),
    volts: preset ? 120 : Number(v.volts || 0),
    targetMinutes: show(v.target),
  });
  const blocked = stale && !measured;
  const summary = input.success && !blocked ? calculatePower(plan, input.data) : null;
  const customInvalid = ups === 'custom' && (!v.watts || !v.va || !v.half || !v.full);
  const message = blocked
    ? 'The network map changed. Recheck the wiring or use a measured load.'
    : customInvalid
      ? 'Enter manufacturer W, VA and both runtime points.'
      : measured && !v.measured
        ? 'Enter the total watts on the battery-backed outlets.'
        : 'Check positive numbers, power factor up to 1, efficiency up to 100% and UPS ratings.';
  const model = summary?.profile ?? preset;
  return (
    <section className="np-list np-power">
      <div className="np-power-head">
        <h3>
          <Zap size={16} />
          Rack load & UPS runtime
        </h3>
        <p>Private preview · Power inputs reset when you close the planner. Only include loads backed by this UPS.</p>
      </div>
      <div className="np-power-grid">
        <div className="np-form">
          <h3>
            <Cable size={16} />
            Connected load
          </h3>
          <label className={fieldLabelClass}>
            Load source
            <ChoiceField value={measured ? 'measured' : 'plan'} onChange={(e) => setMeasured(e.target.value === 'measured')}>
              <option value="plan">Network plan + other loads</option>
              <option value="measured">Measured UPS output</option>
            </ChoiceField>
          </label>
          {measured ? (
            <>
              {field('measured', 'Total measured watts', 'e.g. 350')}
              <small>This reading replaces the whole plan, including PoE.</small>
            </>
          ) : (
            <>
              <div className="np-pair">
                {field('other', 'Other AC watts', 'Include amps')}
                {field('efficiency', 'PoE efficiency (%)', '', 100)}
              </div>
              <small>
                Include other AC equipment, external supplies and items marked manual. Use a measured total for separate
                racks or circuits. PoE efficiency includes conversion and cable losses.
              </small>
              {summary?.sources.map((s) => (
                <div key={s.id} className="np-power-row">
                  <div>
                    <a href={s.source} target="_blank" rel="noreferrer">
                      {s.name} <ExternalLink size={11} />
                    </a>
                    {!!s.poeWatts && <small>+ {format(s.poeWatts, 'W')} PoE output</small>}
                  </div>
                  <b>{s.chassisWatts == null ? 'Manual' : format(s.chassisWatts, 'W')}</b>
                </div>
              ))}
              {!!summary?.manual.length && <p>Manual · {summary.manual.join(', ')}</p>}
              {summary && (
                <div className="np-power-row">
                  <span>PoE including losses</span>
                  <b>{format(summary.poeAcWatts, 'W')}</b>
                </div>
              )}
              <small>
                Includes all mapped AC sources. Each downstream branch counts once at its AC source. Confirm every rack
                item and allow for peak demand.
              </small>
            </>
          )}
        </div>
        <div className="np-form">
          <h3>
            <BatteryCharging size={16} />
            Battery backup
          </h3>
          <label className={fieldLabelClass}>
            UPS model
            <ChoiceField value={ups} onChange={(e) => setUps(e.target.value as PowerInput['ups'])}>
              {Object.entries(UPS_PROFILES).map(([k, m]) => (
                <option key={k} value={k}>
                  {m.name}
                </option>
              ))}
              <option value="custom">Other UPS · enter ratings</option>
            </ChoiceField>
          </label>
          {preset ? (
            <p>
              <a href={preset.source} target="_blank" rel="noreferrer">
                Manufacturer data <ExternalLink size={11} />
              </a>{' '}
              · {preset.watts} W / {preset.va} VA at 120 V
            </p>
          ) : (
            <>
              <div className="np-pair">
                {field('watts', 'Rated watts')}
                {field('va', 'Rated VA')}
              </div>
              <div className="np-pair">
                {field('half', 'Half-load min')}
                {field('full', 'Full-load min')}
              </div>
              {field('volts', 'Output volts', '', 600)}
            </>
          )}
          <div className="np-pair">
            {field('factor', 'Power factor', '0.01 to 1', 1)}
            {field('target', 'Target minutes', 'Optional')}
          </div>
          <small>
            Confirm the assumed values with measurements. Runtime is interpolated between published half and full loads
            on a fresh, charged battery.
          </small>
          {model && (
            <div className="np-power-ref">
              <b>Runtime references</b>
              <div className="np-power-row">
                <span>Half load · {model.watts / 2} W</span>
                <b>{model.halfMinutes} min</b>
              </div>
              <div className="np-power-row">
                <span>Full load · {model.watts} W</span>
                <b>{model.fullMinutes} min</b>
              </div>
            </div>
          )}
        </div>
        <div className="np-form np-power-result" aria-live="polite">
          <h3>
            <Gauge size={16} />
            UPS output
          </h3>
          <div>
            <small>Estimated backup time</small>
            <strong>{format(summary?.runtimeMinutes, 'min')}</strong>
          </div>
          <div className="np-power-row">
            <span>Load</span>
            <b>{format(summary?.watts, 'W')}</b>
          </div>
          <div className="np-power-row">
            <span>Apparent power</span>
            <b>{format(summary?.va, 'VA')}</b>
          </div>
          <div className="np-power-row">
            <span>Current</span>
            <b>{format(summary?.amps, 'A')}</b>
          </div>
          {summary?.wattsRemaining != null && (
            <div className="np-power-row">
              <span>Remaining</span>
              <b>
                {format(summary.wattsRemaining, 'W')} / {format(summary.vaRemaining, 'VA')}
              </b>
            </div>
          )}
          {(summary?.reasons ?? [message]).map((text) => (
            <p className={summary?.status === 'overload' ? 'np-fail' : 'np-review'} key={text}>
              {text}
            </p>
          ))}
          <small>
            Check startup loads, battery age and changing demand. Test backup time on site. Output current excludes UPS
            losses and charging.
          </small>
        </div>
      </div>
    </section>
  );
}
