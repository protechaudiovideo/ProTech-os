import { laborQuantity, laborSummary, plannedLaborSummary } from '@shared/projects/labor';
import type { Item } from '@shared/schema/projects';
import { Button } from '@/components/ui/button';

const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const hours = (value: number | null) => value == null ? '—' : value > 0 && value < 0.001 ? '<0.001 h' : format.format(value) + ' h';
type Scope = { items: Item[]; planned: boolean };

export function ProjectLabor({ items, planned, onChange }: Scope & { onChange: (planned: boolean) => void }) {
  const summary = (planned ? plannedLaborSummary : laborSummary)(items);
  return (
    <section aria-label="Estimated labor" className="rounded-xl border border-line bg-surface px-3 py-2 md:px-4" data-testid="project-labor">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="text-sm font-semibold">Estimated labor</h3>
        <div className="flex rounded-xl bg-muted p-0.5">
          {['Installed', 'All required'].map((label, i) => (
            <Button key={label} size="sm" variant="ghost" aria-pressed={planned === !!i}
              className="px-2 text-[13px] aria-pressed:bg-surface" onClick={() => onChange(!!i)}>{label}</Button>
          ))}
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-[1fr_1.3fr_1fr] gap-1 border-t border-line pt-2">
        {([['Install', summary.installHours], ['Programming', summary.programmingHours], ['Total', summary.totalHours]] as const).map(([label, value]) => (
          <div key={label} className="min-w-0 [&:nth-child(2)]:text-center last:text-right">
            <dt className="text-[13px] text-muted-foreground">{label}</dt>
            <dd className="font-semibold tabular-nums [overflow-wrap:anywhere]">{hours(value)}</dd>
          </div>
        ))}
      </dl>
      {summary.missingItems > 0 && <p className="mt-1 text-[13px] text-muted-foreground">
        {summary.missingItems} {summary.missingItems === 1 ? 'item has' : 'items have'} missing hours. Totals include known hours only.
      </p>}
    </section>
  );
}

export function LaborLine({ items, planned, product = false }: Scope & { product?: boolean }) {
  const summary = (planned ? plannedLaborSummary : laborSummary)(items);
  const count = product ? laborQuantity(items[0], planned) : null;
  if (count === 0) return null;
  if (summary.totalHours === null) return <div className="text-[13px] text-muted-foreground">{product ? "Hours not set" : "No estimates yet"}</div>;
  return (
    <div data-testid="labor-line" className={`flex flex-wrap items-baseline gap-x-3 text-[13px] leading-5 tabular-nums text-muted-foreground ${product ? "max-md:pb-1.5 md:flex-col" : "md:gap-x-4"}`}>
      <span className="font-medium text-foreground">{hours(summary.totalHours)} total</span>
      <span>Install {hours(summary.installHours)}</span>
      <span>Programming {hours(summary.programmingHours)}</span>
      {count !== null && count > 1 && <span>{count} {planned ? 'required' : 'installed'}</span>}
      {!product && summary.missingItems > 0 && <span>Incomplete</span>}
    </div>
  );
}
