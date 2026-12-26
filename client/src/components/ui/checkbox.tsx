import * as React from 'react';
import { cn } from '@/lib/utils';
import { useDialogTabIndex } from './button';
import { choiceClass } from './kit-styles';

type CheckboxProps = Omit<React.ComponentPropsWithoutRef<'input'>, 'type' | 'checked'> & {
  density?: 'standard' | 'compact' | 'prominent';
  checked?: boolean | 'indeterminate';
  onCheckedChange?: (checked: boolean) => void;
};

/**
 * One labelable form control for both native change events and the kit's
 * boolean callback. The browser owns submission, validation and Space.
 * Keep ::after free for the enlarged hit area in material checklist rows.
 */
export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ density, checked, defaultChecked, onCheckedChange, onChange, onClick, readOnly, className, ...props }, ref) => {
    const tabIndex = useDialogTabIndex();
    const input = React.useRef<HTMLInputElement>(null);
    React.useImperativeHandle(ref, () => input.current!, []);
    const [local, setLocal] = React.useState(!!defaultChecked);
    const state = checked ?? local;

    React.useLayoutEffect(() => {
      if (input.current) input.current.indeterminate = checked === 'indeterminate';
    }, [checked]);

    // Browser resets do not emit a change event. Reflect their result in
    // data-state as well, including resets cancelled by another handler.
    React.useEffect(() => {
      const field = input.current;
      const form = field?.form;
      if (!field || !form || checked !== undefined) return;
      const reset = () => queueMicrotask(() => setLocal(field.checked));
      form.addEventListener('reset', reset);
      return () => form.removeEventListener('reset', reset);
    }, [checked, props.form]);

    return (
      <input
        ref={input}
        tabIndex={tabIndex}
        {...props}
        type="checkbox"
        role="checkbox"
        data-kit-choice=""
        data-state={state === 'indeterminate' ? state : state ? 'checked' : 'unchecked'}
        checked={checked === undefined ? undefined : checked === true}
        defaultChecked={defaultChecked}
        readOnly={readOnly}
        onClick={event => {
          if (readOnly) event.preventDefault();
          onClick?.(event);
        }}
        onChange={event => {
          if (readOnly || event.defaultPrevented) return;
          const next = event.currentTarget.checked;
          if (checked === undefined) setLocal(next);
          onChange?.(event);
          onCheckedChange?.(next);
          // Keep a controlled mixed value until the caller commits the change.
          if (checked === 'indeterminate') event.currentTarget.indeterminate = true;
        }}
        className={cn(
          choiceClass,
          'peer grid size-4 appearance-none place-content-center rounded-[5px] border border-input p-0 text-[var(--action-label)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
          'checked:border-[var(--action-blue)] checked:bg-[var(--action-blue)] indeterminate:border-[var(--action-blue)] indeterminate:bg-[var(--action-blue)]',
          'before:size-3 checked:before:bg-current checked:before:[clip-path:polygon(8%_52%,18%_42%,37%_61%,81%_17%,91%_27%,37%_81%)] indeterminate:before:bg-current indeterminate:before:[clip-path:inset(43%_13%)]',
          'forced-colors:appearance-auto forced-colors:before:hidden',
          density === 'compact' && 'size-3.5',
          density === 'prominent' && 'size-5',
          className,
        )}
      />
    );
  },
);
Checkbox.displayName = 'Checkbox';
