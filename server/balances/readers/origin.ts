// Origin Acoustics reader (BAL-023 – BAL-027). NetSuite SuiteCommerce dealer area, a hash-routed single-page app;
// only these routes off the same ?fragment=balance URL are used (switching the path fragment lands on a 404):
//   #balance      Account Balance pane      #/invoices   open invoices      #creditcards  saved cards
// Login: with a saved login, open the balance page first; without one go straight to /dealer-login/ (probing the
// balance page cold lands on a different SuiteCommerce login form whose fields don't match, BAL-023). The
// post-login redirect drops the #balance hash, so the balance page is always opened again after logging in (BAL-024).
// Credit memos only appear in step 2 of the payment wizard, and only for ticked invoices, so every open invoice is
// ticked, step 2 is read, and the page is left without submitting anything (BAL-027).
import type { ElementHandle } from 'puppeteer-core';
import type { SiteCreditMemo, SiteData, SiteInvoice, SitePaymentMethod } from '@shared/balances/types';
import { extractMoneyCents } from '@shared/balances/money';
import type { Portal } from '../browser';
import { ReaderError } from '../errors';
import { cleanMemoNumber, parseLooseDate, parseOriginBalance } from '../parse';
import type { ReaderContext } from './types';

export const ORIGIN_PATHS = {
  login: '/dealer-login/',
  balance: '/oa-checkout/my_account.ssp?fragment=balance#balance',
  invoices: '/oa-checkout/my_account.ssp?fragment=balance#/invoices',
  cards: '/oa-checkout/my_account.ssp?fragment=balance#creditcards',
};
const BALANCE_TEXT = /Outstanding Balance|Credit Limit|Account Balance/i;
const LOGIN_FIELDS = 'input[name="email"], #login-email, input[type="password"]';
export const ORIGIN_ROW = 'tr.recordviews-selectable-row';

async function login(ctx: ReaderContext) {
  const p = ctx.portal;
  // Don't change the order or the pauses here without proving it on the live site: Origin's WordPress ↔
  // SuiteCommerce handshake is fragile (the app's note).
  p.step('login: open dealer login');
  await p.goto(ORIGIN_PATHS.login);
  await p.settle();
  await p.checkVerification();
  const email = await p.need('input[name="email"], #login-email', 30_000, 'the dealer login email field');
  const pass = await p.need('input[name="password"], #login-password', 5_000, 'the dealer login password field');
  p.step('login: fill');
  await p.typeInto(email, ctx.credentials.username);
  await p.pause(300, 700);
  await p.typeInto(pass, ctx.credentials.password);
  await p.pause(300, 700);
  const submit = (await p.byText('button[type="submit"], input[type="submit"]', /sign in/i, 5_000)) ?? (await p.need('button[type="submit"]', 2_000, 'the Sign In button'));
  await ctx.beforeLogin();
  p.step('login: submit');
  await Promise.all([p.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 * p.scale }).catch(() => undefined), submit.click()]);
  await p.settle();
  await p.pause(1_500, 2_500);
  await p.checkVerification();
  if (/dealer-login/i.test(p.urlPath()) && (await p.isVisible('input[name="password"], #login-password', 800))) {
    const err = await p.loginErrorText();
    throw new ReaderError('login_refused', `Origin refused the login${err ? `: ${err}` : '.'}`);
  }
}

/** Ends on the logged-in Account Balance pane (also used by the payment driver). */
export async function openOriginBalance(ctx: ReaderContext) {
  const p = ctx.portal;
  if (ctx.hasSession) {
    p.step('open balance page (saved login)');
    await p.goto(ORIGIN_PATHS.balance);
    await p.settle();
    if (!(await p.isVisible(LOGIN_FIELDS, 1_500)) && (await p.waitForText(BALANCE_TEXT, 30_000))) return;
    ctx.log('saved login has expired; logging in');
  }
  await login(ctx);
  p.step('open balance page');
  await p.goto(ORIGIN_PATHS.balance);
  await p.settle();
  if (await p.waitForText(BALANCE_TEXT, 30_000)) {
    ctx.loginConfirmed();
    return;
  }
  if (await p.isVisible(LOGIN_FIELDS, 500)) {
    await p.checkVerification();
    throw new ReaderError('login_refused', 'Origin still asked to log in after the login was submitted.');
  }
  throw new ReaderError('page_changed', 'The Account Balance pane did not appear.', 'text "Outstanding Balance"');
}

export async function openOriginInvoices(p: Portal): Promise<boolean> {
  await p.goto(ORIGIN_PATHS.invoices);
  await p.settle();
  const rows = await p.page.waitForFunction(
    (sel: string) => document.querySelector(sel) !== null || /no (open )?invoices|you have no|no records/i.test(document.body?.innerText ?? ''),
    { timeout: 30_000 * p.scale, polling: 250 },
    ORIGIN_ROW,
  ).then(() => true).catch(() => false);
  if (!rows) await p.checkLoginForm();
  await p.pause(600, 1_200);
  return rows;
}

/** Ticks an invoice row's checkbox the way a person would (a real click, then a forced one if that's ignored). */
export async function tick(p: Portal, box: ElementHandle<Element>) {
  await box.click().catch(() => undefined);
  const checked = await box.evaluate((el) => (el as HTMLInputElement).checked);
  if (!checked) await box.evaluate((el) => (el as HTMLInputElement).click());
  await p.pause(150, 400);
}

/** From the ticked invoices: "Make a Payment" → step 1 → Continue → step 2 (review). Nothing is submitted. */
export async function openWizardReview(p: Portal, verifySelection?: () => Promise<void>) {
  p.step('wizard: Make a Payment');
  const payOpen = await p.need('a.invoice-open-list-button-payment[data-type="make-a-payment"]', 30_000, 'the "Make a Payment" button');
  await p.pause(500, 1_000);
  await payOpen.click();
  await p.settle();
  p.step('wizard: step 1 Continue');
  const cont = await p.need('button.payment-wizard-step-button-continue:not([disabled])', 30_000, 'the wizard Continue button');
  await p.pause(700, 1_400);
  await verifySelection?.();
  await cont.click();
  await p.settle();
  p.step('wizard: step 2 review');
  // Origin renders an empty hidden placeholder article next to the real one; wait for a VISIBLE one, then for the
  // rendered module so the credit rows don't race the credit lookup.
  await p.need('article[class*="PaymentWizard"][class*="CreditTransaction"], article[class*="PaymentWizard"][class*="PaymentMethod"]', 30_000, 'the payment review step');
  await p.page.waitForSelector('article[class*="CreditTransaction"][class*="module-rendered"], article[class*="PaymentMethod"][class*="module-rendered"]', { timeout: 15_000 * p.scale }).catch(() => undefined);
  await p.pause(800, 1_400);
}

export interface WizardCreditRow {
  memoNumber: string;
  originalCents: number | null;
  remainingCents: number | null;
  /** amount being drawn on this payment */
  amountCents: number | null;
  checked: boolean;
}

/** The credit-memo rows of the rendered review step (read by data-name, not by label). */
export async function readWizardCredits(p: Portal): Promise<WizardCreditRow[]> {
  const raw = await p.page
    .$$eval('article[class*="CreditTransaction"][class*="module-rendered"] tr.recordviews-selectable-row', (rows) =>
      rows.map((row) => {
        const value = (name: string) => (row.querySelector(`td[data-name="${name}"] .recordviews-selectable-value`)?.textContent ?? '').trim();
        const box = row.querySelector('input.recordviews-selectable-checkbox') as HTMLInputElement | null;
        return {
          title: (row.querySelector('.recordviews-selectable-title')?.textContent ?? row.querySelector('span.tranid')?.textContent ?? '').trim(),
          original: value('original-amount'),
          remaining: value('remaining-amount'),
          amount: value('amount'),
          checked: Boolean(box?.checked),
        };
      }),
    )
    .catch(() => []);
  return raw
    .map((r) => ({
      memoNumber: cleanMemoNumber(r.title),
      originalCents: extractMoneyCents(r.original),
      remainingCents: extractMoneyCents(r.remaining),
      amountCents: extractMoneyCents(r.amount),
      checked: r.checked,
    }))
    .filter((r) => r.memoNumber);
}

async function collectInvoices(ctx: ReaderContext): Promise<SiteInvoice[]> {
  const p = ctx.portal;
  p.step('read open invoices');
  if (!(await openOriginInvoices(p))) {
    ctx.log('open-invoices grid not found; invoice list left empty');
    return [];
  }
  const rows = await p.page.$$eval('tr.recordviews-selectable-row', (trs) =>
    trs.map((tr) => {
      const cell = (contains: string) => {
        for (const td of Array.from(tr.querySelectorAll('td'))) {
          const label = (td.querySelector('.recordviews-selectable-label')?.textContent ?? '').toLowerCase();
          if (label.includes(contains)) return (td.querySelector('.recordviews-selectable-value')?.textContent ?? '').trim();
        }
        return '';
      };
      return { tranid: (tr.querySelector('span.tranid')?.textContent ?? '').trim(), amount: cell('amount'), outstanding: cell('remaining') || cell('outstanding') || cell('balance'), due: cell('due'), date: cell('date') };
    }),
  );
  const out: SiteInvoice[] = [];
  for (const r of rows) {
    if (!r.tranid) continue;
    const amount = extractMoneyCents(r.amount);
    out.push({ invoiceNumber: r.tranid, issueDate: parseLooseDate(r.date), dueDate: parseLooseDate(r.due), amountCents: amount, balanceCents: r.outstanding ? extractMoneyCents(r.outstanding) : amount, reference: null });
  }
  return out;
}

async function collectCards(ctx: ReaderContext): Promise<SitePaymentMethod[]> {
  const p = ctx.portal;
  p.step('read saved cards');
  await p.goto(ORIGIN_PATHS.cards);
  await p.settle();
  await p.page.waitForSelector('.paymentinstrument-creditcard[data-id]', { timeout: 15_000 * p.scale }).catch(() => undefined);
  const cards = await p.page.$$eval('.paymentinstrument-creditcard[data-id]', (els) =>
    els.map((el) => ({
      dataId: el.getAttribute('data-id') ?? '',
      brand: el.querySelector('img.paymentinstrument-creditcard-header-icon')?.getAttribute('alt') ?? '',
      number: (el.querySelector('p.paymentinstrument-creditcard-number')?.textContent ?? '').trim(),
      isDefault: Boolean(el.querySelector('p.paymentinstrument-creditcard-default')),
    })),
  );
  const seen = new Set<string>();
  const out: SitePaymentMethod[] = [];
  for (const c of cards) {
    if (!c.dataId || seen.has(c.dataId)) continue; // the page can show a card twice (BAL-026)
    seen.add(c.dataId);
    const last4 = /(\d{4})\s*$/.exec(c.number)?.[1];
    if (!last4) continue;
    const brand = (c.brand || 'CARD').toUpperCase();
    out.push({ brand, last4, rawValue: c.dataId, label: `${brand}${last4}`, isDefault: c.isDefault });
  }
  return out.sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
}

async function collectCreditMemos(ctx: ReaderContext): Promise<SiteCreditMemo[]> {
  const p = ctx.portal;
  p.step('read credit memos (wizard, nothing submitted)');
  if (!(await openOriginInvoices(p))) return [];
  const boxes = await p.page.$$('tr.recordviews-selectable-row input.recordviews-selectable-checkbox');
  if (!boxes.length) return [];
  for (const box of boxes) await tick(p, box);
  await openWizardReview(p);
  const credits = await readWizardCredits(p);
  // Leave the wizard: its ticks and steps are only in the page; nothing was sent.
  await p.goto(ORIGIN_PATHS.balance).catch(() => undefined);
  return credits.map(({ memoNumber, originalCents, remainingCents }) => ({ memoNumber, originalCents, remainingCents }));
}

export async function readOrigin(ctx: ReaderContext): Promise<SiteData> {
  const p = ctx.portal;
  await openOriginBalance(ctx);
  p.step('read balance');
  const balance = parseOriginBalance(await p.text());
  if (balance.balanceDueCents === null && balance.creditLimitCents === null && balance.availableCreditCents === null) {
    throw new ReaderError('page_changed', 'The Account Balance pane had no amounts.', 'Account Balance values');
  }
  const invoices = await collectInvoices(ctx);
  const paymentMethods = await collectCards(ctx).catch((err) => {
    ctx.log(`saved cards not read: ${err instanceof Error ? err.name : 'error'}`);
    return [];
  });
  const creditMemos = invoices.length
    ? await collectCreditMemos(ctx).catch((err) => {
        ctx.log(`credit memos not read: ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`);
        return [];
      })
    : [];
  return { ...balance, invoices, paymentMethods, creditMemos };
}
