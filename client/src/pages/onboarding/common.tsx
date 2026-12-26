// Shared bits of the Onboarding screens (docs/features/onboarding.md): the section tabs (ModuleTabs, which feed the
// floating navigation on phones), who may do what, rows whose names wrap instead of being cut off, status badges and a
// small, safe Markdown renderer for lesson text (React elements only: no HTML from content is ever injected).
import { Button } from '@/components/ui/button';
import { Fragment, type ComponentType, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  BookOpen, ChevronRight, ClipboardCheck, GraduationCap, HardHat, LifeBuoy, ListChecks, Package, ScrollText, Shield, Users, Wrench,
} from 'lucide-react';
import { ModuleTabs, type ModuleTab } from '@/components/page-chrome';
import { StatusBadge, type StatusTone, toneText } from '@/components/ds';
import { useAuth } from '@/hooks/use-auth';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { OnbReadiness, OnbTaskView } from '@shared/onboarding';

export const errorText = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Please try again.');

export function useOnbAccess() {
  const { user } = useAuth();
  const level = user?.access.onboarding ?? 'none';
  return { mentor: level === 'edit' || level === 'manage', manage: level === 'manage', admin: !!user?.isAdmin, userId: user?.id ?? null };
}

export function OnboardingTabs() {
  const a = useOnbAccess();
  const tabs: ModuleTab[] = [
    { href: '/onboarding', label: 'My training', icon: GraduationCap, active: 'exact', testId: 'tab-onb-home' },
    { href: '/onboarding/people', label: 'People', icon: Users, hidden: !a.mentor, testId: 'tab-onb-people' },
    { href: '/onboarding/reviews', label: 'Reviews', icon: ClipboardCheck, hidden: !a.mentor, testId: 'tab-onb-reviews' },
    { href: '/onboarding/library', label: 'Library', icon: BookOpen, testId: 'tab-onb-library' },
    { href: '/onboarding/tools', label: 'Tools', icon: Wrench, hidden: a.manage, testId: 'tab-onb-tools' },
    { href: '/onboarding/help', label: 'Help', icon: LifeBuoy, testId: 'tab-onb-help' },
  ];
  const more: ModuleTab[] = [
    { href: '/onboarding/tools', label: 'My tools', icon: Wrench, hidden: !a.manage, group: 'Personal', testId: 'tab-onb-tools-more' },
    { href: '/onboarding/equipment', label: 'My equipment', icon: Package, group: 'Personal', testId: 'tab-onb-equipment' },
    { href: '/onboarding/team', label: 'Team', icon: HardHat, group: 'Personal', testId: 'tab-onb-team' },
    { href: '/onboarding/content', label: 'Content', icon: ListChecks, hidden: !a.manage, group: 'Manage', testId: 'tab-onb-content' },
    { href: '/onboarding/policies', label: 'Policies', icon: Shield, hidden: !a.manage, group: 'Manage', testId: 'tab-onb-policies' },
    { href: '/onboarding/audit', label: 'Audit trail', icon: ScrollText, hidden: !a.manage, group: 'Manage', testId: 'tab-onb-audit' },
  ];
  return <ModuleTabs label="Onboarding sections" bleed tabs={tabs} more={more} moreAriaLabel="More onboarding sections" moreTestId="tab-onb-more" />;
}

/** The module's page frame: tabs, then the content at a comfortable reading width. */
export function OnbPage({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('mx-auto', wide ? 'max-w-5xl' : 'max-w-3xl')}>
      <OnboardingTabs />
      {children}
    </div>
  );
}

/** A list row like ListRow, but the title wraps so names are always fully readable (D-48). */
export function Row({ title, meta, icon: Icon, tone = 'neutral', end, badge, href, onClick, testId, children }: {
  title: ReactNode; meta?: ReactNode; /** A status shown under the meta line, so the title keeps the full width. */ badge?: ReactNode; icon?: ComponentType<{ className?: string }>; tone?: StatusTone; end?: ReactNode; href?: string; onClick?: () => void; testId?: string; children?: ReactNode;
}) {
  const body = (
    <>
      {Icon && (
        <span aria-hidden className={cn('mt-0.5 flex shrink-0', toneText[tone])}>
          <Icon className="size-4" />
        </span>
      )}
      <span className="block min-w-0 flex-1">
        <span className="block break-words text-[15px] font-semibold leading-[21px] text-ink">{title}</span>
        {meta && <span className="mt-0.5 block break-words text-small text-ink-muted">{meta}</span>}
        {badge && <span className="mt-1 flex">{badge}</span>}
        {children}
      </span>
      {(end || href || onClick) && (
        <span className="flex shrink-0 items-center gap-1 self-center text-ink-muted">
          {end}
          {(href || onClick) && <ChevronRight aria-hidden className="size-4 opacity-70" />}
        </span>
      )}
    </>
  );
  const cls = cn('flex min-h-11 w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left text-inherit no-underline', (href || onClick) && 'cursor-pointer hover:bg-surface-sunk/60 active:bg-surface-sunk');
  if (href) return <li><Link href={href} className={cls} data-testid={testId}>{body}</Link></li>;
  if (onClick) return <li><Button surface="row" type="button" className={cls} onClick={onClick} data-testid={testId}>{body}</Button></li>;
  return <li><div className={cls} data-testid={testId}>{body}</div></li>;
}

/** Rows in one quiet group: a hairline-separated surface, no heavy box. */
export function Group({ title, action, children, testId, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; testId?: string; className?: string }) {
  return (
    <section className={cn('min-w-0', className)} data-testid={testId}>
      {(title || action) && (
        <div className="flex items-end justify-between gap-3 px-1 pb-1.5 pt-4">
          {title && <h2 className="text-small font-semibold text-ink-muted">{title}</h2>}
          {action}
        </div>
      )}
      <ul data-glass-off="" className="divide-y divide-line overflow-hidden rounded-xl bg-surface shadow-card">{children}</ul>
    </section>
  );
}

export function stepTone(v: Pick<OnbTaskView, 'done' | 'status' | 'waitingOn' | 'overdue' | 'actionable'>): StatusTone {
  if (v.done) return 'ok';
  if (v.overdue) return 'danger';
  if (v.status === 'submitted' || v.status === 'pending_verification') return 'warn';
  if (v.waitingOn && v.waitingOn !== 'prerequisite') return 'warn';
  if (v.status === 'in_progress') return 'info';
  return 'neutral';
}

export function stepBadge(v: OnbTaskView): { tone: StatusTone; text: string } | null {
  if (v.status === 'not_applicable') return { tone: 'neutral', text: 'Not needed' };
  if (v.done) return { tone: 'ok', text: 'Done' };
  if (v.status === 'submitted' || v.status === 'pending_verification') return { tone: 'warn', text: 'Waiting for sign-off' };
  if (v.overdue) return { tone: 'danger', text: 'Overdue' };
  if (v.waitingOn === 'prerequisite') return { tone: 'neutral', text: 'Locked' };
  if (v.waitingOn === 'manager') return { tone: 'warn', text: 'Waiting on manager' };
  if (v.waitingOn === 'mentor') return { tone: 'warn', text: 'With your mentor' };
  if (v.waitingOn) return { tone: 'neutral', text: 'Not ready yet' };
  if (v.status === 'in_progress') return { tone: 'info', text: 'Started' };
  return null;
}

export function StepBadge({ v }: { v: OnbTaskView }) {
  const b = stepBadge(v);
  return b ? <StatusBadge tone={b.tone} testId={`badge-step-${v.itemKey}`}>{b.text}</StatusBadge> : null;
}

export const READINESS_TONE: Record<OnbReadiness, StatusTone> = {
  not_ready: 'neutral', content_complete: 'info', supervised_field_work: 'ok', independent_tasks: 'ok', approval_lapsed: 'warn',
};

export const shortDate = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
export const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** A thin progress bar (no tiles). */
export function Progress({ value, label }: { value: number; label: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunk" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------- Markdown (safe subset)

function safeHref(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch { return null; }
}

/** **bold**, *italic*, `code` and [links](https://…) inside a line. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith('**')) out.push(<strong key={k} className="font-semibold">{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k} className="rounded bg-surface-sunk px-1 text-[0.92em]">{t.slice(1, -1)}</code>);
    else if (t.startsWith('[')) {
      const label = t.slice(1, t.indexOf(']'));
      const href = safeHref(t.slice(t.indexOf('(') + 1, -1));
      out.push(href ? <a key={k} href={href} target="_blank" rel="noreferrer" className="text-brand underline underline-offset-2">{label}</a> : label);
    } else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Md({ children, className }: { children: string | null | undefined; className?: string }) {
  if (!children) return null;
  // A single line break after a heading is enough. Keep headings out of the following paragraph or list.
  const blocks = children.replace(/\r/g, '').replace(/^(#{1,4}[^\S\n]+[^\n]+)\n(?=[^\n])/gm, '$1\n\n').split(/\n{2,}/);
  return (
    <div className={cn('space-y-2.5 text-body text-ink', className)}>
      {blocks.map((b, bi) => {
        const lines = b.split('\n').filter((l) => l.trim());
        if (!lines.length) return null;
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          return <ul key={bi} className="list-disc space-y-1 pl-5">{lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*[-*]\s+/, ''), `${bi}-${li}`)}</li>)}</ul>;
        }
        if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
          return <ol key={bi} className="list-decimal space-y-1 pl-5">{lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*\d+[.)]\s+/, ''), `${bi}-${li}`)}</li>)}</ol>;
        }
        const h = /^(#{1,4})\s+(.*)$/.exec(lines[0]!);
        if (h && lines.length === 1) return <h3 key={bi} className="pt-1 text-heading text-ink">{inline(h[2]!, `${bi}`)}</h3>;
        return <p key={bi}>{lines.map((l, li) => <Fragment key={li}>{li > 0 && <br />}{inline(l, `${bi}-${li}`)}</Fragment>)}</p>;
      })}
    </div>
  );
}

export function Loading() {
  return <p className="py-10 text-center text-small text-ink-muted">Loading…</p>;
}

export function Problem({ error }: { error: unknown }) {
  return <p className="py-10 text-center text-small text-danger" role="alert">{errorText(error)}</p>;
}
