// IconButton (docs/design-system/component-IconButton.md): a small icon-only action inside a row or a header (copy,
// rename, more). 12px edit or 18px standard icon in ink-muted, 32px hit area, surface-sunk on hover and press. The aria-label is required
// and says the action ("Copy tracking number"). Never the only way to do something important, never a primary action.
import { forwardRef, type ButtonHTMLAttributes, type ComponentType } from 'react';
import { cn } from '@/lib/utils';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  /** Says the action, e.g. "Copy tracking number". Required: the button has no text. */
  'aria-label': string;
  icon: ComponentType<{ className?: string }>;
  /** danger: red icon for a destructive action (still behind a confirm). */
  tone?: 'default' | 'danger';
  testId?: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, tone = 'default', className, testId, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      {...rest}
      // 32px on purpose (design system tap-inline): opts out of the 40px touch minimum (UI-030).
      data-tap="inline"
      data-testid={testId}
      className={cn(
        'inline-flex size-control-compact shrink-0 items-center justify-center rounded-chip text-ink-muted hover:bg-surface-sunk hover:text-ink active:bg-surface-sunk',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-40',
        tone === 'danger' && 'text-danger hover:text-danger',
        className,
      )}
    >
      <Icon className="size-[18px]" />
    </button>
  );
});
