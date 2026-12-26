import * as React from 'react';
import { cn } from '@/lib/utils';
import { fieldClass } from '@/components/ui/kit-styles';

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<'textarea'> & { variant?: 'default' | 'inline-editor' }
>(({ className, variant, ...props }, ref) => {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        variant === 'inline-editor'
          ? 'min-w-0 resize-none px-2 font-medium'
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
