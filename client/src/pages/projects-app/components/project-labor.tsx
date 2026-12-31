import { useState } from 'react';
import { ChevronDown, Clock3 } from 'lucide-react';
import { laborQuantity, laborSummary, plannedLaborSummary } from '@shared/projects/labor';
import type { Item } from '@shared/schema/projects';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

type Scope = { items: Item[]; planned: boolean };

// Keep full precision in the shared calculator and round only the displayed totals.
export function hours(value: number | null) {
  if (value == null) return '—';
  const minutes = Math.round(value * 60);
  if (value > 0 && minutes === 0) return '<1m';
  if (minutes < 60) return minutes + 'm';
  return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
}

export function ProjectLabor({ items, planned, allowance, onChange }: Scope & { allowance?: import("@shared/projects/labor").AllowanceLabor; onChange: (planned: boolean) => void }) {
  const summary = planned ? plannedLaborSummary(items, allowance) : laborSummary(items);
  const hasPrewire = summary.prewireHours != null;
  return (
    <section aria-label="Estimated labor" className="min-w-0 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 md:gap-x-4">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" surface="cell" className="flex items-center" data-testid="project-labor">
              <span className="flex items-center gap-1 py-1 text-small font-medium md:gap-2 md:text-control">
                <Clock3 aria-hidden className={hasPrewire ? "size-icon text-brand max-[440px]:hidden" : "size-icon text-brand max-[390px]:hidden"} />
                <span>{planned ? 'Planned' : 'Installed'}<span className={hasPrewire ? 'max-[440px]:sr-only' : undefined}> labor</span></span>
                <strong className="whitespace-nowrap text-body-strong md:text-pane-title">{hours(summary.totalHours)}</strong>
                <ChevronDown aria-hidden className="size-icon text-ink-muted" />
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Labor estimate basis" className="min-w-48">
            <DropdownMenuRadioGroup value={planned ? 'required' : 'installed'} onValueChange={value => onChange(value === 'required')}>
              <DropdownMenuRadioItem value="required">All required</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="installed">Installed</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <dl className="flex items-start gap-3 text-label text-ink-muted md:gap-4 md:text-small">
          {([['Prewire', summary.prewireHours], ['Install', summary.installHours], ['Programming', summary.programmingHours]] as const).map(([label, value]) => value !== undefined && (
            <div key={label} className="flex flex-col md:flex-row md:items-center md:gap-1">
              <dt>{label}</dt>
              <dd className="whitespace-nowrap font-medium text-ink">{hours(value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {planned && allowance && <p className="text-label text-ink-muted" data-testid="allowance-labor">
        Includes {hours(allowance.installHours + allowance.programmingHours)} for extra parts and materials
      </p>}
      {summary.missingItems > 0 && <p className="text-label text-ink-muted">
        {summary.missingItems} {summary.missingItems === 1 ? 'item has' : 'items have'} missing hours. Totals include known hours only.
      </p>}
    </section>
  );
}

export function LaborLine({ items, planned, product = false }: Scope & { product?: boolean }) {
  const [pinned, setPinned] = useState(false);
  const count = product ? laborQuantity(items[0], planned) : null;
  if (count === 0) return <span className="text-ink-muted" aria-label={planned ? 'None required' : 'None installed'}>—</span>;
  const summary = (planned ? plannedLaborSummary : laborSummary)(items);
  const total = hours(summary.totalHours);
  const partial = summary.missingItems > 0 && summary.totalHours !== null;
  const basis = planned ? 'Planned labor' : 'Installed labor';
  const details = (
    <div className="space-y-1 text-left tabular-nums">
      <div className="font-semibold">{basis}{count !== null && count > 1 && ` · ${count} ${planned ? 'required' : 'installed'}`}</div>
      {summary.prewireHours != null && <div className="flex justify-between gap-4">Prewire <span>{hours(summary.prewireHours)}</span></div>}
      <div className="flex justify-between gap-4">Install <span>{hours(summary.installHours)}</span></div>
      <div className="flex justify-between gap-4">Programming <span>{hours(summary.programmingHours)}</span></div>
      {summary.totalHours === null ? <div>Hours not set</div> : partial && <div>* Known hours only</div>}
    </div>
  );
  // The tooltip follows hover and keyboard focus. A tap or click pins the same
  // breakdown until dismissed, including on devices without hover.
  return (
    <Popover open={pinned} onOpenChange={setPinned}>
      <Tooltip delayDuration={150}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" surface="cell" data-testid="labor-line"
              aria-label={`${basis}, ${summary.totalHours === null ? 'hours not set' : total}${partial ? ', incomplete' : ''}. Show breakdown`}
              onClick={event => event.stopPropagation()}>
              <span className={`block whitespace-nowrap py-1 text-right tabular-nums hover:underline ${product ? 'text-label font-semibold md:text-small' : 'text-small font-medium text-brand'}`}>
                {total}{partial && '*'}
              </span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!pinned && <TooltipContent data-testid="labor-breakdown" collisionPadding={8}>{details}</TooltipContent>}
      </Tooltip>
      <PopoverContent aria-label="Labor breakdown" data-testid="labor-breakdown" inset="form" className="w-fit"
        collisionPadding={8} onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
        {details}
      </PopoverContent>
    </Popover>
  );
}
