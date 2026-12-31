import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

export interface InputProps extends React.ComponentPropsWithoutRef<'input'> {
  /** Use embedded inside a search surface, filter for a compact labelled field,
   * and picker-overlay for native pickers inside a positioned action. File
   * triggers remain keyboard accessible via their associated visible label. */
  variant?: 'default' | 'inline-editor' | 'readout' | 'code' | 'decimal' | 'embedded' | 'filter' | 'picker-overlay' | 'file-trigger';
  density?: keyof typeof inputDensity;
  /** Reserve the leading gutter for an icon already positioned by the parent. */
  leadingIconInset?: boolean;
  /** Leave room for a clear button inside a search or editor. */
  trailingIconInset?: boolean;
}

// Preserve each host row's existing line height. Short inline edits live
// inside a chip. Step controls match the adjacent quantity buttons.
const inputDensity = {
  standard: 'h-control-standard',
  compact: 'h-control-compact',
  prominent: 'h-control-prominent',
  inline: 'h-6',
  step: 'h-7 max-md:h-control-prominent',
  fit: 'h-auto px-2',
} as const;

function fieldSurface(type: InputProps['type'], variant: InputProps['variant'], hidden: InputProps['hidden'], density: InputProps['density']) {
  // A button can open a hidden file picker by ref. Never turn it into a visible
  // flex item or a second tab stop. Keep upload and camera attributes intact.
  if (hidden || type === 'hidden') return 'hidden';
  // A fixed editing slot supplies font scaling and focus without an extra capsule.
  if (variant === 'inline-editor') return 'min-w-0 px-1 font-medium';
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
    'px-3 py-1 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground',
    inputDensity[density ?? 'standard'],
    variant === 'code' && 'font-mono',
    // Preserve room for fractional digits in narrow grids. Native validation
    // and arrow keys remain available. Wider forms retain the stepper.
    variant === 'decimal' && type === 'number' &&
      '@max-sm:px-0.5 @max-sm:text-center @max-sm:[appearance:textfield] @max-sm:[&::-webkit-outer-spin-button]:appearance-none @max-sm:[&::-webkit-inner-spin-button]:appearance-none');
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, variant = 'default', density, leadingIconInset, trailingIconInset, readOnly, onInvalid, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      readOnly={variant === 'readout' || readOnly}
      data-slot="input"
      onInvalid={event => {
        onInvalid?.(event);
        if (event.defaultPrevented) return;
        // A collapsed disclosure hides native validation feedback. Reveal only
        // the first failing field, then focus it explicitly for WebKit.
        const input = event.currentTarget;
        let closed = input.closest<HTMLDetailsElement>('details:not([open])');
        if (!closed || !input.form || input.form.querySelector('input:invalid, select:invalid, textarea:invalid') !== input) return;
        while (closed) {
          closed.open = true;
          closed = closed.parentElement?.closest<HTMLDetailsElement>('details:not([open])') ?? null;
        }
        input.focus();
      }}
      data-field-variant={variant === 'default' ? undefined : variant}
      className={cn(fieldSurface(type, variant, props.hidden, density), className, leadingIconInset && 'pl-9', trailingIconInset && 'pr-10')}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
