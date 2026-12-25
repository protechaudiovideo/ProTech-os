import * as React from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useDialogTabIndex } from './button';
import { choiceClass } from './kit-styles';

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => {
  const tabIndex = useDialogTabIndex(props.asChild);
  return (
    <CheckboxPrimitive.Root
      ref={ref}
      tabIndex={tabIndex}
      data-kit-choice=""
      className={cn(
        choiceClass,
        'peer grid size-4 place-content-center rounded-[5px] border border-input text-[var(--action-label)] data-[state=checked]:border-[var(--action-blue)] data-[state=checked]:bg-[var(--action-blue)] data-[state=indeterminate]:border-[var(--action-blue)] data-[state=indeterminate]:bg-[var(--action-blue)] forced-colors:text-HighlightText',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="grid place-content-center data-[state=indeterminate]:[&>svg:first-child]:hidden data-[state=checked]:[&>svg:last-child]:hidden">
        <Check aria-hidden className="size-3" strokeWidth={3} />
        <Minus aria-hidden className="size-3" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
});
Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
