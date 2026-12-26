import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

export interface InputProps extends React.ComponentPropsWithoutRef<'input'> {
  /** A readout is selectable, a code has aligned characters, and an embedded
   * input relies on the surrounding kit filter or search for its surface. */
  variant?: 'default' | 'readout' | 'code' | 'embedded';
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, variant = 'default', readOnly, ...props }, ref) => {
    const readout = variant === 'readout';
    return (
      <input
        ref={ref}
        type={type}
        readOnly={readout || readOnly}
        data-slot="input"
        data-field-variant={variant === 'default' ? undefined : variant}
        className={cn(
          'flex min-w-0 w-full',
          readout
            ? 'h-auto bg-transparent p-0 text-sm leading-5'
            : variant === 'embedded'
              ? 'kit-filter-control w-auto min-w-0 border-0 bg-transparent p-0 text-sm outline-none'
              : [fieldClass, 'h-control-standard px-3 py-1 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground'],
          variant === 'code' && 'font-mono',
          className,
        )}
        {...props}
      />
    );
  },
);
Input.displayName = 'Input';
