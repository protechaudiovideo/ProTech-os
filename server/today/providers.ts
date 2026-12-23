// The Today cards ProTech OS has data for now (TOD-004..TOD-009). Purchasing, change orders, readiness, daily
// reports and invoices add their own cards with registerTodayProvider when they land.
import { INBOX_TYPE_LABELS, isApprovalType, type InboxType } from '@shared/inbox';
import type { TodayCardItem } from '@shared/today';
import { listInbox } from '../inbox/store';
import { registerTodayProvider } from './registry';
import { status as inquiryStatus } from '../crm/inquiries/feeds';
import { listCalls } from '../crm/call-queue';
import { dueVisits } from '../crm/visits';
import { unsentChangeOrders } from '../lifecycle/change-orders';
import '../lifecycle/report-reminders';
import { missingDailyReports } from '../lifecycle/daily-reports';
import { purchasingToday } from '../purchasing/watch';
import { balanceSites, clockStatus, jobsBetween, lowStockItems, packageExceptions, packagesToday, todayWork, type Staging, unlockedRacks, unmatchedJobLinks } from './sources';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const money = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'numeric', day: 'numeric' });
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

// ---------- Sales callbacks and unassigned inquiries ----------
registerTodayProvider({
  id: 'calls-to-make',
  roles: ['admin', 'project_manager', 'office'],
  module: 'crm', level: 'edit', order: 5,
  async load({ db, principal, today }) {
    const page = await listCalls(db, principal, { scope: 'today', offset: 0, limit: 4 }, today);
    // The web card already loads the live source summary. Include the same
    // warning on the MCP preview so missing sources cannot look like no work.
    const health = principal.via === 'token' ? await inquiryStatus(db).catch(() => null) : null;
    const summary = health
      ? health.sources.filter(s => s.status === 'connected').length + ' of ' + health.sources.length +
        ' sources connected · ' + health.reviewCount + ' inquiries to review'
      : 'Check inquiry sources and unresolved matches before relying on the call count.';
    return {
      title: 'Calls to make', count: page.count, callCounts: page.callCounts,
      tone: page.callCounts.overdue ? 'attention' : 'default',
      items: page.items, wide: true,
      summary,
      href: '/pipeline', linkLabel: 'Pipeline', empty: 'No CRM calls due today.',
    };
  },
});

registerTodayProvider({
  id: 'visit-reviews', roles: ['admin'], module: 'crm', level: 'edit', order: 7,
  async load({ db, principal, today }) {
    const items = await dueVisits(db, principal, today);
    if (!items.length) return null;
    return {
      title: 'Consultation follow-up', count: items.length, tone: 'attention',
      summary: 'Missed or canceled visits. Nothing has been sent.',
      items: items.slice(0, 5), href: '/proposals/opportunities', linkLabel: 'Opportunities', empty: 'No visits to review.',
    };
  },
});

// ---------- Decisions waiting (Ben) ----------
registerTodayProvider({
  id: 'inbox',
  roles: ['admin', 'project_manager', 'technician', 'office'],
  module: 'missioncontrol',
  level: 'view',
  order: 10,
  async load({ db }) {
    const { items, open } = await listInbox(db, { status: 'open', limit: 200 });
    const byType = new Map<string, number>();
    for (const it of items) byType.set(it.type, (byType.get(it.type) ?? 0) + 1);
    const approvals = items.filter((i) => isApprovalType(i.type)).length;
    const summary = [...byType.entries()]
      .sort((a, b) => Number(isApprovalType(b[0])) - Number(isApprovalType(a[0])))
      .map(([t, n]) => `${n} ${INBOX_TYPE_LABELS[t as InboxType].toLowerCase()}${n === 1 ? '' : 's'}`).join(' · ');
    // Approvals first, then the oldest questions.
    const shown = [...items].sort((a, b) => Number(b.needsPerson) - Number(a.needsPerson)).slice(0, 6);
    return {
      title: 'Decisions waiting',
      count: open,
      summary: open ? summary : null,
      tone: approvals ? 'attention' : 'default',
      items: shown.map((i): TodayCardItem => ({
        id: i.id, title: i.title, subtitle: `${i.group} · ${i.typeLabel}`, href: `/inbox?item=${i.id}`,
        badge: i.needsPerson ? 'Approval' : null, tone: i.needsPerson ? 'attention' : 'default',
      })),
      href: '/inbox', linkLabel: open > shown.length ? `See all ${open}` : 'Open inbox',
      empty: 'Nothing is waiting for you. Nice.',
      wide: true,
    };
  },
});

// ---------- Clock status (PM, techs) ----------
registerTodayProvider({
  id: 'clock',
  roles: ['project_manager', 'technician', 'office', 'admin'],
  module: 'timeclock',
  order: 2,
  async load({ db, principal }) {
    const s = await clockStatus(db, principal.userId);
    if (!s.linked) return null; // people who do not clock in (no Timeclock employee) get no card
    return {
      title: s.in ? (s.onBreak ? 'On a break' : 'Clocked in') : 'Not clocked in',
      summary: s.in ? `Since ${timeLabel(s.since!)}${s.where ? ` · ${s.where}` : ''}` : 'Clock in when you start work.',
      tone: s.in ? 'good' : 'default',
      items: [],
      action: { label: s.in ? 'Clock out' : 'Clock in', href: '/timeclock' },
      empty: '',
    };
  },
});

const pendingWork = (s: Staging) => s.pending > 0 || !!s.issue;
const stagingText = (s: Staging) => s.pending ? `${plural(s.pending, 'item')} not staged yet`
  : s.issue ?? (s.exempt ? 'No equipment needed for this visit.' : 'Equipment staged');

// ---------- Today's job (techs and PM: address, checklist, equipment without prices) ----------
registerTodayProvider({
  id: 'jobs-today',
  roles: ['technician', 'project_manager'],
  module: 'projects',
  order: 4,
  async load(ctx) {
    const { today, principal } = ctx;
    const jobs = (await todayWork(ctx)).filter(j => j.date === today);
    const items: TodayCardItem[] = [];
    for (const j of jobs) {
      items.push({ id: `job-${j.jobId}`, title: j.name, subtitle: [j.customer, j.address].filter(Boolean).join(' · ') || null, href: `/projects/${j.jobId}` });
      if (j.mapsUrl) items.push({ id: `map-${j.jobId}`, title: 'Directions', subtitle: j.address, href: j.mapsUrl });
      else if (j.siteReview) items.push({ id: `site-${j.jobId}`, ...j.siteReview, tone: 'attention' });
      if (j.listId) items.push({ id: `list-${j.jobId}`, title: 'Checklist and materials list', subtitle: plural(j.lines, 'line'), href: `/jobs/projects/${j.listId}` });
      const scoped = j.visits.includes(today);
      items.push({
        id: `equipment-${j.jobId}`, title: scoped ? 'Equipment for today’s visits' : 'Equipment for this job',
        subtitle: stagingText(j.daily), href: `/projects/${j.jobId}?tab=${scoped ? 'readiness' : 'equipment'}`,
        tone: pendingWork(j.daily) ? 'attention' : j.daily.exempt ? 'default' : 'good',
      });
    }
    return {
      title: jobs.length > 1 ? "Today's jobs" : "Today's job",
      items,
      action: principal.access.projects === 'edit' || principal.access.projects === 'manage' ? { label: 'Open My Day', href: '/my-day' } : null,
      empty: 'No job on the schedule today.',
      wide: true,
    };
  },
});

// ---------- Jobs this week (Ben, Mike) ----------
registerTodayProvider({
  id: 'jobs-week',
  roles: ['admin', 'project_manager'],
  module: 'projects',
  order: 20,
  async load(ctx) {
    const jobs = await todayWork(ctx);
    const today = ctx.today;
    const upcoming = jobs.filter(j => j.date >= today);
    const toStage = upcoming.reduce((n, j) => n + j.weekly.pending, 0);
    const review = upcoming.filter(j => j.weekly.issue && !j.weekly.pending).length;
    const staged = upcoming.filter(j => !j.weekly.exempt && !pendingWork(j.weekly)).length;
    const summary = [
      toStage && `${plural(toStage, 'item')} still to stage`,
      review && `${plural(review, 'job')} to check`,
    ].filter(Boolean).join(' · ');
    return {
      title: 'Jobs this week',
      count: jobs.length,
      summary: summary || (staged ? `Equipment staged for ${plural(staged, 'job')}`
        : upcoming.length ? 'No equipment needed for the remaining visits.' : null),
      tone: summary ? 'attention' : 'default',
      items: jobs.map((j) => ({
        id: j.jobId + j.date, title: j.name,
        subtitle: [j.date === today ? 'Today' : dayLabel(j.date), j.customer, j.siteReview?.title].filter(Boolean).join(' · '),
        href: j.siteReview?.href ?? `/projects/${j.jobId}`, badge: j.weekly.pending ? `${j.weekly.pending} to stage` : j.weekly.badge,
        tone: (j.siteReview || pendingWork(j.weekly)) && j.date >= today ? 'attention' : 'default',
      })),
      href: '/jobs', linkLabel: 'All jobs',
      empty: 'No jobs are dated this week.',
    };
  },
});

// ---------- Packages today and package problems ----------
registerTodayProvider({
  id: 'packages',
  roles: ['admin', 'project_manager', 'technician'],
  module: 'protrack',
  order: 30,
  async load({ db, today }) {
    const [arriving, problems] = await Promise.all([packagesToday(db, today), packageExceptions(db)]);
    const items: TodayCardItem[] = [
      ...problems.map((p) => ({ id: `x-${p.id}`, title: p.name, subtitle: [p.carrier.toUpperCase(), p.po].filter(Boolean).join(' · '), href: `/protrack?q=${encodeURIComponent(p.tracking)}`, badge: 'Problem', tone: 'attention' as const })),
      ...arriving.filter((p) => !problems.some((x) => x.id === p.id)).map((p) => ({
        id: p.id, title: p.name, subtitle: [p.carrier.toUpperCase(), p.po].filter(Boolean).join(' · '), href: `/protrack?q=${encodeURIComponent(p.tracking)}`,
        badge: p.status === 'delivered' ? 'Delivered' : p.status === 'out_for_delivery' ? 'Out for delivery' : 'Today',
        tone: p.status === 'delivered' ? 'good' as const : 'default' as const,
      })),
    ];
    return {
      title: 'Packages today',
      count: arriving.length,
      summary: problems.length ? `${plural(problems.length, 'package')} with a carrier problem` : null,
      tone: problems.length ? 'attention' : 'default',
      items: items.slice(0, 8),
      href: '/protrack', linkLabel: 'Open Package Track',
      empty: 'No packages are due today.',
    };
  },
});

// ---------- Low stock ----------
registerTodayProvider({
  id: 'low-stock',
  roles: ['admin', 'project_manager'],
  module: 'inventory',
  order: 40,
  async load({ db }) {
    const rows = await lowStockItems(db, 50);
    const notOrdered = rows.filter((r) => !r.ordered).length;
    return {
      title: 'Low stock',
      count: rows.length,
      summary: rows.length ? (notOrdered ? `${plural(notOrdered, 'item')} not ordered yet` : 'All on order') : null,
      tone: notOrdered ? 'attention' : 'default',
      items: rows.slice(0, 6).map((r) => ({
        id: r.id, title: r.name, subtitle: r.location, href: r.locationId ? `/inventory/location/${r.locationId}/${r.folderId}?highlight=${r.id}` : '/inventory/low-stock',
        badge: r.ordered ? 'Ordered' : r.quantity === null ? 'Low' : `${r.quantity} left`, tone: r.ordered ? 'default' as const : 'attention' as const,
      })),
      href: '/inventory/low-stock', linkLabel: 'Low stock list',
      empty: 'Nothing is running low.',
    };
  },
});

// ---------- Racks not locked for this week's jobs ----------
registerTodayProvider({
  id: 'racks',
  roles: ['admin', 'project_manager'],
  module: 'rackbuilder',
  order: 45,
  async load({ db, week }) {
    const jobs = await jobsBetween(db, week.start, week.end);
    const racks = await unlockedRacks(db, [...new Set(jobs.map((j) => j.jobId))]);
    if (!racks.length && !jobs.length) return null;
    return {
      title: 'Racks to lock this week',
      count: racks.length,
      tone: racks.length ? 'attention' : 'good',
      items: racks.map((r) => ({ id: r.id, title: r.name, subtitle: r.jobName, href: `/rack-builder/racks/${r.id}`, badge: 'Not locked' })),
      href: '/rack-builder', linkLabel: 'Rack Builder',
      empty: "Every rack for this week's jobs is locked for install.",
    };
  },
});

// ---------- Vendor balances (Ben: business finances, Account Balances access) ----------
registerTodayProvider({
  id: 'balances',
  roles: ['admin'],
  module: 'balances',
  order: 50,
  async load({ db, today }) {
    const sites = await balanceSites(db, today);
    if (!sites.length) return null;
    const problems = sites.filter((s) => s.problem).length;
    const pastDue = sites.reduce((s, x) => s + x.pastDueCents, 0);
    return {
      title: 'Vendor balances',
      count: null,
      summary: [problems ? `${plural(problems, 'site')} could not be read` : null, pastDue ? `${money(pastDue)} past due` : null].filter(Boolean).join(' · ') || 'All read, nothing past due',
      tone: problems || pastDue ? 'attention' : 'good',
      items: sites.map((s) => ({
        id: s.site, title: s.name,
        subtitle: s.problem ?? (s.dueCents === null ? 'Not read yet' : `${money(s.dueCents)} due${s.pastDueCents ? ` · ${money(s.pastDueCents)} past due` : ''}`),
        href: '/balances', badge: s.problem ? 'Problem' : s.pastDueCents ? 'Past due' : null, tone: s.problem || s.pastDueCents ? 'attention' as const : 'default' as const,
      })),
      href: '/balances', linkLabel: 'Account Balances',
      empty: 'No distributor balances yet.',
    };
  },
});

// ---------- Records not linked to a job ----------
registerTodayProvider({
  id: 'job-links',
  roles: ['admin'],
  module: 'crm',
  level: 'manage',
  order: 60,
  async load({ db }) {
    const { count, items } = await unmatchedJobLinks(db);
    if (!count) return null; // housekeeping: only shown when there is something to do
    return {
      title: 'Records waiting for a job',
      count,
      summary: 'Pick the job for each so it shows on the job page.',
      items: items.map((i) => ({ id: i.id, title: i.label, href: '/crm/job-links' })),
      href: '/crm/job-links', linkLabel: 'Job links',
      empty: 'Every record is linked to its job.',
    };
  },
});

// ---------- Change orders not sent yet (Ben: money) ----------
registerTodayProvider({
  id: 'change-orders',
  roles: ['admin'],
  module: 'crm',
  order: 15,
  async load({ db }) {
    const list = await unsentChangeOrders(db);
    const waiting = list.filter((c) => c.status === 'ready').length;
    const label: Record<string, string> = { draft: 'Draft', ready: 'Waiting for you', approved: 'Approved, not sent' };
    return {
      title: 'Change orders not sent',
      count: list.length,
      summary: list.length ? `${money(list.reduce((s, c) => s + c.totalCents, 0))} in total${waiting ? ` · ${waiting} waiting for you` : ''}` : null,
      tone: list.length ? 'attention' : 'default',
      items: list.slice(0, 6).map((c) => ({
        id: c.id, title: c.jobName, subtitle: [c.customerName, plural(c.lines, 'line'), money(c.totalCents)].filter(Boolean).join(' · '),
        href: `/projects/${c.jobId}?tab=change-orders`, badge: label[c.status] ?? c.status, tone: c.status === 'ready' ? 'attention' as const : 'default' as const,
      })),
      empty: 'Every change order has gone out.',
    };
  },
});

// ---------- Daily reports not in yet today (Ben, Mike) ----------
registerTodayProvider({
  id: 'daily-reports',
  roles: ['admin', 'project_manager'],
  module: 'crm',
  order: 25,
  async load({ db, today }) {
    const missing = await missingDailyReports(db, today);
    return {
      title: 'Daily reports',
      count: missing.length,
      summary: missing.length ? `${plural(missing.length, 'job')} without today's report` : null,
      tone: missing.length ? 'attention' : 'good',
      items: missing.map(m => ({
        id: m.jobId, title: m.jobName,
        subtitle: [m.customerName, m.leadName, m.noteCount ? plural(m.noteCount, 'crew note') : null].filter(Boolean).join(' · '),
        href: `/projects/${m.jobId}?tab=reports`, badge: m.leadName ? 'Report due' : 'Assign lead', tone: 'attention' as const,
      })),
      empty: "Every job being installed today has its report, or none is being installed.",
    };
  },
});

// ---------- Jobs at risk this week: equipment not ready (Ben, Mike) ----------
registerTodayProvider({
  id: 'readiness',
  roles: ['admin', 'project_manager'],
  module: 'projects',
  order: 18,
  async load(ctx) {
    const jobs = (await todayWork(ctx)).filter(j => j.date >= ctx.today);
    const atRisk: TodayCardItem[] = [];
    for (const j of jobs) {
      if (!pendingWork(j.weekly)) continue;
      atRisk.push({
        id: j.jobId, title: j.name,
        subtitle: [j.date === ctx.today ? 'Today' : dayLabel(j.date), j.weekly.issue ?? stagingText(j.weekly)].join(' · '),
        href: `/projects/${j.jobId}`, badge: j.weekly.badge ?? 'Not staged', tone: 'attention',
      });
    }
    if (!jobs.length) return null;
    return {
      title: 'Jobs at risk this week',
      count: atRisk.length,
      summary: atRisk.length ? null : `No outstanding staging checks for ${plural(jobs.length, 'job')}`,
      tone: atRisk.length ? 'attention' : 'good',
      items: atRisk,
      empty: 'No open staging checks on these jobs.',
    };
  },
});

// ---------- Purchasing (Ben, Mike): what to order, check or fix; counts and links, no money ----------
registerTodayProvider({
  id: 'purchasing',
  roles: ['admin', 'project_manager'],
  module: 'purchasing',
  order: 22,
  async load({ db, principal }) {
    const { cards } = await purchasingToday(db, principal);
    const urgent = new Set(['needs_approval', 'mismatches', 'failed', 'date_moved']);
    return {
      title: 'Purchasing',
      count: null,
      tone: cards.some((c) => urgent.has(c.key)) ? 'attention' : 'default',
      items: cards.map((c) => ({ id: c.key, title: c.label, href: c.href, badge: String(c.count), tone: urgent.has(c.key) ? 'attention' as const : 'default' as const })),
      href: '/purchasing', linkLabel: 'Open Purchasing',
      empty: 'Nothing to order or check right now.',
    };
  },
});
