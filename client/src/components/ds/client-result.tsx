import type { ComponentPropsWithoutRef } from 'react';
import { useDialogTabIndex } from '@/components/ui/button';
import { rowDividers, rowMeta } from '@/components/ui/collection-styles';
import { menuItemClass } from '@/components/ui/kit-styles';
import { cn } from '@/lib/utils';

// The unlayered Proposals document reset restores native list markers and margins.
// Limit the override to picker lists so authored documents retain their numbering.
type ClientResultsProps = Omit<ComponentPropsWithoutRef<'ul'>, 'className'> & {
  /** Reserve room for the remaining fields and keyboard in a short dialog. */
  fit?: 'standard' | 'dialog';
};

export function ClientResults({ fit = 'standard', ...props }: ClientResultsProps) {
  return <ul role="list" {...props} className={cn(
    rowDividers, 'm-0! min-w-0 list-none! overflow-y-auto p-0!',
    fit === 'dialog' ? 'max-h-[min(28dvh,calc(var(--spacing)*60))]' : 'max-h-[220px]',
  )} />;
}

type ClientResultProps = Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'className' | 'children'> & {
  displayName: string;
  detail?: string | null;
  detailPlacement?: 'below' | 'trailing';
  highlighted?: boolean;
};

/** One client row for search results, suggestions and pickers. The owner handles
 * listbox selection or a direct action, and chooses which details to expose. */
export function ClientResult({ displayName, detail, detailPlacement = 'below', highlighted, ...props }: ClientResultProps) {
  const trailing = detailPlacement === 'trailing';
  const dialogStop = useDialogTabIndex();
  const selected = props['aria-selected'] === true || props['aria-selected'] === 'true';
  return (
    <button
      tabIndex={props.role === 'option' ? undefined : dialogStop}
      {...props}
      type="button"
      data-highlighted={highlighted ? '' : undefined}
      data-state={selected ? 'checked' : undefined}
      className={cn(
        menuItemClass,
        'w-full [overflow-wrap:anywhere] enabled:hover:bg-accent enabled:hover:text-accent-foreground focus-visible:-outline-offset-3! disabled:cursor-not-allowed disabled:opacity-50',
        trailing ? 'items-center justify-between gap-2 px-2 py-2' : 'flex-col items-stretch gap-0',
      )}
    >
      <span className="min-w-0 font-medium">{displayName}</span>
      {detail && <span className={cn(rowMeta, trailing && 'min-w-0 max-w-[45%] text-right')}>{detail}</span>}
    </button>
  );
}
