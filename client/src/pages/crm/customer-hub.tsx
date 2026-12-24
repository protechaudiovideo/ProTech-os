// The customer page as the hub (plan 5.11, CRM-HUB-001..010): the tabs that bring each module's records for this
// customer together (Jobs, Proposals, Documents, Messages, Service) and the header's quick actions. Everything here
// is read-only with links into the module that owns the record; a tab or action shows only with that module's
// access, and the server checks it again (server/crm/hub.ts). Prices and invoice amounts come only when the server
// sends them (seesMoney / seesFinances).
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ArrowDownLeft, ArrowUpRight, ExternalLink, FileText, LifeBuoy, Plus, Server } from 'lucide-react';
import { formatPhone } from '@shared/phone';
import { STAGE_LABELS, type OpportunityStage } from '@shared/proposals/constants';
import { CHANNEL_LABELS, PRIORITY_LABELS, TICKET_STATUS_LABELS, planTier, type TicketChannel, type TicketPriority, type TicketStatus } from '@shared/service';
import { PhoneSections } from './common';
import { useIsPhone } from '@/components/ds/use-phone';
import { TabStripNav } from '@/components/page-chrome';
import { LoadError } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './light-card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { day, dateTime, money } from './common';
import { TakePhotosDialogButton } from '../photos/components';

export type HubTab = 'overview' | 'jobs' | 'photos' | 'proposals' | 'documents' | 'files' | 'messages' | 'calls' | 'service' | 'timeline';
export const HUB_TABS: HubTab[] = ['overview', 'jobs', 'photos', 'proposals', 'documents', 'files', 'messages', 'calls', 'service', 'timeline'];

export interface HubCounts { customerId: string; tabs: { jobs: number; proposals: number | null; documents: number | null; messages: number | null; service: number | null; photos?: number | null } }

interface HubJob {
  id: string; name: string; number: string | null; status: string; projectManager: string | null; dtoolsStage: string | null;
  stage: { key: string | null; label: string; done: number; total: number } | null;
  counts: { equipmentLines: number | null; racks: number | null; packages: number | null; timeEntries: number | null };
  priceCents?: number | null;
  invoices?: { totalCents: number; invoicedCents: number; paidCents: number; owedCents: number } | null;
}

type Access = Record<string, string> | undefined;
const level = (a: Access, m: string) => a?.[m] ?? 'none';
export const canOpen = (a: Access, m: string) => level(a, m) !== 'none';
const canWork = (a: Access, m: string) => ['edit', 'manage'].includes(level(a, m));

/** Which hub tabs this person gets (the server answers 403 for the rest). */
export function hubTabs(access: Access, counts: HubCounts['tabs'] | undefined) {
  return [
    { key: 'overview' as const, label: 'Overview', show: true },
    { key: 'jobs' as const, label: 'Jobs', count: counts?.jobs, show: true },
    // Photos (docs/features/photos.md): Photos "view" and Customers "view".
    { key: 'photos' as const, label: 'Photos', count: counts?.photos, show: canOpen(access, 'photos') },
    { key: 'proposals' as const, label: 'Proposals', count: counts?.proposals, show: canOpen(access, 'proposals') },
    { key: 'documents' as const, label: 'Documents', count: counts?.documents, show: canOpen(access, 'sign') || canOpen(access, 'intake') },
    // Files (docs/features/files.md): the customer's folder, the same browser as the Files module.
    { key: 'files' as const, label: 'Files', show: canOpen(access, 'drive') },
    { key: 'messages' as const, label: 'Messages', count: counts?.messages, show: canOpen(access, 'autosms') },
    { key: 'calls' as const, label: 'Calls', show: true },
    { key: 'service' as const, label: 'Service Tickets', count: counts?.service, show: canOpen(access, 'service') },
    { key: 'timeline' as const, label: 'Timeline', show: true },
  ];
}

export function HubNav({ tabs, tab, onTab }: { tabs: ReturnType<typeof hubTabs>; tab: HubTab; onTab: (t: HubTab) => void }) {
  const phone = useIsPhone();
  if (phone) return <PhoneSections<HubTab> label="Customer sections" current={tab} tabs={tabs} choose={onTab} prefix="tab-" />;
  return (
    <TabStripNav activeKey={tab} className="no-scrollbar -mx-1 mb-5 flex gap-1 overflow-x-auto max-md:grid max-md:grid-cols-3 max-md:[&>button]:whitespace-normal max-md:[&>button]:px-1 max-md:[&>button]:min-h-11! border-b pb-px" aria-label="Customer sections">
      {tabs.filter((t) => t.show).map((t) => (
        <button
          key={t.key}
          onClick={() => onTab(t.key)}
          className={cn('whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', tab === t.key ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
          aria-current={tab === t.key ? 'page' : undefined}
          data-testid={`tab-${t.key}`}
        >
          {t.label}{'count' in t && t.count != null ? <span className="ml-1.5 text-xs text-muted-foreground">{t.count}</span> : null}
        </button>
      ))}
    </TabStripNav>
  );
}

// ---------- Quick actions ----------

/** New proposal, New rack (for a chosen job), New service ticket; Start intake and Lead stay on the page. */
export function QuickActions({ customerId, customerName }: { customerId: string; customerName: string }) {
  const { user } = useAuth();
  const access = user?.access as Access;
  const rack = canWork(access, 'rackbuilder');
  const { data } = useQuery<{ jobs: HubJob[] }>({ queryKey: [`/api/crm/customers/${customerId}/jobs`], enabled: rack });
  const jobs = data?.jobs ?? [];
  return (
    <>
      {canWork(access, 'proposals') && (
        // Proposals has no "new for this client" address yet: this opens the new-opportunity form.
        <Button variant="outline" asChild><Link href="/proposals/opportunities?new=1" data-testid="button-customer-new-proposal"><FileText /> New proposal</Link></Button>
      )}
      {rack && jobs.length === 1 && (
        <Button variant="outline" asChild><Link href={`/rack-builder/jobs/${jobs[0]!.id}`} data-testid="button-customer-new-rack"><Server /> New rack</Link></Button>
      )}
      {rack && jobs.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" data-testid="button-customer-new-rack"><Server /> New rack</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-72">
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Which job?</DropdownMenuLabel>
            {jobs.map((j) => (
              <DropdownMenuItem key={j.id} asChild>
                <Link href={`/rack-builder/jobs/${j.id}`} data-testid={`menu-new-rack-${j.id}`}><span className="truncate">{j.name}</span></Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {canWork(access, 'photos') && <TakePhotosDialogButton customer={{ id: customerId, name: customerName }} variant="outline" />}
      {canWork(access, 'service') && (
        <Button variant="outline" asChild>
          <Link href={`/service?new=1&customerId=${customerId}&customerName=${encodeURIComponent(customerName)}`} data-testid="button-customer-new-ticket"><LifeBuoy /> New service ticket</Link>
        </Button>
      )}
    </>
  );
}

// ---------- Tabs ----------

function Empty({ text, testId }: { text: string; testId?: string }) {
  return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground" data-testid={testId}>{text}</CardContent></Card>;
}
const Loading = () => <p className="text-sm text-muted-foreground">Loading…</p>;

function CountLink({ href, label, value, testId }: { href: string; label: string; value: number | null; testId: string }) {
  if (value === null) return null;
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-brand-soft px-3 text-sm text-brand hover:underline" data-testid={testId}>
      <span className="text-muted-foreground">{label}</span> <span className="font-semibold tabular-nums">{value}</span>
    </Link>
  );
}

export function JobsTab({ customerId }: { customerId: string }) {
  const { data, isLoading } = useQuery<{ jobs: HubJob[]; seesMoney: boolean; seesFinances: boolean }>({ queryKey: [`/api/crm/customers/${customerId}/jobs`] });
  if (isLoading || !data) return <Loading />;
  if (!data.jobs.length) return <Empty text="No jobs for this customer yet." testId="text-no-jobs" />;
  return (
    <div className="space-y-3">
      {data.jobs.map((j) => (
        <Card key={j.id} data-testid={`hub-job-${j.id}`}>
          <CardContent className="space-y-2.5 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <Link href={`/projects/${j.id}`} className="font-medium text-primary hover:underline" data-testid={`link-hub-job-${j.id}`}>{j.name}</Link>
                <div className="text-xs text-muted-foreground">{[j.dtoolsStage, j.projectManager && `PM ${j.projectManager}`, j.status === 'active' ? null : j.status].filter(Boolean).join(' · ') || 'Job'}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {j.stage && (
                  <Badge variant={j.stage.key ? 'outline' : 'secondary'} data-testid={`badge-stage-${j.id}`}>
                    {j.stage.label}<span className="ml-1 text-muted-foreground">{j.stage.done} of {j.stage.total}</span>
                  </Badge>
                )}
                {j.priceCents != null && <span className="text-sm tabular-nums" data-testid={`text-job-price-${j.id}`}>{money(j.priceCents)}</span>}
              </div>
            </div>
            {j.stage && (
              <div className="h-1 overflow-hidden rounded-full bg-surface-sunk" aria-hidden>
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((j.stage.done / Math.max(1, j.stage.total)) * 100)}%` }} />
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              <CountLink href={`/projects/${j.id}?tab=equipment`} label="Equipment" value={j.counts.equipmentLines} testId={`count-equipment-${j.id}`} />
              <CountLink href={`/rack-builder/jobs/${j.id}`} label="Racks" value={j.counts.racks} testId={`count-racks-${j.id}`} />
              <CountLink href={`/projects/${j.id}?tab=packages`} label="Packages" value={j.counts.packages} testId={`count-packages-${j.id}`} />
              <CountLink href={`/projects/${j.id}?tab=time`} label="Time entries" value={j.counts.timeEntries} testId={`count-time-${j.id}`} />
            </div>
            {j.invoices !== undefined && (
              <div className="text-xs text-muted-foreground" data-testid={`text-job-invoices-${j.id}`}>
                {j.invoices
                  ? <>Invoiced {money(j.invoices.invoicedCents)} of {money(j.invoices.totalCents)} · paid {money(j.invoices.paidCents)} · owed <span className="font-medium text-foreground">{money(j.invoices.owedCents)}</span></>
                  : 'No invoice schedule yet.'}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

interface HubProposals {
  opportunities: Array<{ id: string; name: string; stage: string; targetDate: string | null; updatedAt: string | null; latestQuote: { id: string; number: string; version: number; status: string; totalCents: number } | null }>;
  projects: Array<{ id: string; number: string; name: string; status: string; contractCents: number; updatedAt: string | null }>;
}
const QUOTE_STATUS: Record<string, string> = { open: 'Draft', presented: 'Presented', accepted: 'Accepted', declined: 'Declined' };
const PROJECT_STATUS: Record<string, string> = { planning: 'Planning', in_progress: 'In progress', complete: 'Complete' };

export function ProposalsTab({ customerId }: { customerId: string }) {
  const { data, isLoading } = useQuery<HubProposals>({ queryKey: [`/api/crm/customers/${customerId}/proposals`] });
  if (isLoading || !data) return <Loading />;
  if (!data.opportunities.length && !data.projects.length) return <Empty text="No proposals for this customer yet." testId="text-no-proposals" />;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Opportunities and proposals</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {data.opportunities.length === 0 && <p className="text-muted-foreground">None.</p>}
          {data.opportunities.map((o) => (
            <div key={o.id} className="rounded-md border px-3 py-2" data-testid={`hub-opportunity-${o.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/proposals/opportunities?focus=${encodeURIComponent(o.id)}`} className="font-medium hover:underline">{o.name}</Link>
                <Badge variant="outline">{STAGE_LABELS[o.stage as OpportunityStage] ?? o.stage}</Badge>
              </div>
              {o.latestQuote ? (
                <Link href={`/proposals/quotes/${encodeURIComponent(o.latestQuote.id)}`} className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground hover:underline" data-testid={`link-quote-${o.latestQuote.id}`}>
                  <span>Proposal {o.latestQuote.number}, version {o.latestQuote.version}</span>
                  <span>· {QUOTE_STATUS[o.latestQuote.status] ?? o.latestQuote.status}</span>
                  <span className="tabular-nums">· {money(o.latestQuote.totalCents)}</span>
                  <ExternalLink className="size-3" />
                </Link>
              ) : <p className="mt-1 text-xs text-muted-foreground">No proposal written yet.</p>}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Accepted projects</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {data.projects.length === 0 && <p className="text-muted-foreground">None yet.</p>}
          {data.projects.map((x) => (
            <Link key={x.id} href={`/proposals/projects/${encodeURIComponent(x.id)}`} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 hover:bg-accent" data-testid={`hub-proposal-project-${x.id}`}>
              <span className="min-w-0 truncate font-medium">{x.name}</span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground"><span className="tabular-nums">{money(x.contractCents)}</span><Badge variant="outline">{PROJECT_STATUS[x.status] ?? x.status}</Badge></span>
            </Link>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

interface HubDocuments { sign: Array<{ id: string; title: string; status: string; updatedAt: string | null }> | null; intakes: Array<{ id: string; name: string; updatedAt: string | null }> | null }

export function DocumentsTab({ customerId }: { customerId: string }) {
  const { data, isLoading } = useQuery<HubDocuments>({ queryKey: [`/api/crm/customers/${customerId}/documents`] });
  if (isLoading || !data) return <Loading />;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {data.sign && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">Sign documents</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.sign.length === 0 && <p className="text-muted-foreground">None for this customer.</p>}
            {data.sign.map((d) => (
              <Link key={d.id} href={`/sign/documents/${d.id}`} className="flex items-center justify-between gap-2 hover:underline" data-testid={`hub-sign-${d.id}`}>
                <span className="min-w-0 truncate">{d.title}</span><Badge variant="outline">{d.status}</Badge>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}
      {data.intakes && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">Site intakes</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.intakes.length === 0 && <p className="text-muted-foreground">None for this customer.</p>}
            {data.intakes.map((i) => (
              <Link key={i.id} href={`/intake?id=${i.id}`} className="flex items-center justify-between gap-2 hover:underline" data-testid={`hub-intake-${i.id}`}>
                <span className="min-w-0 truncate">{i.name}</span><span className="shrink-0 text-xs text-muted-foreground">{day(i.updatedAt)}</span>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface HubMessages { phones: string[]; messages: Array<{ id: string; phone: string; direction: 'outbound' | 'inbound'; body: string; status: string | null; at: string | null; eventTitle: string | null }> }
const SMS_STATUS: Record<string, string> = {
  queued: 'Waiting', sending: 'Sending', held: 'Held (sending is off)', sent: 'Sent', delivered: 'Delivered', failed: 'Failed', dry_run: 'Test run, not sent', missed: 'Missed',
};

export function MessagesTab({ customerId }: { customerId: string }) {
  const { data, isLoading } = useQuery<HubMessages>({ queryKey: [`/api/crm/customers/${customerId}/messages`] });
  if (isLoading || !data) return <Loading />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground" data-testid="text-message-phones">
        Auto SMS texts to and from {data.phones.length ? data.phones.map((p) => formatPhone(p)).join(', ') : 'this customer (no phone number on file)'}. Read only.
      </p>
      {data.messages.length === 0 ? <Empty text="No texts yet." testId="text-no-messages" /> : (
        <Card>
          <CardContent className="divide-y p-0">
            {data.messages.map((m) => (
              <div key={`${m.direction}-${m.id}`} className={cn('flex gap-3 px-4 py-3 text-sm', m.direction === 'inbound' && 'bg-muted/40')} data-testid={`hub-message-${m.id}`}>
                {m.direction === 'inbound'
                  ? <ArrowDownLeft className="mt-0.5 size-4 shrink-0 text-primary" aria-label="From the customer" />
                  : <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To the customer" />}
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {[m.direction === 'inbound' ? 'From' : 'To', formatPhone(m.phone)].join(' ')}
                    {m.at ? ` · ${dateTime(m.at)}` : ''}
                    {m.status ? ` · ${SMS_STATUS[m.status] ?? m.status}` : ''}
                    {m.eventTitle ? ` · ${m.eventTitle}` : ''}
                  </p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface TicketRow { id: string; number: number; title: string; status: TicketStatus; priority: TicketPriority; channel: TicketChannel; createdAt: string; siteName: string | null }
interface PlanRow { id: string; customerId: string; tier: string; billingPeriod: string; renewalDate: string; status: string; siteName: string | null; priceCents?: number }

export function ServiceTab({ customerId, customerName }: { customerId: string; customerName: string }) {
  const { user } = useAuth();
  const { data: t, isLoading, error, refetch } = useQuery<{ tickets: TicketRow[] }>({ queryKey: [`/api/service/tickets?status=all&customerId=${customerId}`] });
  const { data: p } = useQuery<{ plans: PlanRow[] }>({ queryKey: ['/api/service/plans?status=all'] });
  const { data: agreements } = useQuery<{ contracts: Array<{ id: string; site: string; tier: string; coverage: string }> }>({
    queryKey: [`/api/service/contracts?customerId=${customerId}`],
  });
  if (error) return <LoadError label="service tickets" error={error} retry={() => void refetch()} />;
  if (isLoading || !t) return <Loading />;
  const plans = (p?.plans ?? []).filter((x) => x.customerId === customerId);
  const active = plans.find((x) => x.status === 'active');
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="text-base">Tickets</CardTitle>
          {canWork(user?.access as Access, 'service') && (
            <Button variant="ghost" size="sm" asChild>
              <Link href={`/service?new=1&customerId=${customerId}&customerName=${encodeURIComponent(customerName)}`}><Plus /> New ticket</Link>
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {t.tickets.length === 0 && <p className="text-muted-foreground" data-testid="text-no-tickets">No service tickets.</p>}
          {t.tickets.map((x) => (
            <Link key={x.id} href={`/service/tickets/${x.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 [overflow-wrap:anywhere] hover:bg-accent" data-testid={`hub-ticket-${x.number}`}>
              <span className="min-w-0">
                <span className="font-medium">{x.title}</span>
                <span className="block text-xs text-muted-foreground">{[`Opened ${day(x.createdAt)}`, CHANNEL_LABELS[x.channel], x.siteName].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <Badge variant="outline">{PRIORITY_LABELS[x.priority] ?? x.priority}</Badge>
                <Badge variant={['resolved', 'closed'].includes(x.status) ? 'secondary' : 'default'}>{TICKET_STATUS_LABELS[x.status] ?? x.status}</Badge>
              </span>
            </Link>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Service plan</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm" data-testid="hub-service-plan">{agreements?.contracts.map(c=><Link key={c.id} href={`/service/contracts/${c.id}`} className="block text-brand py-2">{c.site} · {planTier(c.tier)?.name??c.tier} · {c.coverage}</Link>)}
          {active ? (
            <>
              <p className="font-medium">{planTier(active.tier)?.name ?? active.tier}</p>
              <p className="text-muted-foreground">{active.billingPeriod === 'annual' ? 'Billed yearly' : 'Billed monthly'} · renews {day(active.renewalDate)}</p>
              {active.siteName && <p className="text-muted-foreground">{active.siteName}</p>}
              {active.priceCents != null && <p className="tabular-nums">{money(active.priceCents)}</p>}
            </>
          ) : <p className="text-muted-foreground">No active legacy plan.{plans.length ? ` ${plans.length} earlier plan${plans.length === 1 ? '' : 's'}.` : ''}</p>}
          <Link className="mr-4 text-sm text-brand" href={`/service/contracts?customerId=${customerId}`}>Contracts</Link><Link href="/service/plans" className="inline-flex items-center gap-1 pt-1 text-xs text-primary hover:underline">Service plans <ExternalLink className="size-3" /></Link>
        </CardContent>
      </Card>
    </div>
  );
}
