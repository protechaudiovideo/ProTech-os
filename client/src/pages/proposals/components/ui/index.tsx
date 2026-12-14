import * as RDialog from '@radix-ui/react-dialog';
import { portalContainer } from '../../lib/portal';
import * as RMenu from '@radix-ui/react-dropdown-menu';
import { AlertTriangle, CheckCircle2, ImageOff, Info, Loader2, RefreshCw, X, FlaskConical, Inbox } from 'lucide-react';
import {
  forwardRef,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { formatCents } from '@shared/proposals/money';
import { ApiError, errorMessage } from '../../lib/api';
import { useTabStrip } from '@/components/page-chrome';
import { PageHeader as DsPageHeader, type HeadlineNumber, type PageAction } from '@/components/ds';

export { useToast, ToastProvider } from './Toast';

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------
type BtnVariant = 'default' | 'primary' | 'ghost' | 'danger' | 'signal';
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 's' | 'm' | 'l';
  icon?: ReactNode;
  pending?: boolean;
  iconOnly?: boolean;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'm', icon, pending, iconOnly, className = '', children, disabled, type = 'button', ...rest },
  ref,
) {
  const cls = ['btn', variant !== 'default' ? `btn-${variant}` : '', size !== 'm' ? `btn-${size}` : '', iconOnly ? 'btn-icon' : '', className].filter(Boolean).join(' ');
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || pending} aria-busy={pending || undefined} {...rest}>
      {pending ? <Loader2 className="spin" aria-hidden /> : icon}
      {children}
    </button>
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
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field ${className}`}>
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
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { sizeVariant?: 's' | 'm' }>(function Input(
  { className = '', sizeVariant = 'm', ...rest },
  ref,
) {
  return <input ref={ref} className={`input ${sizeVariant === 's' ? 'input-s' : ''} ${className}`} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className = '', ...rest }, ref) {
  return <textarea ref={ref} className={`textarea ${className}`} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { sizeVariant?: 's' | 'm' }>(function Select(
  { className = '', sizeVariant = 'm', children, ...rest },
  ref,
) {
  return (
    <select ref={ref} className={`select input ${sizeVariant === 's' ? 'input-s' : ''} ${className}`} {...rest}>
      {children}
    </select>
  );
});

export function Checkbox({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" {...rest} />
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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal container={portalContainer()}>
        <RDialog.Overlay className="dialog-overlay" />
        <RDialog.Content className={`dialog ${wide ? 'wide' : ''}`} aria-describedby={description ? undefined : undefined}>
          <div className="dialog-head">
            <div>
              <RDialog.Title asChild>
                <h2>{title}</h2>
              </RDialog.Title>
              {description ? (
                <RDialog.Description className="muted small" style={{ marginTop: 4 }}>
                  {description}
                </RDialog.Description>
              ) : (
                <RDialog.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</RDialog.Description>
              )}
            </div>
            <RDialog.Close asChild>
              <button className="btn btn-ghost btn-icon btn-s" aria-label="Close dialog">
                <X aria-hidden />
              </button>
            </RDialog.Close>
          </div>
          {children && <div className="dialog-body">{children}</div>}
          {footer && <div className="dialog-foot">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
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
    <RMenu.Root>
      <RMenu.Trigger asChild>{trigger}</RMenu.Trigger>
      <RMenu.Portal container={portalContainer()}>
        <RMenu.Content className="menu" align={align} sideOffset={6}>
          {items.map((it, i) => (
            <div key={i}>
              {it.separatorBefore && <RMenu.Separator className="menu-sep" />}
              <RMenu.Item className="menu-item" disabled={it.disabled} onSelect={it.onSelect}>
                {it.icon}
                {it.label}
              </RMenu.Item>
            </div>
          ))}
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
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
      <div className="grow">
        {title && <div className="banner-title">{title}</div>}
        {children && <div>{children}</div>}
      </div>
      {action}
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
        <a className="btn btn-primary" href="/login">
          Sign in
        </a>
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

/**
 * The page title (D-45 redesign): Proposals' pages use the shell's one PageHeader (client/src/components/ds), so the
 * title, context line, headline numbers and primary action look as they do in every other module. `sub` is the
 * context line; what used to be an eyebrow follows it. `primaryAction` is a blue button on desktop; on phones the
 * page shows the same action as the + button (useFab), so it is hidden there.
 */
export function PageHeader({
  title,
  sub,
  actions,
  eyebrow,
  stats,
  primaryAction,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  stats?: ReadonlyArray<HeadlineNumber>;
  primaryAction?: PageAction;
}) {
  const description = sub && eyebrow ? (
    <>
      {sub}
      <span className="block">{eyebrow}</span>
    </>
  ) : (sub ?? eyebrow);
  return <DsPageHeader title={title} description={description} actions={actions} stats={stats} primaryAction={primaryAction} className="fl-page-header" />;
}

export function Money({ cents, whole, className = '' }: { cents: number; whole?: boolean; className?: string }) {
  return <span className={`money ${className}`}>{formatCents(cents, { whole })}</span>;
}

export function Badge({ tone = 'neutral', children, plain }: { tone?: 'neutral' | 'primary' | 'signal' | 'danger' | 'success' | 'info' | 'test'; children: ReactNode; plain?: boolean }) {
  return <span className={`badge ${tone !== 'neutral' ? `badge-${tone}` : ''} ${plain ? 'plain' : ''}`}>{children}</span>;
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
  // Phones: the row scrolls sideways with an edge fade and keeps the open tab in view (UI-032).
  const strip = useTabStrip(value);
  return (
    <div ref={strip.ref} {...strip.attrs} className="tabs tab-strip" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={value === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          className="tab"
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
              onChange(next.id);
              document.getElementById(`tab-${next.id}`)?.focus();
            }
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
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
