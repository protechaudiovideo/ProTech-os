import {
  escapeHtml,
  mailFont,
  membershipCover,
  membershipLetter,
  membershipSignature,
  singleLine,
} from './membership-email';
import { priorityBenefits, type MembershipPlan } from './service-membership';
import { support } from './support-contact';

const subject = 'ProTech 24/7 Support Confirmation';
const preview = 'Preview only. No charge or membership.';
const included = 'What’s included';
const save = 'Add to contacts';

const captions: Record<string, [string, string, string]> = {
  '24/7 remote support': ['headset', '24/7 remote support', 'Nights, weekends and holidays'],
  '30-minute response': ['timer', '30-minute first response', 'For every support request'],
  'Advanced Support': ['monitor-cog', 'Remote specialists', 'By appointment, billed hourly'],
  'Urgent on-site help': ['calendar-clock', 'Urgent on-site help', 'Visit offered within five days'],
  'Priority scheduling': ['calendar-check-2', 'Priority scheduling', 'Ahead of standard requests'],
  'Preferred labor rates': ['tags', 'Preferred labor rates', 'One tech, business hours'],
  'Annual technology review': ['clipboard-check', 'Annual system review', 'A yearly technology check-in'],
  'Trip fee waived': ['route', 'Standard trip fee waived', 'Travel time may still apply'],
};

// Only summarize a complete match. Keep any custom signed text and the signed order.
function recap({ title, body }: { title: string; body: string }) {
  const match = priorityBenefits.find((b) => b.title === title && b.body === body);
  const caption = match && captions[match.title];
  return caption
    ? { icon: caption[0], title: caption[1], body: caption[2] }
    : {
        icon: 'clipboard-check',
        title: singleLine(title),
        body: singleLine(body),
      };
}

function icon(site: string, name: string, size: number) {
  return `<img src="${escapeHtml(site)}/membership/icons/${name}.png" alt="" width="${size}" height="${size}" style="display:inline-block;vertical-align:middle;border:0">`;
}

const table = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
function supportCard(site: string, contact: string) {
  const tel = 'tel:' + support.number;
  const mail = 'mailto:' + support.email;
  const links = [
    ['Call', 'phone', tel],
    ['Text', 'message-circle', 'sms:' + support.number],
    ['Email', 'mail', mail],
  ];
  const actions = links
    .map(
      ([label, image, href], i) =>
        `<td width="33%" align="center" style="${i ? 'border-left:1px solid #41566a;' : ''}font:600 14px/18px ${mailFont}"><a href="${href}" style="display:block;color:#fff;text-decoration:none">${icon(site, image, 16)}&nbsp; ${label}</a></td>`,
    )
    .join('');
  return `<table ${table} style="table-layout:fixed">
<tr><td class="pt-card" bgcolor="#0a233b" style="border-radius:16px;padding:20px 23px 0;color:white;background-color:#0a233b;background-image:linear-gradient(90deg,#0a233b 3%,rgba(10,35,59,0) 90%),repeating-radial-gradient(circle at 88% 50%,transparent 0,transparent 14px,rgba(103,200,255,.14) 15px,transparent 16px);font:17px/22px ${mailFont}">
<strong>${icon(site, 'help', 22)}&nbsp; 24/7 support</strong>
<table ${table} style="table-layout:fixed">
<tr><td style="padding:11px 0 17px;font-size:0;line-height:0">
<!--[if mso]><table role="presentation" width="502"><tr><td width="295"><![endif]-->
<div style="display:inline-block;vertical-align:middle;width:295px;max-width:100%">
<a href="${tel}" style="color:#fff;text-decoration:none;font:bold 24px/33px ${mailFont};letter-spacing:-.7px">${support.phone}</a><br>
<a href="${mail}" style="color:#e1f3ff;text-decoration:none;font:14px/21px ${mailFont}">${support.email}</a>
</div><!--[if mso]></td><td width="207"><![endif]--><div class="pt-save-box" style="display:inline-block;vertical-align:middle;text-align:right;width:207px;max-width:100%;padding:6px 0">
<a class="pt-save" href="${escapeHtml(contact)}" rel="noreferrer" style="display:inline-block;padding:12px 18px;border-radius:30px;background-color:#2BA5F7;color:white;font:bold 15px/20px ${mailFont};text-align:center;text-decoration:none;mso-padding-alt:12px 18px">${icon(site, 'contact-round', 19)}&nbsp; ${save}</a></div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
<tr><td style="padding:12px 0;border-top:1px solid #41566a"><table ${table} style="table-layout:fixed"><tr>${actions}</tr></table></td></tr>
</table></td></tr></table>`;
}

function benefitRows(site: string, benefits: ReturnType<typeof recap>[]) {
  const cells = benefits.map(
    ({ icon: image, title, body }, index) =>
      `<td class="pt-benefit" valign="top" width="50%" style="padding:0 ${index % 2 ? '0 0 8px' : '8px 0 0'}">
<table ${table} style="table-layout:fixed;${index >= 2 ? 'border-top:1px solid #dfe7ee;' : ''}"><tr>
<td width="37" valign="middle" style="line-height:0">${icon(site, image, 26)}</td>
<td style="padding:12px 0;color:#617489;font:13px/18px ${mailFont}">
<h3 style="font:bold 15px/20px ${mailFont};letter-spacing:-.15px;color:#0a243b;margin:0 0 2px">${escapeHtml(title)}</h3>${escapeHtml(body)}
</td></tr></table></td>`,
  );
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += 2) rows.push('<tr>' + cells[i] + (cells[i + 1] ?? '') + '</tr>');
  return `<table ${table} style="table-layout:fixed">${rows.join('')}</table>`;
}

/** Render only for a confirmed first payment or a distinctly labeled preview. */
export function membershipConfirmation(plan: MembershipPlan, origin: string, sample = false) {
  const site = new URL(origin);
  if (site.protocol !== 'https:' || site.href !== site.origin + '/')
    throw new Error('Use a secure site origin for support confirmations.');
  const contact = site.origin + '/api/service-access/support.vcf';
  const first = singleLine(plan.name).split(' ')[0];
  const greeting = sample ? 'Priority Support preview' : first ? 'Congratulations, ' + first + '!' : 'Congratulations!';
  const property = singleLine(plan.property);
  const intro = sample ? 'A preview for ' : 'Priority Support is active at ';
  const receipt = sample ? 'A sample PDF receipt is attached.' : 'Your PDF receipt is attached.';
  const benefits = (plan.benefits ?? priorityBenefits).map(recap);
  const signature = membershipSignature();
  const text = [
    ...(sample ? [preview] : []),
    greeting,
    intro + property + '.',
    ['Call or text us 24/7', support.phone, support.email, save, contact].join('\n'),
    included,
    ...benefits.map(({ title, body }) => title + '\n' + body),
    receipt,
    signature.text,
  ].join('\n\n');

  const html = membershipLetter(
    site.origin,
    subject,
    `.pt-card{padding:18px 18px 0!important}
.pt-save-box,.pt-benefit,.pt-sign,.pt-file{display:block!important;width:100%!important;padding:0!important;text-align:left!important}
.pt-save{display:block!important;margin-top:12px!important}
.pt-benefit table{border-top:1px solid #dfe7ee!important}
.pt-benefit td:last-child{padding:9px 0!important}
.pt-greeting{font-size:27px!important;line-height:32px!important}
.pt-file{margin-top:14px!important}`,
    `${sample ? `<tr><td align="center" style="padding:10px 16px;font:bold 14px/20px ${mailFont};background-color:#fff2ce;color:#634300">${preview}</td></tr>` : ''}
${membershipCover(site.origin, plan.theme === 'sports')}
<tr><td class="pt-letter" align="left" style="padding:30px 36px 32px;font:16px/24px ${mailFont};color:#0a243b">
<h1 class="pt-greeting" style="margin:0 0 7px;font:bold 35px/39px ${mailFont};letter-spacing:-1.2px">${escapeHtml(greeting)}</h1>
<p style="margin:0 0 20px;color:#364d62;text-wrap:balance">${intro}<strong style="color:#0a243b">${escapeHtml(property)}.</strong></p>
${supportCard(site.origin, contact)}
<h2 style="margin:25px 0 10px;font:bold 22px/26px ${mailFont};letter-spacing:-.65px">${included}</h2>
${benefitRows(site.origin, benefits)}
<div style="margin-top:15px;border-top:1px solid #dfe7ee;padding-top:19px">
<table ${table}><tr><td class="pt-sign">${signature.html}</td>
<td class="pt-file" align="right" style="font:13px/18px ${mailFont};color:#617489">${icon(site.origin, 'paperclip', 16)}&nbsp; ${receipt}</td></tr></table></div>
</td></tr>`,
  );
  return { subject, html, text };
}
