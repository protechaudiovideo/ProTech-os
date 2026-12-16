// Snap AV payment driver (BAL-039), the app's flow on the logged-in AjaxTermsBalance page:
// tick each invoice (checkbox value = document id), check "Total Payment Due", Continue to Payment, Credit Card,
// pick the saved card (by value, else by label), type the CVV slowly, re-read the total, then submit, unless this
// is a dry run (BAL-038). Success needs positive evidence: a confirmation number, or a page change plus success
// wording. Snap AV's "already processed a payment" banner is its anti-fraud block: the card was NOT charged.
import { formatCents } from '@shared/balances/money';
import type { Portal } from '../browser';
import { largestTotal, snapAvDocId } from '../parse';
import { openSnapAvBalance } from '../readers/snapav';
import type { ReaderContext } from '../readers/types';
import { cssEscape, readOutcome, redactCvv, waitForOutcome, type DriverHooks, type DriverInput, type DriverResult } from './common';

const BLOCKED = /already\s+processed\s+a\s+payment|selected\s+invoices[^.]{0,120}please\s+refresh\s+the\s+page/i;
const BLOCKED_MESSAGE =
  'Snap AV blocked this payment with an "already processed" notice. This is their anti-fraud system, not a real duplicate: your card was NOT charged and these invoices are still unpaid. Pay them directly at snapav.com (My Account → Account Balance) and check your card statement before retrying here.';

const fail = (error: string, extra: Partial<DriverResult> = {}): DriverResult => ({
  status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error, submitted: false, ...extra,
});

async function total(p: Portal) {
  return largestTotal(await p.text(), /Total Payment Due:?/);
}

export async function paySnapAv(ctx: ReaderContext, input: DriverInput, hooks: DriverHooks): Promise<DriverResult> {
  const p = ctx.portal;
  if (!input.invoiceNumbers.length) return fail('At least one invoice must be selected.');
  if (!/^\d{3,4}$/.test(input.cvv)) return fail('CVV must be 3 or 4 digits.');
  if (!input.walletRawValue && !input.cardLabel) return fail('A saved card must be selected.');
  let submitted = false;
  try {
    await openSnapAvBalance(ctx);
    await p.pause(1_500, 2_500);

    p.step('pay: tick invoices');
    for (const invoiceNumber of input.invoiceNumbers) {
      const box = await p.firstVisible(`input[type="checkbox"][value="${cssEscape(snapAvDocId(invoiceNumber))}"]`, 5_000);
      if (!box) return fail(`Invoice ${invoiceNumber} could not be found on the Snap AV balance page (checkbox missing). Refresh and try again.`);
      const checked = await box.evaluate((el) => (el as HTMLInputElement).checked);
      if (!checked) await box.click().catch(async () => box.evaluate((el) => (el as HTMLInputElement).click()));
      if (!(await box.evaluate((el) => (el as HTMLInputElement).checked))) await box.evaluate((el) => (el as HTMLInputElement).click());
      await p.pause(300, 800);
    }
    await p.pause(1_200, 2_000);
    const balanceTotal = await total(p);
    if (!balanceTotal) return fail('After selecting invoices, no "Total Payment Due" amount appeared on the balance page.');

    p.step('pay: Continue to Payment');
    const cont = await p.byText('button, a, input[type="submit"]', /continue to payment/i, 5_000);
    if (!cont || !(await cont.evaluate((el) => !(el as HTMLButtonElement).disabled))) {
      return fail('Snap AV\'s "Continue to Payment" button is not enabled. The selected invoices may not have settled; try again.');
    }
    await Promise.all([p.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 * p.scale }).catch(() => undefined), cont.click()]);
    await p.settle();
    await p.dismissCookieBanner();

    p.step('pay: choose card');
    await p.need('select#termsbalance-cc-dropdown', 30_000, 'the card picker');
    const cc = await p.firstVisible('input[type="radio"][value="creditCard"]', 2_000);
    if (cc) await cc.evaluate((el) => { (el as HTMLInputElement).click(); });
    const picked = await p.page.evaluate(
      (value: string, label: string) => {
        const sel = document.querySelector('select#termsbalance-cc-dropdown') as HTMLSelectElement | null;
        if (!sel) return false;
        const opts = Array.from(sel.options);
        const match = opts.find((o) => value && o.value === value) ?? opts.find((o) => label && (o.textContent ?? '').replace(/\s+/g, '') === label);
        if (!match) return false;
        sel.value = match.value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      input.walletRawValue,
      input.cardLabel,
    );
    if (!picked) return fail(`Saved card "${input.cardLabel}" is no longer on file at Snap AV. Refresh the dashboard and pick again.`);
    await p.pause(600, 1_200);

    p.step('pay: CVV');
    const cvv = await p.need('input#card-cvv', 10_000, 'the CVV field');
    await p.typeInto(cvv, input.cvv, true);
    await p.pause(800, 1_500);
    const reviewTotal = (await total(p)) ?? balanceTotal;

    if (BLOCKED.test(await p.text())) return fail(BLOCKED_MESSAGE, { totalChargedCents: reviewTotal, notCharged: true });
    ctx.log(`pay: ready to submit ${formatCents(reviewTotal)} (dry run: ${input.dryRun})`);
    if (input.dryRun) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: null, creditAppliedCents: null, cardCharged: true, error: null, submitted: false };
    }

    p.step('pay: submit');
    const submit = await p.need('button#submit-invoice-payment', 10_000, 'the submit button');
    if (!(await submit.evaluate((el) => !(el as HTMLButtonElement).disabled))) return fail('Snap AV\'s submit button is not enabled. Refresh and try again.');
    const beforeUrl = p.page.url();
    await submit.scrollIntoView().catch(() => undefined);
    await p.pause(400, 900);
    await submit.hover().catch(() => undefined);
    await p.pause(200, 600);
    await hooks.beforeSubmit();
    submitted = true;
    await submit.click({ delay: 60 + Math.random() * 90 });
    await waitForOutcome(p, beforeUrl, 30_000);
    const out = await readOutcome(p, beforeUrl);
    ctx.log(`pay: after submit urlChanged=${out.urlChanged} confirmation=${Boolean(out.confirmation)} success=${out.successText} blocked=${BLOCKED.test(out.body)} error=${Boolean(out.inlineError)}`);

    if (out.confirmation || (out.urlChanged && out.successText)) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: out.confirmation, creditAppliedCents: null, cardCharged: true, error: null, submitted };
    }
    if (BLOCKED.test(out.body)) return fail(BLOCKED_MESSAGE, { totalChargedCents: reviewTotal, submitted, notCharged: true });
    if (out.inlineError) return fail(redactCvv(out.inlineError, input.cvv).slice(0, 300), { totalChargedCents: reviewTotal, submitted });
    if (!out.urlChanged) {
      return fail('Snap AV did not move past the payment page after submit, so the charge most likely did NOT go through. Log in to snapav.com to check before retrying.', { totalChargedCents: reviewTotal, submitted });
    }
    return fail('Submitted to Snap AV but no clear confirmation came back. Log in to snapav.com to check whether the payment was applied before retrying.', { totalChargedCents: reviewTotal, submitted });
  } catch (err) {
    const message = redactCvv(err instanceof Error ? err.message : String(err), input.cvv);
    return fail(message.slice(0, 300), { submitted });
  }
}
