// The client emails for invoices and receipts (PAY-010, PAY-016). Plain, branded, phone-friendly; the pay link is the
// only call to action. Whether they go out is decided by the callers (switch + OUTBOUND_ENABLED + addresses).
const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const prettyDate = (ymd: string | null) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);

function frame(title: string, inner: string) {
  return `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#111">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:#0b1f3a;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold">ProTech Audio &amp; Video</td></tr>
<tr><td style="padding:24px"><h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>${inner}</td></tr>
<tr><td style="padding:16px 24px;font-size:12px;color:#666;border-top:1px solid #eee">ProTech Audio &amp; Video · Questions? Just reply to this email.</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (url: string, label: string) =>
  `<p style="margin:24px 0"><a href="${esc(url)}" style="display:inline-block;background:#0b5bd3;color:#fff;text-decoration:none;padding:14px 22px;border-radius:8px;font-weight:bold">${esc(label)}</a></p>`;

export function invoiceEmail(i: { number: string; label: string; amountCents: number; balanceCents: number; dueDate: string | null; firstName: string; jobName: string | null; payUrl: string }) {
  const due = prettyDate(i.dueDate);
  const subject = `Invoice ${i.number} from ProTech Audio & Video${i.jobName ? ` — ${i.jobName}` : ''}`;
  const text = `Hi ${i.firstName},\n\nHere is invoice ${i.number} for ${i.label}${i.jobName ? ` (${i.jobName})` : ''}: ${usd(i.balanceCents)}${due ? `, due ${due}` : ''}.\n\nView and pay online by card or bank transfer (ACH):\n${i.payUrl}\n\nThank you,\nProTech Audio & Video`;
  const html = frame(`Invoice ${i.number}`, `<p>Hi ${esc(i.firstName)},</p>
<p>Here is invoice <strong>${esc(i.number)}</strong> for ${esc(i.label)}${i.jobName ? ` (${esc(i.jobName)})` : ''}.</p>
<p style="font-size:24px;font-weight:bold;margin:8px 0">${usd(i.balanceCents)}</p>${due ? `<p style="color:#555;margin:0">Due ${esc(due)}</p>` : ''}
${button(i.payUrl, 'View and pay')}<p style="color:#555;font-size:13px">Pay by card or by bank transfer (ACH). The link opens your invoice; no login needed.</p>`);
  return { subject, text, html };
}

export function receiptEmail(r: { number: string; label: string; amountCents: number; methodLabel: string; paidOn: string; balanceCents: number; firstName: string; receiptUrl: string; processing: boolean }) {
  const subject = r.processing ? `Payment received for invoice ${r.number} (processing)` : `Receipt for invoice ${r.number}`;
  const lead = r.processing
    ? `We received your bank payment of ${usd(r.amountCents)} for invoice ${r.number}. Bank transfers take a few business days to clear; we will not need anything else from you.`
    : `Thank you! We received your payment of ${usd(r.amountCents)} for invoice ${r.number} (${r.label}) by ${r.methodLabel} on ${r.paidOn}.`;
  const text = `Hi ${r.firstName},\n\n${lead}\n\nRemaining balance on this invoice: ${usd(r.balanceCents)}.\n\nYour receipt: ${r.receiptUrl}\n\nThank you,\nProTech Audio & Video`;
  const html = frame(r.processing ? 'Payment processing' : 'Payment receipt', `<p>Hi ${esc(r.firstName)},</p><p>${esc(lead)}</p>
<p style="color:#555">Remaining balance on this invoice: <strong>${usd(r.balanceCents)}</strong></p>${button(r.receiptUrl, 'View your receipt')}`);
  return { subject, text, html };
}
