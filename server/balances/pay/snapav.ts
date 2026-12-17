// Snap AV payment driver (BAL-039), the app's flow on the logged-in AjaxTermsBalance page:
// tick each invoice (checkbox value = document id), check "Total Payment Due", Continue to Payment, Credit Card,
// pick the saved card (by value and label), type the CVV slowly, re-read the total, then submit, unless this
// is a dry run (BAL-038). Success needs positive evidence: a confirmation number, or a page change plus success
// wording. Treat any duplicate warning as a potential prior payment until reconciled.
import { formatCents } from '@shared/balances/money';
import type { Portal } from '../browser';
import { parseSnapAvRows, snapAvDocId } from '../parse';
import { openSnapAvBalance } from '../readers/snapav';
import type { ReaderContext } from '../readers/types';
import { cssEscape, paymentTotal, sameInvoices, readOutcome, redactCvv, waitForOutcome, type DriverHooks, type DriverInput, type DriverResult } from './common';

const BLOCKED = /already\s+processed\s+a\s+payment|selected\s+invoices[^.]{0,120}please\s+refresh\s+the\s+page/i;
const BLOCKED_MESSAGE =
  'Snap AV reported an already processed payment. Check the vendor payment history and card statement. Do not submit again until reconciled.';

const fail = (error: string, extra: Partial<DriverResult> = {}): DriverResult => ({
  status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error, submitted: false, ...extra,
});

async function matchesReview(p: Portal, input: DriverInput) {
  const body = await p.text();
  if (BLOCKED.test(body)) return BLOCKED_MESSAGE;
  if (paymentTotal(body, /Total Payment Due/) !== input.totalCents) return 'Snap AV review total is missing or changed. Refresh and review the invoices.';
  const { selected, card, docs } = await p.page.evaluate(() => {
    const select = document.querySelector<HTMLSelectElement>('select#termsbalance-cc-dropdown');
    const option = select?.selectedOptions[0];
    const radio = document.querySelector<HTMLInputElement>('input[type="radio"][value="creditCard"]');
    return {
      selected: !radio || radio.checked,
      card: { value: option?.value, label: option?.textContent?.replace(/\s+/g, '') },
      docs: document.querySelector<HTMLInputElement>('input[name="docs"]')?.value,
    };
  });
  if (!selected || card.value !== input.walletRawValue || card.label !== input.cardLabel) return 'Snap AV did not select the requested saved card.';
  const visible = Array.from(body.matchAll(/\bIN\s+(\d+)\b/g), (m) => m[1]!);
  const expected = input.invoiceNumbers.map(snapAvDocId);
  if ((!docs && !visible.length) || (docs && !sameInvoices(docs.split(',').map((id) => id.trim()), expected)) ||
      (visible.length && !sameInvoices(visible, expected))) return 'Could not verify the invoice numbers at Snap AV review.';
  return null;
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
    const selected = await p.page.$$eval('table input[type="checkbox"]:checked', (boxes) => boxes.map((box) => ({
      doc: (box as HTMLInputElement).value, row: box.closest('tr')?.innerText ?? '',
    })));
    if (!sameInvoices(selected.map((item) => item.doc), input.invoiceNumbers.map(snapAvDocId)) ||
        selected.some(({ doc, row }) => {
          const invoice = parseSnapAvRows([row])[0];
          return !invoice || snapAvDocId(invoice.invoiceNumber) !== doc || input.balances.get(invoice.invoiceNumber) !== invoice.balanceCents;
        }) || paymentTotal(await p.text(), /Total Payment Due/, true) !== input.totalCents) {
      return fail('The selected Snap AV invoices or balances changed. Refresh and review the selection.');
    }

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
        const matches = opts.filter((o) => o.value === value);
        if (matches.length !== 1 || matches[0]!.textContent?.replace(/\s+/g, '') !== label) return false;
        sel.value = value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      input.walletRawValue,
      input.cardLabel,
    );
    if (!picked) return fail(`Saved card "${input.cardLabel}" is no longer on file at Snap AV. Refresh the dashboard and pick again.`);
    await p.pause(600, 1_200);

    const reviewError = await matchesReview(p, input);
    if (reviewError) return fail(reviewError, { possibleDuplicate: reviewError === BLOCKED_MESSAGE });
    p.step('pay: CVV');
    const cvv = await p.need('input#card-cvv', 10_000, 'the CVV field');
    await p.typeInto(cvv, input.cvv, true);
    await p.pause(800, 1_500);
    const reviewTotal = input.totalCents;
    const afterEntry = await matchesReview(p, input);
    if (afterEntry) return fail(afterEntry, { possibleDuplicate: afterEntry === BLOCKED_MESSAGE });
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
    const finalError = await matchesReview(p, input);
    if (finalError) return fail(finalError, { possibleDuplicate: finalError === BLOCKED_MESSAGE });
    await hooks.beforeSubmit();
    submitted = true;
    await submit.click({ delay: 60 + Math.random() * 90 });
    await waitForOutcome(p, beforeUrl, 30_000);
    const out = await readOutcome(p, beforeUrl);
    ctx.log(`pay: after submit urlChanged=${out.urlChanged} confirmation=${Boolean(out.confirmation)} success=${out.successText} blocked=${BLOCKED.test(out.body)} error=${Boolean(out.inlineError)}`);

    if (BLOCKED.test(out.body)) return fail(BLOCKED_MESSAGE, { submitted });
    if (!out.inlineError && (out.confirmation || (out.urlChanged && out.successText))) {
      return { status: 'ok', totalChargedCents: reviewTotal, confirmationNumber: out.confirmation, creditAppliedCents: null, cardCharged: true, error: null, submitted };
    }
    if (out.inlineError) return fail(redactCvv(out.inlineError, input.cvv).slice(0, 300), { totalChargedCents: reviewTotal, submitted });
    if (!out.urlChanged) {
      return fail('Snap AV did not move past the payment page after submit, so the charge is unconfirmed. Reconcile it with Snap AV and your card statement.', { totalChargedCents: reviewTotal, submitted });
    }
    return fail('Submitted to Snap AV but no clear confirmation came back. Log in to snapav.com to check whether the payment was applied before retrying.', { totalChargedCents: reviewTotal, submitted });
  } catch (err) {
    const message = redactCvv(err instanceof Error ? err.message : String(err), input.cvv);
    return fail(message.slice(0, 300), { submitted });
  }
}
