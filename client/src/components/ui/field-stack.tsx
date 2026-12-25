import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';

/** One labelled field per stack. Grid makes the label a real row even when
 * Label would otherwise be inline. A short description follows the control. */
export const FieldStack = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'>>(
  function FieldStack({ className, ...props }, ref) {
    return (
      <div
        ref={ref}
        data-slot="field-stack"
        className={cn(
          'grid min-w-0 grid-cols-1 content-start gap-y-1.5 [&>label]:leading-4 [&>p:not(:first-child)]:-mt-0.5',
          className,
        )}
        {...props}
      />
    );
  },
);
