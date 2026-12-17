// Origin Acoustics payment driver (BAL-040, BAL-037): tick the invoices by number, open the payment wizard,
// continue to review, leave Origin's auto-applied credit memos ticked (credits first, then the card for what's
// left: the app's rule and the Notion SOP), and only if a card is still needed: Credit/Debit, click the chosen
// saved card and VERIFY it is really selected (else stop, so the default card is never charged by mistake), type
// the CVV, read the total, then submit unless this is a dry run. (A-BAL-14: the app's header said memos were
// unticked; they are not, and a test checks they stay ticked.)
import { extractMoneyCents, formatCents } from '@shared/balances/money';
import type { Portal } from '../browser';
import { openOriginBalance, openOriginInvoices, openWizardReview, readWizardCredits, tick } from '../readers/origin';
import type { ReaderContext } from '../readers/types';
import { cssEscape, paymentTotal, sameInvoices, readOutcome, redactCvv, waitForOutcome, type DriverHooks, type DriverInput, type DriverResult } from './common';

const ALREADY_PAID = /already\s+(been\s+)?(?:processed|paid)|duplicate\s+payment|payment\s+(?:has\s+)?already\s+(?:been\s+)?(?:processed|paid|received|posted)|invoices?\s+(?:has|have)\s+already\s+been\s+paid/i;

function wizardInvoices(text: string) {
  return Array.from(text.matchAll(/\bInvoice\s*(?:#|Number:?|No\.?)?\s*(\d+)\b/gi), (m) => m[1]!);
}

async function verifyInvoices(p: Portal, input: DriverInput) {
  const rows = await p.page.$$eval('input.recordviews-selectable-checkbox:checked', (boxes) => boxes.map((box) => {
    const row = box.closest('tr');
    const cells = Array.from(row?.querySelectorAll('td') ?? []);
    const amount = cells.find((td) => /remaining|balance|outstanding/i.test(td.querySelector('.recordviews-selectable-label')?.textContent ?? ''))
      ?? cells.find((td) => /^amount$/i.test(td.querySelector('.recordviews-selectable-label')?.textContent?.trim() ?? ''));
    return { number: row?.querySelector('span.tranid')?.textContent?.trim() ?? '',
      amount: amount?.querySelector('.recordviews-selectable-value')?.textContent };
  }));
  if (!sameInvoices(rows.map((row) => row.number), input.invoiceNumbers) ||
      rows.some((row) => extractMoneyCents(row.amount) !== input.balances.get(row.number))) {
    throw new Error('The selected Origin invoices or balances changed. Refresh and review the selection.');
  }
}

/** Verify both the wallet ID and the number shown on the live selected card. */
async function verifyCard(p: Portal, input: DriverInput) {
  const selected = await p.page.$$eval('input[name="cards-options"]:checked', (radios) => radios.map((radio) => {
    const card = radio.closest('[data-id]');
    return {
      value: (radio as HTMLInputElement).value, id: card?.getAttribute('data-id'),
      number: card?.querySelector('.paymentinstrument-creditcard-number')?.textContent ?? card?.textContent ?? '',
    };
  }));
  const card = selected[0];
  if (selected.length !== 1 || card?.value !== input.walletRawValue || card.id !== input.walletRawValue ||
      !Array.from(card.number.matchAll(/\b(\d{4})\b/g)).some((m) => m[1] === input.cardLabel.slice(-4))) {
    throw new Error('Origin did not show the requested saved card as selected. Refresh and review the payment.');
  }
}

async function appliedCredits(p: Portal, input: DriverInput): Promise<number> {
  const credits = await readWizardCredits(p);
  const count = await p.page.$$eval('article[class*="CreditTransaction"][class*="module-rendered"] tr.recordviews-selectable-row', (rows) => rows.length);
  if (credits.length !== count || new Set(credits.map((c) => c.memoNumber)).size !== count ||
      credits.some((c) => c.amountCents === null || c.remainingCents === null ||
        input.creditMemos.filter((m) => m.memoNumber === c.memoNumber && m.remainingCents === c.remainingCents).length !== 1 ||
        (!c.checked && c.amountCents !== 0) || Math.abs(c.amountCents) > Math.abs(c.remainingCents))) {
    throw new Error('Could not verify the Origin credit memos. Refresh and review the payment.');
  }
  const available = credits.reduce((sum, c) => sum + Math.abs(c.remainingCents!), 0);
  const applied = credits.reduce((sum, c) => sum + Math.abs(c.amountCents!), 0);
  if (applied !== Math.min(input.totalCents, available)) throw new Error('Origin did not apply all available credits. Check the credit memos.');
  return applied;
}

export async function payOrigin(ctx: ReaderContext, input: DriverInput, hooks: DriverHooks): Promise<DriverResult> {
  const p = ctx.portal;
  let creditAppliedCents: number | null = null;
  let cardSection: boolean | null = null;
  let submitted = false;
  const fail = (error: string, extra: Partial<DriverResult> = {}): DriverResult => ({
    status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents, cardCharged: null, error, submitted, ...extra,
  });
  if (!input.invoiceNumbers.length) return fail('At least one invoice must be selected.');
  const cardRequested = Boolean(input.walletRawValue || input.cvv);
  if (cardRequested && !/^\d{3,4}$/.test(input.cvv)) return fail('CVV must be 3 or 4 digits.');
  if (cardRequested && !input.walletRawValue) return fail('A saved card must be selected.');

  try {
    await openOriginBalance(ctx);
    p.step('pay: tick invoices');
    if (!(await openOriginInvoices(p))) return fail('The Origin open-invoices list did not load. Refresh and try again.');
    await p.pause(1_200, 2_000);
    for (const invoiceNumber of input.invoiceNumbers) {
      const box = await p.page.evaluateHandle((tranid: string) => {
        for (const row of Array.from(document.querySelectorAll('tr.recordviews-selectable-row'))) {
          if ((row.querySelector('span.tranid')?.textContent ?? '').trim() === tranid) return row.querySelector('input.recordviews-selectable-checkbox');
        }
        return null;
      }, invoiceNumber.trim());
      const el = box.asElement();
      if (!el) return fail(`Invoice ${invoiceNumber} is not on the Origin Acoustics open-invoices page. It may already be paid; refresh the dashboard and try again.`);
      await tick(p, el as never);
    }

    await verifyInvoices(p, input);
    await openWizardReview(p, async () => {
      if (!sameInvoices(wizardInvoices(await p.text()), input.invoiceNumbers)) {
        throw new Error('Could not verify the selected invoice numbers in the Origin payment wizard.');
      }
    });
    const appliedCents = await appliedCredits(p, input);
    creditAppliedCents = appliedCents || null;
    const reviewTotal = input.totalCents - appliedCents;
    if (input.expectedChargeCents !== undefined && reviewTotal !== input.expectedChargeCents) {
      return fail('The Origin credits changed the approved charge. Validate and review the amount before paying.');
    }
    if (appliedCents) await p.pause(800, 1_400);

    cardSection = await p.isVisible('article[class*="PaymentWizard"][class*="PaymentMethod"][class*="Selector"]', 5_000);
    if (cardSection !== (reviewTotal > 0)) return fail('The Origin payment method does not match the amount due.');
    if (cardSection) {
      if (!input.walletRawValue) {
        return fail('Origin still needs a card after applying the available credits: the credit memos on file don\'t cover the selected invoices. Refresh the dashboard, then pick a saved card.');
      }
      p.step('pay: Credit / Debit Card');
      const ccButton = await p.firstVisible('a.order-wizard-paymentmethod-selector-module-button[value="creditcard"]', 2_000);
      if (ccButton && !(await ccButton.evaluate((el) => el.classList.contains('selected')))) {
        await ccButton.click().catch(() => undefined);
        await p.pause(600, 1_200);
      }
      p.step('pay: choose card');
      const id = cssEscape(input.walletRawValue);
      const anchor = await p.firstVisible(`a.paymentinstrument-creditcard-selector[data-action="select"][data-id="${id}"]`, 5_000);
      if (!anchor) return fail(`Saved card "${input.cardLabel}" is no longer on file at Origin Acoustics. Refresh the dashboard and pick again.`);
      await anchor.click().catch(async () => anchor.evaluate((el) => (el as HTMLElement).click()));
      await p.pause(600, 1_200);
      const radioSel = `input[name="cards-options"][value="${id}"]`;
      const isChecked = () => p.page.$eval(radioSel, (el) => (el as HTMLInputElement).checked).catch(() => false);
      let selected = false;
      const until = Date.now() + 5_000 * p.scale;
      while (!selected && Date.now() < until) {
        selected = await isChecked();
        if (!selected) await new Promise((r) => setTimeout(r, 200 * p.scale));
      }
      if (!selected) {
        await anchor.click().catch(() => undefined);
        await p.pause(400, 600);
        selected = await isChecked();
      }
      if (!selected) return fail(`Origin Acoustics did not register the choice of card "${input.cardLabel}". Stopped before the CVV so the wrong card can't be charged.`);
      await verifyCard(p, input);
      p.step('pay: CVV');
      const cvv = await p.need('input#ccsecuritycode', 10_000, 'the CVV field');
      await p.typeInto(cvv, input.cvv, true);
      await p.pause(800, 1_500);
    } else {
      ctx.log('pay: no card section: credits cover the whole amount');
    }

    const verifyReview = async () => {
      const body = await p.text();
      if (ALREADY_PAID.test(body)) return false;
      const ids = wizardInvoices(body);
      if ((ids.length && !sameInvoices(ids, input.invoiceNumbers)) ||
          paymentTotal(body, /Payment Total|Total Payment Due|Amount Due/) !== reviewTotal ||
          await appliedCredits(p, input) !== appliedCents) {
        throw new Error('The Origin review total, credits or invoice list changed or could not be verified. Refresh and review the payment.');
      }
      if (cardSection) await verifyCard(p, input);
      else if (await p.page.$('input[name="cards-options"]:checked')) throw new Error('Unexpected selected card for a credit-only payment.');
      return true;
    };
    if (!await verifyReview()) return fail('Origin reported a possible prior payment. Reconcile before paying again.', { possibleDuplicate: true });
    ctx.log(`pay: ready to submit ${formatCents(reviewTotal)} (dry run: ${input.dryRun})`);
    if (input.dryRun) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: null, creditAppliedCents, cardCharged: cardSection, error: null, submitted: false };
    }

    p.step('pay: submit');
    const submit = await p.need('button.payment-wizard-step-button-continue[data-action="submit-step"], button.payment-wizard-summary-module-button-continue[data-action="submit-step"]', 10_000, 'the submit button');
    if (!(await submit.evaluate((el) => !(el as HTMLButtonElement).disabled))) return fail('Origin\'s submit button is not enabled. Refresh the dashboard and try again.');
    const beforeUrl = p.page.url();
    await submit.scrollIntoView().catch(() => undefined);
    await p.pause(400, 900);
    await submit.hover().catch(() => undefined);
    await p.pause(200, 600);
    if (!await verifyReview()) return fail('Origin reported a possible prior payment. Reconcile before paying again.', { possibleDuplicate: true });
    await hooks.beforeSubmit();
    submitted = true;
    await submit.click({ delay: 60 + Math.random() * 90 });
    await waitForOutcome(p, beforeUrl, 45_000);
    const out = await readOutcome(p, beforeUrl);
    ctx.log(`pay: after submit urlChanged=${out.urlChanged} confirmation=${Boolean(out.confirmation)} success=${out.successText} alreadyPaid=${ALREADY_PAID.test(out.body)} error=${Boolean(out.inlineError)}`);
    if (ALREADY_PAID.test(out.body)) {
      return fail('Origin reported a possible prior payment. Reconcile before paying again.', { possibleDuplicate: true });
    }
    if (!out.inlineError && (out.confirmation || (out.urlChanged && out.successText))) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: out.confirmation, creditAppliedCents, cardCharged: cardSection, error: null, submitted };
    }
    if (out.inlineError) return fail(redactCvv(out.inlineError, input.cvv).slice(0, 300), { totalChargedCents: reviewTotal });
    if (!out.urlChanged) {
      return fail('Origin Acoustics did not move past the payment page after submit, so the charge is unconfirmed. Reconcile it with Origin and your card statement.', { totalChargedCents: reviewTotal });
    }
    return fail('Submitted to Origin Acoustics but no clear confirmation came back. Log in to originacoustics.net to check whether the payment was applied before retrying.', { totalChargedCents: reviewTotal });
  } catch (err) {
    return fail(redactCvv(err instanceof Error ? err.message : String(err), input.cvv).slice(0, 300));
  }
}
