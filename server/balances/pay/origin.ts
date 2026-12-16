// Origin Acoustics payment driver (BAL-040, BAL-037): tick the invoices by number, open the payment wizard,
// continue to review, leave Origin's auto-applied credit memos ticked (credits first, then the card for what's
// left: the app's rule and the Notion SOP), and only if a card is still needed: Credit/Debit, click the chosen
// saved card and VERIFY it is really selected (else stop, so the default card is never charged by mistake), type
// the CVV, read the total, then submit unless this is a dry run. (A-BAL-14: the app's header said memos were
// unticked; they are not, and a test checks they stay ticked.)
import { formatCents } from '@shared/balances/money';
import { largestTotal } from '../parse';
import { openOriginBalance, openOriginInvoices, openWizardReview, readWizardCredits, tick } from '../readers/origin';
import type { ReaderContext } from '../readers/types';
import { cssEscape, readOutcome, redactCvv, waitForOutcome, type DriverHooks, type DriverInput, type DriverResult } from './common';

const ALREADY_PAID = /already\s+(been\s+)?(?:processed|paid)|duplicate\s+payment|payment\s+(?:has\s+)?already\s+(?:been\s+)?(?:processed|paid|received|posted)|invoices?\s+(?:has|have)\s+already\s+been\s+paid/i;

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

    await openWizardReview(p);
    const credits = await readWizardCredits(p);
    const applied = credits.filter((c) => c.checked);
    if (applied.length) {
      creditAppliedCents = applied.reduce((s, c) => s + Math.abs(c.amountCents ?? 0), 0) || null;
      ctx.log(`pay: Origin applied ${applied.length} credit memo(s) first`);
      await p.pause(800, 1_400);
    }

    cardSection = await p.isVisible('article[class*="PaymentWizard"][class*="PaymentMethod"][class*="Selector"]', 5_000);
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
      p.step('pay: CVV');
      const cvv = await p.need('input#ccsecuritycode', 10_000, 'the CVV field');
      await p.typeInto(cvv, input.cvv, true);
      await p.pause(800, 1_500);
    } else {
      ctx.log('pay: no card section: credits cover the whole amount');
    }

    const body = await p.text();
    const reviewTotal = largestTotal(body, /(?:Total|Order Total|Payment Total|Estimated Total|Amount Due)/);
    if (ALREADY_PAID.test(body)) {
      return { status: 'already_paid', totalChargedCents: reviewTotal, confirmationNumber: null, creditAppliedCents, cardCharged: false, error: null, submitted };
    }
    ctx.log(`pay: ready to submit ${reviewTotal === null ? '?' : formatCents(reviewTotal)} (dry run: ${input.dryRun})`);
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
    await hooks.beforeSubmit();
    submitted = true;
    await submit.click({ delay: 60 + Math.random() * 90 });
    await waitForOutcome(p, beforeUrl, 45_000);
    const out = await readOutcome(p, beforeUrl);
    ctx.log(`pay: after submit urlChanged=${out.urlChanged} confirmation=${Boolean(out.confirmation)} success=${out.successText} alreadyPaid=${ALREADY_PAID.test(out.body)} error=${Boolean(out.inlineError)}`);
    if (ALREADY_PAID.test(out.body)) {
      return { status: 'already_paid', totalChargedCents: reviewTotal, confirmationNumber: null, creditAppliedCents, cardCharged: false, error: null, submitted };
    }
    if (out.confirmation || (out.urlChanged && out.successText)) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: out.confirmation, creditAppliedCents, cardCharged: cardSection, error: null, submitted };
    }
    if (out.inlineError) return fail(redactCvv(out.inlineError, input.cvv).slice(0, 300), { totalChargedCents: reviewTotal });
    if (!out.urlChanged) {
      return fail('Origin Acoustics did not move past the payment page after submit, so the charge most likely did NOT go through. Log in to originacoustics.net to check before retrying.', { totalChargedCents: reviewTotal });
    }
    return fail('Submitted to Origin Acoustics but no clear confirmation came back. Log in to originacoustics.net to check whether the payment was applied before retrying.', { totalChargedCents: reviewTotal });
  } catch (err) {
    return fail(redactCvv(err instanceof Error ? err.message : String(err), input.cvv).slice(0, 300));
  }
}
