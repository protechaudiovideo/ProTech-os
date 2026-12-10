// Snap AV reader (BAL-015 – BAL-018). IBM WebSphere Commerce site.
//
// Login (A-BAL-23): ProTech's Notion SOP "SnapAV (ADI) Dealer Ordering: How We Do It" says never to use
// /shop/LogonForm ("it fails with incorrect logon ID or password") and to use the header Login dropdown instead.
// The Replit app filled /shop/LogonForm after the redirect, a likely cause of its Snap AV failures. Now:
//  1. with a saved login, open the balance page; if it shows, there is nothing to log in;
//  2. otherwise open the home page, open the header "Log In" menu, fill ITS logonId / logonPassword fields and
//     submit, then open the balance page. LogonForm is never filled.
// Reading: the "Account Balance" grid (labels in one column, values in the next, BAL-016), the "Account Activity"
// table (BAL-017) and the saved-card dropdown (BAL-018), all on AjaxTermsBalance.
import type { ElementHandle } from 'puppeteer-core';
import type { SiteData, SiteInvoice } from '@shared/balances/types';
import { ReaderError } from '../errors';
import { parseSnapAvBalance, parseSnapAvCards, parseSnapAvRows } from '../parse';
import type { ReaderContext } from './types';

export const SNAPAV_BALANCE_PATH = '/shop/AjaxTermsBalance?catalogId=10010&currentSelection=termBalanceSlct&storeId=10151&langId=-1';

const onBalancePage = (url: string) => /AjaxTermsBalance/i.test(url) && !/LogonForm/i.test(url);

/** Logs in through the header menu (never /shop/LogonForm). */
async function headerLogin(ctx: ReaderContext) {
  const p = ctx.portal;
  p.step('login: open home page');
  await p.goto('/');
  await p.settle(8_000);
  await p.dismissCookieBanner();
  await p.checkVerification();

  p.step('login: open the header Log In menu');
  let user = await p.firstVisible('input[name="logonId"]', 300);
  if (!user) {
    const toggle = await p.byText('header a, header button, nav a, nav button, [class*="header" i] a, [class*="header" i] button, a, button', /^(log ?in|sign ?in)(\s*(\/|or)\s*register)?$/i, 15_000);
    if (!toggle) throw new ReaderError('page_changed', 'The "Log In" link in the Snap AV header was not found.', 'header "Log In" link');
    await toggle.click();
    await p.pause(400, 900);
    user = await p.firstVisible('input[name="logonId"]', 10_000);
  }
  if (!user) throw new ReaderError('page_changed', 'The header login form did not open.', 'input[name="logonId"] (header)');
  const pass = (await user.evaluateHandle((el) => {
    const scope = el.closest('form') ?? document;
    return scope.querySelector('input[name="logonPassword"], input[type="password"]');
  })).asElement() as ElementHandle<Element> | null;
  if (!pass) throw new ReaderError('page_changed', 'The header login form has no password field.', 'input[name="logonPassword"] (header)');

  p.step('login: fill the header form');
  await p.typeInto(user, ctx.credentials.username);
  await p.pause(300, 700);
  await p.typeInto(pass, ctx.credentials.password);
  await p.pause(300, 700);
  await ctx.beforeLogin();
  p.step('login: submit');
  await Promise.all([
    p.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 * p.scale }).catch(() => undefined),
    pass.press('Enter'),
  ]);
  await p.settle();
  await p.dismissCookieBanner();
  await p.checkVerification();
  if (await p.isVisible('input[name="logonPassword"]', 800)) {
    const err = await p.loginErrorText();
    throw new ReaderError('login_refused', `Snap AV refused the login${err ? `: ${err}` : '.'}`);
  }
}

/** Ends on the logged-in AjaxTermsBalance page (also used by the payment driver). */
export async function openSnapAvBalance(ctx: ReaderContext) {
  const p = ctx.portal;
  if (ctx.hasSession) {
    p.step('open balance page (saved login)');
    await p.goto(SNAPAV_BALANCE_PATH);
    await p.dismissCookieBanner();
    if (onBalancePage(p.page.url()) && !(await p.isVisible('input[name="logonPassword"]', 1_500))) return;
    ctx.log('saved login has expired; logging in');
  }
  await headerLogin(ctx);
  p.step('open balance page');
  await p.goto(SNAPAV_BALANCE_PATH);
  await p.dismissCookieBanner();
  if (!onBalancePage(p.page.url()) || (await p.isVisible('input[name="logonPassword"]', 800))) {
    await p.checkVerification();
    throw new ReaderError('login_refused', 'Snap AV still asked to log in after the login was submitted.');
  }
  ctx.loginConfirmed();
}

async function readInvoiceRows(ctx: ReaderContext): Promise<SiteInvoice[] | null> {
  const rowSets = await ctx.portal.page.evaluate(() => {
    const out: string[][] = [];
    for (const table of Array.from(document.querySelectorAll('table'))) {
      const head = (table.querySelector('thead, tr')?.textContent ?? '').toLowerCase();
      if (!(head.includes('number') && head.includes('issue date') && head.includes('remaining'))) continue;
      out.push(Array.from(table.querySelectorAll('tr')).map((tr) => (tr as HTMLElement).innerText ?? tr.textContent ?? ''));
    }
    return out;
  });
  if (!rowSets.length) return null;
  for (const rows of rowSets) {
    const parsed = parseSnapAvRows(rows);
    if (parsed.length) return parsed;
  }
  return [];
}

export async function readSnapAv(ctx: ReaderContext): Promise<SiteData> {
  const p = ctx.portal;
  await openSnapAvBalance(ctx);

  p.step('read balance');
  if (!(await p.waitForText(/Available Limit/, 30_000))) {
    await p.checkLoginForm();
    throw new ReaderError('page_changed', 'The Account Balance grid (Credit Limit … Available Limit) was not found.', 'text "Available Limit"');
  }
  const balance = parseSnapAvBalance(await p.text());
  if (balance.balanceDueCents === null && balance.creditLimitCents === null && balance.availableCreditCents === null) {
    throw new ReaderError('page_changed', 'The Account Balance grid had no amounts.', 'Account Balance values');
  }

  p.step('read open invoices');
  const invoices = await readInvoiceRows(ctx);
  if (invoices === null) ctx.log('Account Activity table not found; invoice list left empty');

  p.step('read saved cards');
  const options = await p.page
    .$$eval('select#termsbalance-cc-dropdown option', (opts) => opts.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })))
    .catch(() => []);

  return {
    balanceDueCents: balance.balanceDueCents,
    creditLimitCents: balance.creditLimitCents,
    availableCreditCents: balance.availableCreditCents,
    invoices: invoices ?? [],
    paymentMethods: parseSnapAvCards(options),
    creditMemos: [],
  };
}
