import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Check, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';

// One trailing mark for current links, single choices and mixed checkbox rows.
// Radix owns presence and semantics for choices. Navigation uses aria-current.
export const MenuSelectionMark = forwardRef<HTMLSpanElement, ComponentPropsWithoutRef<'span'> & { mixed?: boolean }>(
  ({ mixed, className, ...props }, ref) => {
    const Mark = mixed ? Minus : Check;
    return (
      <span {...props} ref={ref} aria-hidden="true" data-menu-mark=""
        className={cn('pointer-events-none absolute end-2.5 inline-flex size-icon items-center justify-center', className)}>
        <Mark className="size-icon" />
      </span>
    );
  },
);
MenuSelectionMark.displayName = 'MenuSelectionMark';
