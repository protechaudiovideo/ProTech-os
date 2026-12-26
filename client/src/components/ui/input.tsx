import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

export interface InputProps extends React.ComponentPropsWithoutRef<'input'> {
  /** Use embedded inside a search surface, filter for a compact labelled field,
   * and picker-overlay for native pickers inside a positioned action. File
   * triggers remain keyboard accessible via their associated visible label. */
  variant?: 'default' | 'readout' | 'code' | 'embedded' | 'filter' | 'picker-overlay' | 'file-trigger';
  density?: 'standard' | 'compact';
  /** Reserve the leading gutter for an icon already positioned by the parent. */
  leadingIconInset?: boolean;
}

function fieldSurface(type: InputProps['type'], variant: InputProps['variant'], hidden: InputProps['hidden'], density: InputProps['density']) {
  // A button can open a hidden file picker by ref. Never turn it into a visible
  // flex item or a second tab stop. Keep upload and camera attributes intact.
  if (hidden || type === 'hidden') return 'hidden';
  if (type === 'file' && variant === 'file-trigger') return 'sr-only';
  if (variant === 'picker-overlay' && (type === 'file' || type === 'date' || type === 'time')) {
    return cn('absolute inset-0 w-full cursor-pointer opacity-0', type !== 'file' &&
      'kit-filter-control h-full [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full');
  }
  if (type === 'range') return 'h-6 w-full accent-[hsl(var(--brand))]';
  if (type === 'color') return 'h-control-standard w-control-prominent shrink-0 cursor-pointer rounded-lg border border-line bg-surface p-1';
  if (variant === 'filter') return cn(fieldClass, 'kit-filter-control h-control-compact text-ink');
  if (variant === 'embedded') return 'flex kit-filter-control w-auto min-w-0 border-0 bg-transparent p-0 text-sm outline-none';
  if (variant === 'readout') return 'flex min-w-0 w-full h-auto bg-transparent p-0 text-sm leading-5';
  return cn('flex min-w-0 w-full', fieldClass,
    density === 'compact' ? 'h-control-compact' : 'h-control-standard',
    'px-3 py-1 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground',
    variant === 'code' && 'font-mono');
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, variant = 'default', density, leadingIconInset, readOnly, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      readOnly={variant === 'readout' || readOnly}
      data-slot="input"
      data-field-variant={variant === 'default' ? undefined : variant}
      className={cn(fieldSurface(type, variant, props.hidden, density), className, leadingIconInset && 'pl-9')}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
