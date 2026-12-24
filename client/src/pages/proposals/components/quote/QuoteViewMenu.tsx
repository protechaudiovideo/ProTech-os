import { useState } from 'react';
import { ArrowLeft, ChevronRight, Ellipsis } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';
import { Button } from '../ui';
import { allowedColumns, columns, orders, type Display, type Group, type Order } from './quoteDisplay';

export const groupChoices = {
  locationSystem: 'Location then system',
  systemLocation: 'System then location',
  location: 'Location',
  system: 'System',
  none: 'Ungrouped',
};
export type GroupChoice = keyof typeof groupChoices;
export function grouping(primary: Group, nested: boolean): GroupChoice {
  return !nested || primary === 'none' ? primary : primary === 'system' ? 'systemLocation' : 'locationSystem';
}
const pages = ['Show/hide columns', 'Sort by', 'Group by', 'Display density', 'Labor', 'Cost', 'Price'] as const;
type Page = (typeof pages)[number];

export function QuoteViewMenu({
  display,
  onChange,
  group,
  onGroup,
  showCosts,
}: {
  display: Display;
  onChange: (next: Display) => void;
  group: GroupChoice;
  onGroup: (choice: GroupChoice) => void;
  showCosts: boolean;
}) {
  const [page, setPage] = useState<Page | null>(null);
  const [pending, setPending] = useState(display.columns);
  const patch = (p: Partial<Display>) => onChange({ ...display, ...p });
  const go = (p: Page | null) => {
    setPage(p);
    setPending(display.columns);
  };
  const radios = (values: Record<string, string>, current: string, change: (v: string) => void) => (
    <DropdownMenuRadioGroup value={current} onValueChange={change}>
      {Object.entries(values).map(([value, label]) => (
        <DropdownMenuRadioItem key={value} value={value}>
          {label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
  const withLabor = { product: 'Product', both: 'Product + labor' };
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) go(null);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button size="s" variant="ghost" iconOnly aria-label="Quote display options" title="Show/hide columns, sort and group" icon={<Ellipsis />} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52" collisionPadding={8}>
        {!page ? (
          pages
            .filter((p) => showCosts || p !== 'Cost')
            .map((p) => (
              <DropdownMenuItem
                key={p}
                onSelect={(e) => {
                  e.preventDefault();
                  go(p);
                }}
              >
                {p}
                <ChevronRight className="ml-auto size-4 text-muted-foreground" />
              </DropdownMenuItem>
            ))
        ) : (
          <>
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                go(null);
              }}
            >
              <ArrowLeft />
              {page}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {page === 'Show/hide columns' && (
              <>
                {allowedColumns(showCosts).map((key) => (
                  <DropdownMenuCheckboxItem
                    key={key}
                    checked={pending.includes(key)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(on) => setPending((prev) => (on ? [...prev, key] : prev.filter((k) => k !== key)))}
                  >
                    {columns[key]}
                  </DropdownMenuCheckboxItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="justify-center font-semibold text-primary"
                  onSelect={() => patch({ columns: allowedColumns(showCosts).filter((c) => pending.includes(c)) })}
                >
                  Apply
                </DropdownMenuItem>
              </>
            )}
            {page === 'Sort by' &&
              radios(Object.fromEntries(Object.entries(orders).filter(([key]) => showCosts || !key.startsWith('cost'))), display.order, (v) =>
                patch({ order: v as Order }),
              )}
            {page === 'Group by' && radios(groupChoices, group, (v) => onGroup(v as GroupChoice))}
            {page === 'Display density' &&
              radios({ compact: 'Compact', regular: 'Regular' }, display.compact ? 'compact' : 'regular', (v) => patch({ compact: v === 'compact' }))}
            {page === 'Labor' &&
              radios({ hours: 'Hours', days: 'Days (8 hours)', amount: 'Amount ($)' }, display.labor, (v) => patch({ labor: v as Display['labor'] }))}
            {page === 'Cost' && radios(withLabor, display.costWithLabor ? 'both' : 'product', (v) => patch({ costWithLabor: v === 'both' }))}
            {page === 'Price' && radios(withLabor, display.priceWithLabor ? 'both' : 'product', (v) => patch({ priceWithLabor: v === 'both' }))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
