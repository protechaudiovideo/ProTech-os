import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<'textarea'> & { variant?: 'default' | 'inline-editor' | 'embedded' }
>(({ className, variant, ...props }, ref) => {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        variant === 'inline-editor'
          ? 'min-w-0 resize-none px-2 font-medium'
          : variant === 'embedded'
            ? 'min-w-0 resize-none bg-transparent text-body font-normal placeholder:text-ink-muted focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50'
            : [fieldClass, 'flex min-h-[72px] w-full px-3 py-2'],
        className,
      )}
      ref={ref}
      {...props}
    />
  );
});
Textarea.displayName = 'Textarea';

export { Textarea };
