import { z } from 'zod';
import type { MembershipPlan } from './service-membership';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const price = (cents: number) => money.format(cents / 100);
const brand = 'ProTech Audio & Video';
const action = 'Review my support plan';
const sender = 'Ben Longjohn';
const phone = '(267) 398-3756';
const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const singleLine = (value: string) => value.replace(/\s+/gu, ' ').trim();

function urls(origin: string, link?: string) {
  const base = new URL(origin);
  const localPreview =
    link === undefined && base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((!localPreview && base.protocol !== 'https:') || base.username || base.password)
    throw new Error('Use the secure ProTech site for invitations.');
  // Only use the canonical URL returned by issueServiceAccess. No redirects, parameters or fragments.
  if (
    link !== undefined &&
    (!link.startsWith(base.origin + '/') ||
      !/^\/service-access\/[A-Za-z0-9_-]{43}$/.test(link.slice(base.origin.length)))
  )
    throw new Error('Use a private service link from this site.');
  return { base: base.origin, href: link ?? '#membership' };
}

/** Produces either an inert review or the two alternatives for one explicitly requested private link. */
export function invitationEmail(plan: MembershipPlan, origin: string, link?: string) {
  const { base, href } = urls(origin, link);
  const sports = plan.theme === 'sports';
  const property = singleLine(plan.property);
  const subject = 'Your Priority Support plan for ' + property;
  const first = singleLine(plan.name).split(' ')[0];
  const intro = [
    first ? 'Hey ' + first + ',' : 'Hello,',
    (sports ? 'Sorry for the delay getting this over to you. ' : '') +
      'Here’s the Priority Support plan for ' +
      property +
      '.',
    (sports ? 'If the TVs get stuck on one cable box again during a game, you' : 'You') +
      ' can call, text or email our team 24/7. We’ll get back to you within 30 minutes.',
  ];
  const annual = plan.cadence === 'annual';
  const savings = annual ? plan.monthly * 12 - plan.amount : 0;
  const discount = savings > 0 ? Math.round((savings * 100) / (plan.monthly * 12)) : 0;
  const lead = discount > 0 ? 'With the ' + discount + '% annual discount, it comes to ' : 'Your membership comes to ';
  const total = price(plan.amount) + (annual ? ' for the year' : ' per month');
  const tax = { unresolved: ' before tax', inclusive: ' including tax', exempt: '' }[plan.tax];
  const detail =
    tax + '.' + (savings > 0 ? ' That saves you ' + price(savings) + ' compared with paying monthly.' : '');
  const review = plan.replacesBilling
    ? [
        (annual ? 'This would replace monthly billing' : 'This would replace your current billing arrangement') +
          ' for the same coverage. We’ll account for any time already billed so you don’t pay twice.',
        'You can review the benefits, read the terms and confirm the change here.',
      ]
    : ['You can review the benefits, read the terms and sign up here.'];
  const expires = 'Your private link expires in seven days.';
  const questions = 'Give me a call if you have any questions.';
  const text = [
    ...intro,
    lead + total + detail,
    ...review,
    action + '\n' + href,
    expires,
    questions,
    'Thanks,\n' + sender + '\n' + brand + ' · ' + phone,
  ].join('\n\n');

  // Outlook and other mail clients need inline styles and table-based layout independent of the app.
  const cover = sports
    ? `<img src="${escapeHtml(base)}/membership/email-cover.jpg" width="620" alt="${escapeHtml(brand)}" style="display:block;width:100%;height:auto;border:0">`
    : `<img src="${escapeHtml(base)}/brand/protech-logo-trim-dark.png" width="140" alt="${escapeHtml(brand)}" style="display:block;height:auto;border:0">`;
  const p = (s: string) => `<p style="margin:0 0 14px">${s}</p>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title>
<style>@media (max-width:600px){.pt-letter{padding:22px 21px!important;font-size:15.5px!important;line-height:23px!important}.pt-review{display:block!important}.pt-signature{font-size:13px!important}}</style>
</head><body style="margin:0;padding:0;background-color:#f1f4f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">
<!--[if mso]><table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;table-layout:fixed;background-color:#fff;border-radius:14px;overflow:hidden">
<tr><td align="left" bgcolor="#0b1d2c" style="color:#fff;padding:${sports ? '0' : '28px 36px'}">${cover}</td></tr>
<tr><td class="pt-letter" align="left" style="padding:28px 36px 30px;font:16px/24px Arial,sans-serif;color:#23313e;overflow-wrap:anywhere">
${intro.map((line) => p(escapeHtml(line))).join('\n')}
${p(lead + '<strong>' + total + '</strong>' + detail)}
${review.map(p).join('\n')}
<p style="margin:20px 0 8px"><a class="pt-review" href="${escapeHtml(href)}" rel="noreferrer" style="display:inline-block;padding:12px 24px;border-radius:30px;text-align:center;background-color:#096bb4;color:white;font:bold 15px/22px Arial,sans-serif;text-decoration:none">${action} &nbsp; →</a></p>
<p style="font-size:14px;line-height:20px;color:#526070;margin:0 0 20px">${expires}</p>
${p(questions)}
<p style="margin:0">Thanks,<br><strong>${sender}</strong><br><span class="pt-signature" style="font-size:14px;color:#526070">${escapeHtml(brand)} &nbsp;·&nbsp; ${phone}</span></p>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject, html, text };
}

const encoder = new TextEncoder();
function base64(value: string) {
  let binary = '';
  for (const byte of encoder.encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Fold UTF-8 subjects on code point boundaries. Each encoded word, including the first header prefix, fits 78 columns.
function subjectHeader(subject: string) {
  const words: string[] = [];
  let part = '';
  for (const char of subject) {
    if (encoder.encode(part + char).length > 42) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  return [...words, part].map((word) => '=?UTF-8?B?' + base64(word) + '?=').join('\r\n ');
}

/** Local, unsent multipart draft. This does not create a message in any mailbox. */
export function invitationFile(email: ReturnType<typeof invitationEmail>, recipient: string): string {
  const to = z.email().max(254).safeParse(recipient);
  if (!to.success) throw new Error('Choose a single email address for this invitation.');
  const link = email.html.match(/href="(https:\/\/[^/"]+\/service-access\/[A-Za-z0-9_-]{43})"/)?.[1];
  if (!link || !email.text.split('\n').includes(link))
    throw new Error('Create a private service link before exporting.');
  const boundary = '=_ProTech_Membership'; // "_" cannot occur in either Base64 body.
  const part = (type: string, content: string) => [
    '--' + boundary,
    'Content-Type: text/' + type + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(content.replace(/\r?\n/g, '\r\n'))
      .match(/.{1,76}/g)!
      .join('\r\n'),
  ];
  return [
    'X-Unsent: 1',
    'From: ' + sender + ' <ben@protechaudiovideo.com>',
    'To: ' + to.data,
    'Subject: ' + subjectHeader(email.subject),
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    ...part('plain', email.text),
    ...part('html', email.html),
    '--' + boundary + '--',
    '',
  ].join('\r\n');
}
