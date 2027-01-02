import { MODULE_HOME } from '@/lib/module-home';

// Reuse the sidebar's route groups. In particular, CRM spans several URL prefixes,
// and the Projects app (/jobs) is separate from CRM's /projects directory.
const homes = Object.values(MODULE_HOME);
const landingAliases = new Set([
  '/proposals', '/proposals/dashboard', '/inventory/search',
  '/calculator/origin', '/calculator/origin/dashboard', '/calculator/kgear', '/origin', '/origin/dashboard', '/kgear',
]);

function pathname(path: string) {
  return path.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
}

/** Stable group for a shell history entry, including when a module redirects to its default page. */
export function appRoot(path: string): string {
  const page = pathname(path);
  const [, section, key] = page.split('/');
  if (section === 'm') return Object.hasOwn(MODULE_HOME, key) ? appRoot(MODULE_HOME[key].href) : page;
  if (section === 'admin' || section === 'job-settings') return '/settings';
  return homes.find(home => home.paths.includes('/' + section))?.href ?? '/' + section;
}

// Only use a list as a parent where that URL is routable. E.g. /jobs/projects
// and /service/tickets aren't pages, even though their record URLs are.
const lists = new Set([
  '/sign/documents', '/inventory/low-stock', '/protrack/returns', '/purchasing/orders',
  '/service/contracts', '/service/sites', '/service/check-ins',
  '/onboarding/library', '/onboarding/help', '/onboarding/people', '/onboarding/content',
  '/proposals/studio', '/proposals/consultations', '/proposals/quotes', '/proposals/projects', '/proposals/history',
  '/admin/data-move',
]);

/** null means open the sidebar. Otherwise this is the fallback when there's no prior in-app entry. */
export function backTarget(path: string): string | null {
  const page = pathname(path);
  const root = appRoot(page);
  if (page.startsWith('/settings/notifications/')) return '/settings/notifications';
  if (page.startsWith('/activity/')) {
    const key = page.split('/')[2];
    if (key === 'missioncontrol') return '/inbox';
    if (['invoices','payments','accounting'].includes(key)) return '/' + key;
    return Object.hasOwn(MODULE_HOME, key) ? MODULE_HOME[key].href : '/settings';
  }
  const url = path.split('#', 1)[0];
  const search = url.indexOf('?');
  const query = new URLSearchParams(search < 0 ? '' : url.slice(search));
  if (page === '/settings/finance' && ['payments', 'reminders'].includes(query.get('section') ?? '')) return page;
  if (page === '/messages' && query.has('room')) {
    return query.has('thread') ? '/messages?room=' + encodeURIComponent(query.get('room')!) : '/messages';
  }
  // Invoice previews can be opened from any screen. Preserve that screen's tabs, filters and anchor.
  if (/^(copy|live):.+/.test(query.get('invoicePreview') ?? '')) {
    query.delete('invoicePreview');
    return url.slice(0, search) + (query.size ? '?' + query : '') + path.slice(url.length);
  }
  // These query parameters select actual subpages. Search terms, filters and sort order don't.
  if (page === '/conduit') {
    const project = query.get('project');
    return project ? '/jobs/projects/' + encodeURIComponent(project) : '/more';
  }
  if (page === '/purchasing' && query.get('client')) return '/purchasing';
  if ((page === '/jobs/settings' && query.get('section')) || page === '/jobs/admin/audit') return '/jobs/settings';
  if (page === '/pipeline') {
    if (query.get('inquiry')) return '/pipeline?inquiries=all';
    if (query.get('inquiries')) return page;
  }
  if (page === '/photos' && ['jobId', 'customerId', 'tag'].some(key => query.has(key))) return page;
  if (page === '/payments' && query.get('payment')) return page;
  if (page === '/jobs/field-reports') {
    // Editing, reading and listing are distinct screens on the same pathname.
    if (query.has('edit') || query.has('report')) {
      query.delete(query.has('edit') ? 'edit' : 'report');
      return page + (query.size ? '?' + query : '');
    }
    const project = query.get('projectId');
    if (project) return '/jobs/projects/' + encodeURIComponent(project);
    if (query.has('jobId') || query.has('customerId')) return page;
  }
  if (page === '/inventory/staging') {
    const project = query.get('projectId');
    if (project && query.get('itemId')) return page + '?projectId=' + encodeURIComponent(project);
    if (project || query.get('itemId')) return page;
    return '/inventory/reservations';
  }
  if (page === '/inventory/reservations' && query.get('projectId')) return page;

  if (page === '/feedback') return '/';
  if (root === page || landingAliases.has(page) || page.startsWith('/m/')) return null;
  if (page.startsWith('/projects/')) return '/projects';
  if (page.startsWith('/files/customer/')) return '/files/customers';
  if (page.startsWith('/calculator/origin/') || page.startsWith('/origin/')) return '/calculator/origin';
  if (page.startsWith('/inventory/location/')) {
    const [, , , location, folder] = page.split('/');
    return folder ? '/inventory/location/' + location : '/inventory/inventory';
  }
  const list = page.split('/').slice(0, 3).join('/');
  return list !== page && lists.has(list) ? list : root;
}
