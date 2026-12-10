// Snap One Partner Store reader (BAL-019 – BAL-022). React storefront.
//
// /profile/invoices/ is behind a Cloudflare bot check when opened directly, but loads when reached by clicking
// "My invoices" on /profile/, so the reader always clicks the link (and only opens the page directly as a last
// resort, as the app did). The site shows no balance: it is the sum of every invoice's outstanding amount. The app
// stopped at the first $0.00 invoice (A-BAL-07); now every page is read ("Show next 10" until it is gone, at most
// 20 clicks) and every outstanding amount is added. No credit limit on the site: Ben's $35,000 line (BAL-021).
// No due dates: Net 30 from the issue date (BAL-022).
import type { SiteData } from '@shared/balances/types';
import { SNAPONE_CREDIT_LIMIT_CENTS, SNAPONE_NET_DAYS } from '../config';
import { ReaderError } from '../errors';
import { parseSnapOneRows, snapOneBalance } from '../parse';
import type { ReaderContext } from './types';

const SHOW_MORE_LIMIT = 20;
const INVOICE_LINKS = [
  'a[href$="/profile/invoices/"]',
  'a[href$="/profile/invoices"]',
  'a[href*="profile/invoices"]',
];

async function login(ctx: ReaderContext) {
  const p = ctx.portal;
  // Open the login page itself: the redirect can land on a half-hydrated React route whose submit isn't wired.
  p.step('login: open login page');
  await p.goto('/profile/login');
  await p.dismissCookieBanner();
  await p.checkVerification();
  const email = await p.need('input[name="email"]', 45_000, 'the login email field');
  const pass = await p.need('input[name="password"]', 5_000, 'the login password field');
  p.step('login: fill');
  await p.typeInto(email, ctx.credentials.username);
  await p.pause(300, 700);
  await p.typeInto(pass, ctx.credentials.password);
  await p.pause(300, 700);
  await ctx.beforeLogin();
  p.step('login: submit');
  await Promise.all([
    p.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20_000 * p.scale }).catch(() => undefined),
    pass.press('Enter'),
  ]);
  await p.settle();
  await p.checkVerification();
  if (await p.isVisible('input[name="password"]', 800)) {
    const err = await p.loginErrorText();
    throw new ReaderError('login_refused', `Snap One refused the login${err ? `: ${err}` : '.'}`);
  }
}

export async function readSnapOne(ctx: ReaderContext): Promise<SiteData> {
  const p = ctx.portal;
  p.step('open profile');
  await p.goto('/profile/');
  await p.dismissCookieBanner();
  if (await p.isVisible('input[name="email"]', 1_500)) {
    if (ctx.hasSession) ctx.log('saved login has expired; logging in');
    await login(ctx);
    p.step('open profile');
    await p.goto('/profile/');
    if (await p.isVisible('input[name="password"]', 1_500)) {
      await p.checkVerification();
      throw new ReaderError('login_refused', 'Snap One still asked to log in after the login was submitted.');
    }
    ctx.loginConfirmed();
  }
  await p.settle();

  p.step('open My invoices');
  let link = await p.byText('a', /^my invoices$/i, 5_000);
  if (!link) link = await p.byText('a', /invoices/i, 1_000);
  for (const sel of INVOICE_LINKS) {
    if (link) break;
    link = await p.firstVisible(sel, 500);
  }
  if (link) {
    await p.pause(300, 800);
    await Promise.all([p.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15_000 * p.scale }).catch(() => undefined), link.click()]);
  } else {
    ctx.log('"My invoices" link not found; opening the invoices page directly');
    await p.goto('/profile/invoices/');
  }
  await p.challengeCleared();
  await p.settle();

  p.step('read invoices');
  const found = await p.waitForText(/INV-\d+|no invoices|you have no invoices|no results found/i, 30_000);
  if (!found) {
    await p.checkVerification();
    await p.checkLoginForm();
    throw new ReaderError('page_changed', 'The invoices list did not appear.', 'invoice rows (INV-…)');
  }

  for (let clicks = 0; clicks < SHOW_MORE_LIMIT; clicks++) {
    const more = await p.byText('button, a', /^show next/i, 1_000);
    if (!more) break;
    const before = ((await p.text()).match(/INV-\d+/g) ?? []).length;
    await more.click();
    p.step(`read invoices: page ${clicks + 2}`);
    try {
      await p.page.waitForFunction(
        (n: number) => ((document.body?.innerText ?? '').match(/INV-\d+/g) ?? []).length > n,
        { timeout: 10_000 * p.scale, polling: 200 },
        before,
      );
    } catch {
      break; // nothing more loaded
    }
  }

  const rows = parseSnapOneRows(await p.text());
  const { balanceDueCents, invoices } = snapOneBalance(rows, SNAPONE_NET_DAYS);
  return {
    balanceDueCents,
    creditLimitCents: SNAPONE_CREDIT_LIMIT_CENTS,
    availableCreditCents: Math.max(0, SNAPONE_CREDIT_LIMIT_CENTS - balanceDueCents),
    invoices,
    paymentMethods: [],
    creditMemos: [],
  };
}
