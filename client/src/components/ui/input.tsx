import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          // Design system: the one field look (kit-styles fieldClass), 36px tall.
          fieldClass,
          'flex h-9 w-full px-3 py-1 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground',
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Input.displayName = 'Input';

export { Input };
