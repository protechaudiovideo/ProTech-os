// Proposals' own kit, drawn by the shared kit (D-48, docs/design-system/README.md "Controls: one look in every app"):
// Adapt proposal props to the shared OS primitives. Keep the field class hooks for currency affixes,
// dense editor layout and section selectors. All ordinary controls take their appearance from the kit.
import { Checkbox as KitCheckbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { AlertTriangle, CheckCircle2, ImageOff, Info, Loader2, RefreshCw, FlaskConical, Inbox } from 'lucide-react';
import {
  Fragment,
  forwardRef,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { formatCents } from '@shared/proposals/money';
import { ApiError, errorMessage } from '../../lib/api';
import { PageHeader as SharedPageHeader } from '@/components/ds/page-header';
import { useTabStrip } from '@/components/page-chrome';
import { Segmented as KitSegmented } from '@/components/ds/segmented';
import { Tabs as KitTabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button as KitButton } from '@/components/ui/button';
import { Input as KitInput, type InputProps } from '@/components/ui/input';
import { Textarea as KitTextarea } from '@/components/ui/textarea';
import { FieldStack } from '@/components/ui/field-stack';
import { paneTitleFocusClass } from '@/components/ui/kit-styles';
import { Dialog as KitDialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { StatusBadge, type StatusTone } from '@/components/ds/status-badge';
import { cn } from '@/lib/utils';

export { useToast, ToastProvider } from './Toast';

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------
type BtnVariant = 'default' | 'primary' | 'ghost' | 'danger' | 'signal' | 'link';
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 's' | 'm' | 'l';
  icon?: ReactNode;
  pending?: boolean;
  iconOnly?: boolean;
}
/** Proposals' variants and sizes in the shared Button's terms: a plain button is the neutral soft grey (`outline`),
 *  primary the solid blue, danger the soft red; signal (attention) is the soft blue secondary. */
const KIT_VARIANT = { default: 'outline', primary: 'default', ghost: 'ghost', danger: 'destructive', signal: 'secondary', link: 'link' } as const;
const KIT_SIZE = { s: 'sm', m: 'default', l: 'lg' } as const;

/** Use the same button variants for navigation while keeping real links for keyboard and browser actions. */
export function ButtonLink({ children, variant = 'default', size = 'm' }: {
  children: ReactElement;
  variant?: BtnVariant;
  size?: ButtonProps['size'];
}) {
  return <KitButton asChild variant={KIT_VARIANT[variant]} size={KIT_SIZE[size]}>{children}</KitButton>;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'm', icon, pending, iconOnly, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <KitButton
      ref={ref}
      type={type}
      variant={KIT_VARIANT[variant]}
      size={iconOnly && size !== 's' ? 'icon' : KIT_SIZE[size]}
      iconOnly={iconOnly ? 'always' : undefined}
      className={cn( variant === 'link' && 'min-h-0 p-0 underline', className)}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...rest}
    >
      {pending ? <Loader2 className="animate-spin" aria-hidden /> : icon}
      {children}
    </KitButton>
  );
});

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------
export function Field({
  label,
  hint,
  error,
  children,
  id,
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode;
  id?: string;
  className?: string;
}) {
  const auto = useId();
  const fid = id ?? `f${auto}`;
  const hintId = hint ? `${fid}-hint` : undefined;
  const errId = error ? `${fid}-err` : undefined;
  const describedBy = errId ?? hintId;
  return (
    <FieldStack className={cn('field', className)}>
      <label htmlFor={fid}>{label}</label>
      {children({ id: fid, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {hint && !error && (
        <span className="field-hint" id={hintId}>
          {hint}
        </span>
      )}
      {error && (
        <span className="field-error" id={errId}>
          {error}
        </span>
      )}
    </FieldStack>
  );
}

export const Input = forwardRef<HTMLInputElement, InputProps & { sizeVariant?: 's' | 'm' }>(function Input(
  { className = '', sizeVariant = 'm', ...rest },
  ref,
) {
  return <KitInput ref={ref} density={sizeVariant === 's' ? 'compact' : 'standard'} className={cn('input min-w-0', sizeVariant === 's' && 'input-s px-2.5 py-0.5', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className = '', ...rest }, ref) {
  return <KitTextarea ref={ref} className={cn('textarea min-w-0 resize-y', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { sizeVariant?: 's' | 'm' }>(function Select(
  { className = '', sizeVariant = 'm', children, ...rest },
  ref,
) {
  return (
    <ChoiceField
      ref={ref}
      density={sizeVariant === 's' ? 'compact' : 'standard'} className={cn('select input w-full', sizeVariant === 's' && 'input-s', className)}
      {...rest}
    >
      {children}
    </ChoiceField>
  );
});

export function Checkbox({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className="check">
      <KitCheckbox {...rest} />
      <span>{label}</span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Dialog (Radix: focus trap, Escape, focus restoration)
// ---------------------------------------------------------------------------
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
  focusTitle,
  pinnedHeader,
  onEscapeKeyDown,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  focusTitle?: boolean;
  pinnedHeader?: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}) {
  // The shared pane (title, line under it, round close button, the footer's button row). Its body and footer are
  // marked .fl-root so the Proposals content in them (fields, banners, stacks) keeps its scoped styles.
  return (
    <KitDialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(wide ? 'max-w-[880px]' : 'max-w-[560px]', pinnedHeader && 'max-md:flex max-md:flex-col max-md:overflow-hidden')}
        onEscapeKeyDown={onEscapeKeyDown}
        onOpenAutoFocus={event => {
          if (!focusTitle || !window.matchMedia('(max-width: 767px)').matches) return;
          const heading = (event.target as HTMLElement).querySelector<HTMLElement>('[data-dialog-heading]');
          if (heading) { event.preventDefault(); heading.focus({ preventScroll: true }); }
        }}>
        <DialogHeader className={pinnedHeader ? 'shrink-0 max-md:max-h-[30dvh] max-md:overflow-y-auto' : undefined}>
          <DialogTitle data-dialog-heading="" tabIndex={-1} className={paneTitleFocusClass}>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</DialogDescription>
          )}
        </DialogHeader>
        {children && <div className={cn('fl-root fl-pane-body', pinnedHeader && 'max-md:min-h-0 max-md:overflow-y-auto max-md:overscroll-contain max-md:px-1')}>{children}</div>}
        {footer && <DialogFooter className={cn("fl-root fl-pane-foot", pinnedHeader && "shrink-0 max-md:flex-row max-md:flex-wrap max-md:justify-end max-md:pb-[env(safe-area-inset-bottom)]")}>{footer}</DialogFooter>}
      </DialogContent>
    </KitDialog>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel = 'Confirm',
  danger,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown> | void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!pending) {
          setError(null);
          onOpenChange(o);
        }
      }}
      title={title}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            pending={pending}
            onClick={async () => {
              setPending(true);
              setError(null);
              try {
                await onConfirm();
                onOpenChange(false);
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setPending(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div>{body}</div>
        {error && <Banner kind="danger">{error}</Banner>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Menu (Radix dropdown: keyboard operable)
// ---------------------------------------------------------------------------
export interface MenuItemDef {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  separatorBefore?: boolean;
}
export function Menu({ trigger, items, align = 'end' }: { trigger: ReactNode; items: MenuItemDef[]; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} sideOffset={6}>
        {items.map((it, i) => (
          <Fragment key={i}>
            {it.separatorBefore && <DropdownMenuSeparator />}
            <DropdownMenuItem className="max-md:min-h-11" disabled={it.disabled} onSelect={it.onSelect}>
              {it.icon}
              {it.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------------------------------------------------------------------------
// Feedback & states
// ---------------------------------------------------------------------------
export function Banner({ kind = 'info', title, children, action }: { kind?: 'info' | 'warn' | 'danger' | 'success' | 'test'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const Icon = kind === 'danger' || kind === 'warn' ? AlertTriangle : kind === 'success' ? CheckCircle2 : kind === 'test' ? FlaskConical : Info;
  return (
    <div className={`banner banner-${kind}`} role={kind === 'danger' ? 'alert' : undefined}>
      <Icon aria-hidden />
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]">
          {title && <div className="banner-title">{title}</div>}
          {children && <div>{children}</div>}
        </div>
        {action && <div className="max-w-full [&>*]:max-w-full [&>*]:whitespace-normal">{action}</div>}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden>
        {icon ?? <Inbox size={22} />}
      </div>
      <h3>{title}</h3>
      {children && <div className="small" style={{ maxWidth: 460 }}>{children}</div>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = 'This could not be loaded' }: { error: unknown; onRetry?: () => void; title?: string }) {
  const unauth = error instanceof ApiError && error.isUnauthenticated;
  return (
    <div className="empty" role="alert">
      <div className="empty-icon" style={{ background: 'var(--fl-danger-soft)', color: 'var(--fl-danger)' }} aria-hidden>
        <AlertTriangle size={22} />
      </div>
      <h3>{unauth ? 'Your session ended' : title}</h3>
      <div className="small">{unauth ? 'Sign in again to continue.' : errorMessage(error)}</div>
      {onRetry && !unauth && (
        <Button icon={<RefreshCw aria-hidden />} onClick={onRetry}>
          Try again
        </Button>
      )}
      {unauth && (
        <ButtonLink variant="primary"><a href="/login">
          Sign in
        </a></ButtonLink>
      )}
    </div>
  );
}

export function Loading({ label = 'Loading…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="stack" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" style={{ height: i === 0 ? 28 : 54, width: i === 0 ? '40%' : '100%' }} />
      ))}
    </div>
  );
}

export function PageHeader({ title, sub, actions, eyebrow }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <>
      <SharedPageHeader title={title} className="mb-0" />
      {(sub || eyebrow || actions) && (
        <div className="row-between">
          {(sub || eyebrow) && <div className="grow small muted">{sub}{sub && eyebrow && ' · '}{eyebrow}</div>}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
    </>
  );
}

export function Money({ cents, whole, className = '' }: { cents: number; whole?: boolean; className?: string }) {
  return <span className={`money ${className}`}>{formatCents(cents, { whole })}</span>;
}

/** Proposals' tones in StatusBadge's five (one meaning per colour across the app): done is ok, waiting or expired is
 *  warn, a problem is danger, moving or in progress is info, everything else neutral. TEST and sample prices are warn. */
const BADGE_TONE: Record<'neutral' | 'primary' | 'signal' | 'danger' | 'success' | 'info' | 'test', StatusTone> = {
  neutral: 'neutral',
  primary: 'info',
  info: 'info',
  signal: 'warn',
  danger: 'danger',
  success: 'ok',
  test: 'warn',
};
export function Badge({ tone = 'neutral', children, plain }: { tone?: 'neutral' | 'primary' | 'signal' | 'danger' | 'success' | 'info' | 'test'; children: ReactNode; plain?: boolean }) {
  return (
    <StatusBadge tone={BADGE_TONE[tone]} dot={!plain} className={cn('fl-badge', tone !== 'neutral' && `fl-badge-${tone}`)}>
      {children}
    </StatusBadge>
  );
}

export function TestBadge({ children = 'TEST' }: { children?: ReactNode }) {
  return <Badge tone="test">{children}</Badge>;
}

/** Product/device photo with an honest missing-image fallback (never a stock photo). */
export function ProductThumb({ src, alt, size = 'm' }: { src?: string; alt: string; size?: 'm' | 'l' }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={`thumb ${size === 'l' ? 'thumb-l' : ''}`} title={!src || failed ? 'No photo on file' : undefined}>
      {src && !failed ? (
        <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <ImageOff size={size === 'l' ? 24 : 18} aria-label="No photo on file" />
      )}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (t: T) => void; label: string }) {
  const strip = useTabStrip(value);
  return (
    <KitTabs value={value} onValueChange={next => onChange(next as T)} className="min-w-0">
      <TabsList
        ref={strip.ref}
        {...strip.attrs}
        aria-label={label}
        className="tabs tab-strip h-auto max-w-full justify-start overflow-x-auto no-scrollbar"
      >
        {tabs.map(t => (
          <TabsTrigger
            key={t.id}
            value={t.id}
            id={`tab-${t.id}`}
            aria-controls={`panel-${t.id}`}
            data-tap="inline"
            className="tab min-h-8 flex-auto gap-1.5 px-2.5 max-sm:px-1.5 focus-visible:ring-offset-0"
          >
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </KitTabs>
  );
}

/** Filters keep pressed-button semantics and the same moving selection as the rest of the OS. */
export function Segmented<T extends string>({ options, value, onChange, label, className }: { options: { id: T; label: ReactNode; count?: number }[]; value: T; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <KitSegmented
      aria-label={label}
      value={value}
      onChange={onChange}
      size="compact"
      className={className}
      options={options.map(o => ({
        value: o.id,
        label: o.count == null ? o.label : (
          <span className="seg-summary">
            {o.label}
            <span className="seg-count">{o.count}</span>
          </span>
        ),
      }))}
    />
  );
}

/** Inline list of server validation issues. */
export function IssueList({ error }: { error: unknown }) {
  if (!(error instanceof ApiError) || !error.issues.length) return null;
  return (
    <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
      {error.issues.slice(0, 8).map((i, n) => (
        <li key={n}>
          {i.path && <span className="mono">{i.path}: </span>}
          {i.message}
        </li>
      ))}
    </ul>
  );
}
