import { Fragment, forwardRef, useImperativeHandle, useRef, useState, type SelectHTMLAttributes } from 'react';
import { Trigger, unstable_Provider as SelectProvider } from '@radix-ui/react-select';
import { cn } from '@/lib/utils';
import { nativeSelectClass } from './kit-styles';
import { SelectContent, SelectGroup, SelectItem, SelectLabel } from './select';

type ChoiceFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'multiple' | 'size'> & {
  density?: 'standard' | 'compact' | 'filter';
};
type Option = { value: string; label: string; disabled: boolean; index: number };
type Group = { label?: string; items: Option[] };
type Choices = { selected: string; groups: Group[] };

// A single-value form control. The select itself is the focusable trigger and the
// only successful form field. The kit owns the open list, positioning and focus.
// Read on open so the browser resolves conditional children, defaultValue, empty
// values, optgroups and resets. Closed list rows don't mount a second option tree.
function readChoices(node: HTMLSelectElement): Choices {
  const groups: Group[] = [];
  let previous: HTMLElement | null = null;
  for (const option of Array.from(node.options)) {
    const parent = option.parentElement;
    const group = parent instanceof HTMLOptGroupElement ? parent : null;
    if (option.hidden || group?.hidden) continue;
    if (!groups.length || previous !== parent) groups.push({ label: group?.label, items: [] });
    previous = parent;
    groups[groups.length - 1].items.push({
      value: option.value, label: option.label, index: option.index,
      disabled: option.disabled || !!group?.disabled,
    });
  }
  return { groups, selected: String(node.selectedIndex) };
}

export const ChoiceField = forwardRef<HTMLSelectElement, ChoiceFieldProps>(function ChoiceField(
  { className, density = 'standard', children, onMouseDown, onClick, onKeyDown, ...props }, ref,
) {
  const field = useRef<HTMLSelectElement>(null);
  useImperativeHandle(ref, () => field.current!, []);
  const [choices, setChoices] = useState<Choices | null>(null);

  function changeOpen(open: boolean) {
    const node = field.current;
    if (!open || !node || node.matches(':disabled')) return setChoices(null);
    const list = readChoices(node);
    setChoices(list.groups.length ? list : null);
  }

  function commit(index: string) {
    const node = field.current;
    if (!choices || !node || node.matches(':disabled') || !index) return;
    const option = node.options[Number(index)];
    const item = choices.groups.flatMap(group => group.items).find(row => row.index === Number(index));
    // An asynchronous refresh must never turn an old menu entry into a different selection.
    if (!item || item.disabled || !option || option.value !== item.value || option.label !== item.label
      || option.matches(':disabled') || option.selected) return;
    node.selectedIndex = option.index;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  }

  return (
    // Use the provider without Radix's additional form select. We already have one.
    <SelectProvider open={!!choices} value={choices?.selected ?? ''} onOpenChange={changeOpen}
      onValueChange={commit} disabled={props.disabled} required={props.required}>
      <Trigger asChild>
        <select
          {...props}
          ref={field}
          data-choice-field=""
          className={cn(nativeSelectClass, density !== 'standard' && 'h-control-compact',
            density === 'filter' && 'kit-filter-control text-ink', className)}
          onMouseDown={event => {
            onMouseDown?.(event);
            // Mouse activation is already handled by Radix on pointerdown.
            if (event.button === 0) event.preventDefault();
          }}
          onClick={event => {
            onClick?.(event);
            if (event.defaultPrevented) return;
            event.preventDefault();
            if (!choices) changeOpen(true);
          }}
          onKeyDown={event => {
            onKeyDown?.(event);
            if (!event.defaultPrevented && event.key === 'F4') {
              event.preventDefault();
              changeOpen(true);
            }
          }}
        >{children}</select>
      </Trigger>
      {choices && (
        <SelectContent data-choice-panel="" aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']}
          onClick={event => event.stopPropagation()}>
          {choices.groups.map(group => {
            const key = group.items[0].index;
            const items = group.items.map(item => (
              <SelectItem key={item.index} value={String(item.index)} disabled={item.disabled} textValue={item.label}>
                {item.label}
              </SelectItem>
            ));
            return group.label
              ? <SelectGroup key={key}><SelectLabel>{group.label}</SelectLabel>{items}</SelectGroup>
              : <Fragment key={key}>{items}</Fragment>;
          })}
        </SelectContent>
      )}
    </SelectProvider>
  );
});
