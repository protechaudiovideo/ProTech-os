import { escapeHtml, membershipCover, membershipSignature, singleLine } from './membership-email';
import { priorityBenefits, type MembershipPlan } from './service-membership';
import { support } from './support-contact';

const subject = 'ProTech 24/7 Support Confirmation';
const preview = 'Preview only. No charge or membership.';
const included = 'What’s included';
const save = 'Add to contacts';

// Omit the two standard price examples from the recap. Never replace a different
// signed term just because it has the same title as a current benefit.
const recaps = new Map([
  [
    'One technician costs $125 an hour during business hours, down from $150. After-hours rates are separate.',
    'You get a preferred rate for one technician during business hours. After-hours rates are separate.',
  ],
  [
    'We waive the standard $79 trip fee for visits to this property. Separate travel time may still be billable.',
    'We waive the standard trip fee for visits to this property. Separate travel time may still be billable.',
  ],
]);

/** Render only for a confirmed first payment or a distinctly labeled preview. */
export function membershipConfirmation(plan: MembershipPlan, origin: string, sample = false) {
  const site = new URL(origin);
  if (site.protocol !== 'https:' || site.href !== site.origin + '/')
    throw new Error('Use a secure site origin for support confirmations.');
  const contact = site.origin + '/api/service-access/support.vcf';
  const first = singleLine(plan.name).split(' ')[0];
  const greeting = first ? 'Hey ' + first + ',' : 'Hello,';
  const property = singleLine(plan.property);
  const thanks = sample
    ? 'Here’s a preview of Priority Support for ' + property + '. A sample PDF receipt is attached.'
    : 'Thanks for signing up for Priority Support at ' + property + '. I’ve attached your payment receipt as a PDF.';
  const benefits = (plan.benefits ?? priorityBenefits).map(({ title, body }) => ({
    title: singleLine(title),
    body: singleLine(recaps.get(body) ?? body),
  }));
  const signature = membershipSignature(true);
  const text = [
    ...(sample ? [preview] : []),
    greeting,
    thanks,
    ['Call or text us 24/7', support.phone, support.email, save, contact].join('\n'),
    included,
    ...benefits.map(({ title, body }) => title + '\n' + body),
    signature.text,
  ].join('\n\n');

  // Email clients need inline styles and presentation tables that also work
  // without the media query. Keep contacts as text even if images are blocked.
  const rows = benefits
    .map(
      ({
        title,
        body,
      }) => `<tr><td style="padding:11px 0;border-top:1px solid #e1e8ee;font:15px/22px Arial,sans-serif;color:#45596b;overflow-wrap:anywhere">
    <h3 style="margin:0 0 2px;font:bold 16px/22px Arial,sans-serif;color:#102c43">${escapeHtml(title)}</h3>${escapeHtml(body)}
  </td></tr>`,
    )
    .join('\n');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${subject}</title>
<style>@media (max-width:600px){.pt-letter{padding:22px 21px!important}.pt-save{display:block!important}}</style>
</head><body style="margin:0;padding:0;background-color:#f1f4f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">
<!--[if mso]><table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;table-layout:fixed;background-color:#fff;border-radius:14px;overflow:hidden">
${sample ? `<tr><td align="center" style="padding:10px 16px;font:bold 14px/20px Arial,sans-serif;background-color:#fff2ce;color:#634300">${preview}</td></tr>` : ''}
${membershipCover(site.origin, plan.theme === 'sports')}
<tr><td class="pt-letter" align="left" style="padding:24px 36px;font:16px/24px Arial,sans-serif;color:#23313e;overflow-wrap:anywhere">
<p style="margin:0 0 10px">${escapeHtml(greeting)}</p>
<p style="margin:0">${escapeHtml(thanks)}</p>
</td></tr>
<tr><td class="pt-letter" align="center" bgcolor="#edf7ff" style="padding:22px 36px;font:16px/24px Arial,sans-serif;color:#173c57;overflow-wrap:anywhere">
<h1 style="margin:0 0 4px;font:bold 16px/22px Arial,sans-serif"><a href="tel:${support.number}" style="color:#096bb4">Call</a> or <a href="sms:${support.number}" style="color:#096bb4">text</a> us 24/7</h1>
<p style="margin:0 0 4px;font:bold 28px/34px Arial,sans-serif"><a href="tel:${support.number}" style="color:#102c43;text-decoration:none">${support.phone}</a></p>
<p style="margin:0 0 14px"><a href="mailto:${support.email}" style="color:#096bb4;overflow-wrap:anywhere">${support.email}</a></p>
<a class="pt-save" href="${escapeHtml(contact)}" rel="noreferrer" style="display:inline-block;padding:12px 24px;border-radius:30px;background-color:#096bb4;color:white;font:bold 15px/22px Arial,sans-serif;text-decoration:none">${save}</a>
</td></tr>
<tr><td class="pt-letter" align="left" style="padding:24px 36px 30px;font:16px/24px Arial,sans-serif;color:#23313e;overflow-wrap:anywhere">
<h2 style="margin:0 0 10px;font:bold 21px/28px Arial,sans-serif;color:#102c43">${included}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed">${rows}</table>
<div style="margin-top:16px">${signature.html}</div>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject, html, text };
}
