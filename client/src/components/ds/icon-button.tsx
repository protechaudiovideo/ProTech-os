// IconButton (docs/design-system/component-IconButton.md): a small icon-only action inside a row or a header (copy,
// rename, more). 12px edit or 16px standard icon in ink-muted, 32px hit area, surface-sunk on hover and press. The aria-label is required
// and says the action ("Copy tracking number"). Never the only way to do something important, never a primary action.
import { forwardRef, type ButtonHTMLAttributes, type ComponentType } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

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
    <Button
      variant="ghost"
      size="sm"
      iconOnly="always"
      ref={ref}
      type={type}
      {...rest}
      // 32px on purpose (design system tap-inline): opts out of the 40px touch minimum (UI-030).
      data-tap="inline"
      data-testid={testId}
      className={cn(
        'text-ink-muted hover:text-ink active:bg-surface-sunk',
        tone === 'danger' && 'text-danger hover:text-danger',
        className,
      )}
    >
      <Icon className="size-icon" aria-hidden="true" />
    </Button>
  );
});
