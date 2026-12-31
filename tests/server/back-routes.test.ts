import { describe, expect, it } from 'vitest';
import { MODULE_HOME } from '@/lib/module-home';
import { appRoot, backTarget } from '@/shell/back-routes';

describe('shared back navigation', () => {
  it('reserves every sidebar landing page and its aliases for the drawer', () => {
    for (const [key, { href }] of Object.entries(MODULE_HOME)) {
      // The optional conduit tool returns to its caller, including across apps.
      expect(backTarget(href), href).toBe(key === 'conduit' ? '/more' : null);
      expect(backTarget('/m/' + key), key).toBeNull();
      expect(appRoot('/m/' + key), key).toBe(appRoot(href));
    }
    for (const page of [
      '/', '/my-day', '/inbox', '/settings', '/more', '/invoices', '/payments', '/accounting',
      '/proposals/', '/proposals/dashboard', '/inventory/search', '/calculator/origin/dashboard',
      '/origin', '/kgear', '/protrack?q=UPS', '/customers/?search=Smith', '/inbox?item=42',
    ]) expect(backTarget(page), page).toBeNull();
  });

  it('routes a directly opened conduit plan back to the exact project', () => {
    expect(backTarget('/conduit?project=a%26b')).toBe('/jobs/projects/a%26b');
    expect(backTarget('/conduit')).toBe('/more');
  });

  it('groups alternate prefixes by app, keeping CRM projects separate from jobs', () => {
    expect(appRoot('/projects/1')).toBe('/customers');
    expect(appRoot('/pipeline?inquiry=2')).toBe('/customers');
    expect(appRoot('/jobs/projects/1')).toBe('/jobs');
    expect(appRoot('/admin/users')).toBe('/settings');
    expect(appRoot('/calculator/origin/project-builder')).toBe('/calculator');
    expect(appRoot('/proposals/quotes/42')).toBe('/proposals/overview');
  });

  it.each([
    ['/customers/123?tab=jobs', '/customers'],
    ['/customers/123?tab=jobs&invoicePreview=copy:12&view=all#top', '/customers/123?tab=jobs&view=all#top'],
    ['/invoices?invoicePreview=live%3Aabc', '/invoices'],
    ['/?invoicePreview=live:12', '/'],
    ['/projects/123', '/projects'],
    ['/pipeline?inquiry=123', '/pipeline?inquiries=all'],
    ['/pipeline/?inquiries=review#top', '/pipeline'],
    ['/pipeline', '/customers'],
    ['/jobs/projects/42', '/jobs'],
    ['/jobs/field-reports', '/jobs'],
    ['/jobs/field-reports?projectId=42', '/jobs/projects/42'],
    ['/jobs/field-reports?jobId=10', '/jobs/field-reports'],
    ['/jobs/field-reports?edit=1', '/jobs/field-reports'],
    ['/jobs/field-reports?projectId=42&edit=1', '/jobs/field-reports?projectId=42'],
    ['/jobs/field-reports?customerId=12&report=4', '/jobs/field-reports?customerId=12'],
    ['/jobs/field-reports?report=7&edit=1', '/jobs/field-reports?report=7'],
    ['/inbox/answered', '/inbox'],
    ['/invoices/42', '/invoices'],
    ['/payments?payment=42', '/payments'],
    ['/photos?jobId=12', '/photos'],
    ['/files/customer/42', '/files/customers'],
    ['/admin/data-move/companycam', '/admin/data-move'],
    ['/admin/users', '/settings'],
    ['/inventory/location/warehouse/shelf', '/inventory/location/warehouse'],
    ['/inventory/location/warehouse', '/inventory/inventory'],
    ['/inventory/staging?itemId=12&projectId=a%26b', '/inventory/staging?projectId=a%26b'],
    ['/inventory/staging?projectId=123', '/inventory/staging'],
    ['/inventory/staging', '/inventory/reservations'],
    ['/proposals/history/project/12', '/proposals/history'],
    ['/proposals/quotes/42?tab=engineering', '/proposals/quotes'],
    ['/proposals/quotes', '/proposals/overview'],
    ['/sign/documents/new', '/sign/documents'],
    ['/purchasing/orders/42', '/purchasing/orders'],
    ['/service/tickets/42', '/service'],
    ['/service/contracts/42', '/service/contracts'],
    ['/service/contracts', '/service'],
    ['/onboarding/help/new', '/onboarding/help'],
    ['/calculator/origin/database', '/calculator/origin'],
  ])('takes a deep link from %s to %s without leaving its app', (page, target) => {
    expect(backTarget(page)).toBe(target);
    expect(appRoot(target)).toBe(appRoot(page));
  });
});
