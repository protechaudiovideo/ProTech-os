import { Button } from '@/components/ui/button';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import type { Adjustment, combineSheets } from './homeArea';

const scales = [[4.5, '1/16'], [6.75, '3/32'], [9, '1/8'], [13.5, '3/16'], [18, '1/4'], [27, '3/8'], [36, '1/2']] as const;
const area = (n: number) => Math.round(n).toLocaleString('en-US') + ' sq ft';

export function WholeHome({ summary, override, reset, change }: {
  summary: ReturnType<typeof combineSheets>;
  override: boolean;
  reset: () => void;
  change: (id: string, adjustment: Adjustment) => void;
}) {
  const { rows, total } = summary;
  return <details className="mb-2 text-small text-ink-muted">
    <summary className="cursor-pointer py-1 text-brand" data-testid="home-measurement">
      {total ? 'Estimated home · ' + area(total) : 'Review floor measurements'}
      {override && ' · Manual size in use'}
    </summary>
    <div className="mb-2 rounded-lg border border-line px-2 py-1">
      {rows.map(({ floor, scale, include, conflict, sqft, source, level, auxiliary }) => {
        const label = ({ first: 'First floor', second: 'Second floor', basement: 'Basement', other: '', unknown: '' })[level] || floor.name;
        const issue = conflict ? 'Repeated floor' : !source ? 'Trace footprint' : !scale ? 'Choose scale' : '';
        return <div key={floor.id} className="flex min-h-11 items-center gap-2 border-b border-line last:border-0">
          <label className="flex min-w-0 flex-1 items-center gap-2 py-1">
            <input type="checkbox" className="size-4 shrink-0" checked={include} onChange={e => change(floor.id, { include: e.target.checked })} />
            <span className="min-w-0"><span className="block truncate text-ink" title={floor.name}>{label} · p. {floor.pageIndex + 1}</span>
              <span className="block truncate">{!include ? (auxiliary ? 'Non-floor sheet' : 'Excluded') : issue || (sqft && area(sqft))}</span>
            </span>
          </label>
          {include && source && (floor.ptsPerFt ? <span>Calibrated</span> :
            <select aria-label={'Drawing scale for ' + floor.name} value={scale ?? ''}
              className={nativeSelectClass + ' max-w-[48%] text-ink'}
              onChange={e => change(floor.id, { scale: Number(e.target.value) || undefined })}>
              {!scale && <option value="">Scale…</option>}
              {scale && !scales.some(([s]) => s === scale) && <option value={scale}>1∶{+(864 / scale).toFixed(2)}</option>}
              {scales.map(([s, name]) => <option key={s} value={s}>{name}″ = 1′</option>)}
            </select>)}
        </div>;
      })}
      <p className="py-2">Include each floor once. Check drawing scales against a known length. Use Scale or draw a room named Footprint on unclear plans.</p>
      {override && <Button type="button" variant="link" size="inline" onClick={reset}>Use automatic size</Button>}
    </div>
  </details>;
}
