import * as React from 'react';
import { cn } from '@/lib/utils';
import './table.css';

// A hosted grid already has its own scroller. Adding another can break sticky
// headings or prevent a phone card from filling the width of its container.
type TableProps = React.TableHTMLAttributes<HTMLTableElement> & {
  // Line items keep the title and action above three labeled fields, then optional metadata.
  phoneCards?: boolean | 'line-items';
} & (
  | { layout: 'comparison'; density?: 'numbers' | 'details' }
  | { layout?: 'scroll'; density?: 'compact-tablet' }
  | { layout: 'directory'; density?: 'compact' }
  | { layout: 'embedded'; density?: 'normal' | 'compact' | 'dense' | 'responsive' | 'inherit' }
);

const embeddedType = {
  normal: 'text-sm',
  compact: 'text-small',
  dense: 'table-dense',
  responsive: 'text-xs sm:text-sm',
  inherit: '',
};

const Table = React.forwardRef<HTMLTableElement, TableProps>(
  (tableProps, ref) => {
    const { layout = 'scroll', density, phoneCards, className, ...props } = tableProps;
    const table = (
      <table
        ref={ref}
        data-table-layout={layout}
        data-table-density={layout === 'directory' && density === 'compact' ? density : undefined}
        data-phone-cards={phoneCards || undefined}
        className={cn(
          'w-full border-collapse',
          layout === 'scroll' && 'caption-bottom text-sm',
          layout === 'scroll' && density === 'compact-tablet' && 'md:max-lg:[&_:is(td,th):not(:first-child,:last-child)]:px-1 md:max-lg:[&_td]:text-small',
          tableProps.layout === 'embedded' && embeddedType[tableProps.density ?? 'normal'],
          layout === 'directory' && 'table',
          layout === 'comparison' && 'table-fixed tabular-nums',
          layout === 'comparison' && density === 'numbers' && 'table-numbers',
          className,
        )}
        {...props}
      />
    );
    return layout === 'scroll' ? <div className="relative w-full overflow-auto">{table}</div> : table;
  },
);
Table.displayName = 'Table';

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead ref={ref} className={cn('[&_tr]:border-b [&_tr]:border-line [&_tr:hover]:bg-transparent', className)} {...props} />
));
TableHeader.displayName = 'TableHeader';

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tbody
    ref={ref}
    className={cn('[&_tr:last-child]:border-0', className)}
    {...props}
  />
));
TableBody.displayName = 'TableBody';

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn(
      'border-t bg-muted/50 font-medium [&>tr]:last:border-b-0',
      className,
    )}
    {...props}
  />
));
TableFooter.displayName = 'TableFooter';

const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement>
>(({ className, ...props }, ref) => (
  <tr
    ref={ref}
    className={cn(
      'border-b border-line transition-colors hover:bg-surface-sunk/60 data-[state=selected]:bg-brand-soft',
      className,
    )}
    {...props}
  />
));
TableRow.displayName = 'TableRow';

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cn(
      // Single lines stay 32px high. Wrapped labels retain space above and below the text.
      'h-8 px-2 py-1.5 text-left align-middle text-label text-ink-muted [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
      className,
    )}
    {...props}
  />
));
TableHead.displayName = 'TableHead';

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn(
      'p-2 align-middle [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
      className,
    )}
    {...props}
  />
));
TableCell.displayName = 'TableCell';

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption
    ref={ref}
    className={cn('mt-4 text-sm text-muted-foreground', className)}
    {...props}
  />
));
TableCaption.displayName = 'TableCaption';

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};
