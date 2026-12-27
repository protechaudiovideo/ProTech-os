import * as React from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Circle } from 'lucide-react';
import { choiceClass } from './kit-styles';
import { cn } from '@/lib/utils';

const RadioGroup = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>
>(({ className, ...props }, ref) => (
  <RadioGroupPrimitive.Root className={cn('grid gap-2', className)} {...props} ref={ref} />
));
RadioGroup.displayName = RadioGroupPrimitive.Root.displayName;

const RadioGroupItem = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item> & {
    /** Let the label paint the selection and focus of a full-width segment. */
    presentation?: 'dot' | 'segment';
  }
>(({ className, presentation = 'dot', ...props }, ref) => (
  <RadioGroupPrimitive.Item
    ref={ref}
    data-kit-choice=""
    className={cn(
      // Design system (D-45): the control-border edge until chosen, then the brand blue.
      choiceClass,
      presentation === 'segment'
        ? 'peer absolute inset-0 size-full opacity-0'
        : 'grid size-4 place-content-center rounded-full border border-input text-primary data-[state=checked]:border-primary',
      className,
    )}
    {...props}
  >
    <RadioGroupPrimitive.Indicator forceMount aria-hidden className="flex items-center justify-center">
      <Circle className="h-2.5 w-2.5 fill-current text-current" />
    </RadioGroupPrimitive.Indicator>
  </RadioGroupPrimitive.Item>
));
RadioGroupItem.displayName = RadioGroupPrimitive.Item.displayName;

export { RadioGroup, RadioGroupItem };

/** Full-content radio buttons already manage their own checked state and tab stop. */
export function RadioChoiceGroup({ label, interactive = true, className, children }: {
  label: string;
  interactive?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  if (!interactive) return <div className={className}>{children}</div>;
  return <div className={className} role="radiogroup" aria-label={label} onKeyDown={moveRadioChoice}>{children}</div>;
}

/**
 * Let an existing card, swatch or full option keep its own content. The selected
 * option (or the first available one) is the group's single Tab stop. Activate
 * with the same click path as a pointer, without claiming keys on nested inputs.
 */
export function moveRadioChoice(event: React.KeyboardEvent<HTMLElement>) {
  const { currentTarget: group, target, key } = event;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key) ||
      !(target instanceof HTMLElement) || target.getAttribute('role') !== 'radio' ||
      target.closest('[role="radiogroup"]') !== group) return;

  const choices = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]')).filter(item =>
    item.closest('[role="radiogroup"]') === group && !item.matches(':disabled, [aria-disabled="true"]') &&
    !item.closest('[inert], [hidden]') && item.getClientRects().length && getComputedStyle(item).visibility === 'visible');
  const current = choices.indexOf(target);
  if (current === -1) return;

  event.preventDefault();
  event.stopPropagation();
  const rtl = getComputedStyle(group).direction === 'rtl';
  const back = key === 'ArrowUp' || key === (rtl ? 'ArrowRight' : 'ArrowLeft');
  const next = key === 'Home' ? 0 : key === 'End' ? choices.length - 1
    : (current + (back ? -1 : 1) + choices.length) % choices.length;
  const item = choices[next]!;
  item.focus();
  if (item.getAttribute('aria-checked') !== 'true') item.click();
}
