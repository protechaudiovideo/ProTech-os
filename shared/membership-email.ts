import { z } from 'zod';
import type { MembershipPlan } from './service-membership';
import { support } from './support-contact';

const brand = 'ProTech Audio & Video';
const action = 'Review my support plan';
const sender = 'Ben Longjohn';
const website = 'protechaudiovideo.com';
// Match Ben’s Gmail send-as signature in both parts of the exported draft.
// Never pull a mailbox or arbitrary HTML into the client.
const signature = [
  '--',
  sender,
  'Owner | System Designer',
  brand,
  website,
  'Office: (267) 398-3756',
  '24/7 Support: ' + support.phone,
];
export const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const singleLine = (value: string) => value.replace(/\s+/gu, ' ').trim();

export function membershipSignature(issued: boolean) {
  const footer = signature
    .map((line) => {
      if (line !== website) return escapeHtml(line);
      // Keep the review self-contained. Only a delivered email opens the website.
      const label = '<span style="color:#1155cc;text-decoration:underline">' + website + '</span>';
      return issued ? '<a href="https://' + website + '" target="_blank" rel="noreferrer">' + label + '</a>' : label;
    })
    .join('<br>');

  return {
    text: 'Best,\nBen\n\n' + signature.join('\n'),
    html: `<p style="margin:0 0 14px">Best,<br>Ben</p>
<div dir="ltr" style="font:13px/18px Arial,sans-serif;color:#222">${footer}</div>`,
  };
}

export function membershipCover(base: string, sports: boolean) {
  // Outlook and other mail clients need inline styles and table-based layout independent of the app.
  const cover = sports
    ? `<img src="${escapeHtml(base)}/membership/email-cover.jpg" width="620" alt="${escapeHtml(brand)}" style="display:block;width:100%;height:auto;border:0">`
    : `<img src="${escapeHtml(base)}/brand/protech-logo-trim-dark.png" width="140" alt="${escapeHtml(brand)}" style="display:block;height:auto;border:0">`;
  return `<tr><td align="left" bgcolor="#0b1d2c" style="color:#fff;padding:${sports ? '0' : '28px 36px'}">${cover}</td></tr>`;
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
  const intro = [
    first ? 'Hey ' + first + ',' : 'Hello,',
    'Here’s your Priority Support plan for ' +
      property +
      '. You can review the benefits, read the terms and sign up when you’re ready.',
  ];
  const expires = 'Your private link expires in seven days.';
  const signoff = membershipSignature(!!link);
  const text = [...intro, action + '\n' + href, expires, signoff.text].join('\n\n');
  const p = (s: string) => `<p style="margin:0 0 14px">${s}</p>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title>
<style>@media (max-width:600px){.pt-letter{padding:22px 21px!important;font-size:15.5px!important;line-height:23px!important}.pt-review{display:block!important}}</style>
</head><body style="margin:0;padding:0;background-color:#f1f4f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">
<!--[if mso]><table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;table-layout:fixed;background-color:#fff;border-radius:14px;overflow:hidden">
${membershipCover(base, sports)}
<tr><td class="pt-letter" align="left" style="padding:28px 36px 30px;font:16px/24px Arial,sans-serif;color:#23313e;overflow-wrap:anywhere">
${intro.map((line) => p(escapeHtml(line))).join('\n')}
<p style="margin:20px 0 8px"><a class="pt-review" href="${escapeHtml(href)}" rel="noreferrer" style="display:inline-block;padding:12px 24px;border-radius:30px;text-align:center;background-color:#096bb4;color:white;font:bold 15px/22px Arial,sans-serif;text-decoration:none">${action} &nbsp; →</a></p>
<p style="font-size:14px;line-height:20px;color:#526070;margin:0 0 20px">${expires}</p>
${signoff.html}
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
