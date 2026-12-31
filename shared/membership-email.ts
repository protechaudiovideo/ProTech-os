import { z } from 'zod';
import type { MembershipPlan } from './service-membership';

const brand = 'ProTech Audio & Video';
const action = 'Review my support plan';
const sender = 'Ben Longjohn';
export const mailFont = "'DM Sans',Arial,sans-serif";
export const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const singleLine = (value: string) => value.replace(/\s+/gu, ' ').trim();

export function membershipSignature() {
  return {
    text: 'Thanks,\nBen',
    html: `<p style="margin:0;color:#364d62;font:15px/22px ${mailFont}">Thanks,<br><strong style="color:#0a243b;font-size:16px">Ben</strong></p>`,
  };
}

// Email clients can discard the style block. Keep the single-column reading order,
// visible text, colors and links independent of media queries and external images.
export function membershipLetter(base: string, subject: string, css: string, rows: string, pane = false) {
  // In the office the preview lives inside a narrow shadow root on a wide screen.
  const compact = `.pt-frame{padding:16px 0!important}.pt-letter{padding:23px 22px!important}\n${css}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title>
<style>
@font-face{font-family:'DM Sans';font-style:normal;font-weight:100 900;src:url('${escapeHtml(base)}/proposal-fonts/dm-sans-latin-standard-normal.woff2') format('woff2')}
@media(max-width:619px){${compact}}
${pane ? `:host{container-type:inline-size}@container (max-width:619px){${compact}}` : ''}
</style></head><body style="margin:0;padding:0;background-color:#f1f4f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="pt-frame" align="center" bgcolor="#f1f4f7" style="padding:32px 0">
<!--[if mso]><table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;table-layout:fixed;background-color:#fff;border-radius:14px;overflow:hidden;color:#0a243b;font:16px/24px ${mailFont};overflow-wrap:anywhere;word-break:break-word">
${rows}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

function logo(base: string) {
  return `<img class="pt-logo" src="${escapeHtml(base)}/brand/protech-logo-trim-dark.png" width="141" alt="${escapeHtml(brand)}" style="display:block;width:141px;max-width:100%;height:auto;border:0;color:white;font:16px/22px Arial,sans-serif">`;
}

export function membershipCover(base: string, sports: boolean) {
  const cover = sports
    ? `<img src="${escapeHtml(base)}/membership/email-cover.jpg" width="620" alt="${escapeHtml(brand)}" style="display:block;width:100%;height:auto;border:0">`
    : logo(base);
  return `<tr><td align="left" bgcolor="#0b1d2c" style="color:#fff;padding:${sports ? '0' : '28px 36px'}">${cover}</td></tr>`;
}

function proposalCover(base: string, sports: boolean, property: string) {
  const image = sports ? `background="${escapeHtml(base)}/membership/priority-cover.jpg"` : '';
  return `<tr><td align="left" class="pt-cover" bgcolor="#061325" ${image} style="background-size:cover;background-position:center;padding:${sports ? 68 : 36}px 36px;font-size:0;line-height:0">
<!--[if mso]><table role="presentation" width="548" cellpadding="0" cellspacing="0"><tr><td width="164"><![endif]-->
<div style="display:inline-block;width:164px;max-width:100%;vertical-align:middle">${logo(base)}</div><!--[if mso]></td><td width="384"><![endif]--><div class="pt-heading" style="display:inline-block;vertical-align:middle;width:384px;max-width:100%">
<div style="border-left:1px solid #82929e;padding:4px 0 4px 23px" class="pt-headline">
<h1 style="font:bold 36px/40px ${mailFont};letter-spacing:-1.4px;margin:0;color:#fff">Priority Support</h1>
<p style="font:16px/21px ${mailFont};color:#eff8ff;margin:4px 0 0">${escapeHtml(property)}</p></div></div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>`;
}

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
  const greeting = first ? 'Hey ' + first + ',' : 'Hello,';
  const intro = 'Here’s your Priority Support plan for ';
  const detail = 'You can review the benefits and terms, then sign up when you’re ready.';
  const expires = 'Your private link expires in 7 days.';
  const signoff = membershipSignature();
  const text = [greeting, intro + property + '. ' + detail, action + '\n' + href, expires, signoff.text].join('\n\n');
  const html = membershipLetter(
    base,
    subject,
    `.pt-cover{padding:22px!important}.pt-logo{width:111px!important}
.pt-heading{display:block!important;width:100%!important}
.pt-headline{border-left:none!important;padding:23px 0 0!important}
.pt-headline h1{font-size:31px!important;line-height:36px!important}
.pt-review{display:block!important;padding:14px 10px!important}
.pt-expiry{display:block!important;text-align:center!important;padding:9px 0 0!important}`,
    `${proposalCover(base, sports, property)}
<tr><td class="pt-letter" align="left" style="padding:30px 36px 32px;font:16px/24px ${mailFont};color:#364d62">
<p style="margin:0 0 10px;font:bold 20px/25px ${mailFont};color:#0a243b;letter-spacing:-.4px">${escapeHtml(greeting)}</p>
<p style="margin:0">${intro}<strong style="color:#0a243b">${escapeHtml(property)}</strong>. ${detail}</p>
<div style="margin:24px 0;line-height:0"><a class="pt-review" href="${escapeHtml(href)}" rel="noreferrer" style="display:inline-block;padding:14px 23px;border-radius:30px;text-align:center;background-color:#2BA5F7;color:#fff;font:bold 16px/20px ${mailFont};text-decoration:none;mso-padding-alt:14px 23px">${action} &nbsp; →</a><span class="pt-expiry" style="display:inline-block;padding-left:17px;font:13px/18px ${mailFont};color:#617489">${expires}</span></div>
${signoff.html}
</td></tr>`,
    !link,
  );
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
