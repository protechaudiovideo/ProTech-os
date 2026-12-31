import { describe, expect, it } from 'vitest';
import { membershipConfirmation } from './membership-confirmation';
import { membershipSignature } from './membership-email';
import { samplePlan } from './membership-sample';
import { priorityBenefits } from './service-membership';
import { support } from './support-contact';

const origin = 'https://example.test';
const plan = { ...samplePlan, name: 'Avery Test', property: 'Garden Hall', benefits: priorityBenefits };
const contact = origin + '/api/service-access/support.vcf';
const summary = [
  ['headset', '24/7 remote support', 'Nights, weekends and holidays'],
  ['timer', '30-minute first response', 'For every support request'],
  ['monitor-cog', 'Remote specialists', 'By appointment, billed hourly'],
  ['calendar-clock', 'Urgent on-site help', 'Visit offered within five days'],
  ['calendar-check-2', 'Priority scheduling', 'Ahead of standard requests'],
  ['tags', 'Preferred labor rates', 'One tech, business hours'],
  ['clipboard-check', 'Annual system review', 'A yearly technology check-in'],
  ['route', 'Standard trip fee waived', 'Travel time may still apply'],
];

describe('ProTech 24/7 support confirmation', () => {
  it.each(['sports', 'standard'] as const)('makes support easy to find in both %s email formats', (theme) => {
    const { subject, html, text } = membershipConfirmation({ ...plan, theme }, origin + '/');
    expect(subject).toBe('ProTech 24/7 Support Confirmation');
    const cover = theme === 'sports' ? '/membership/email-cover.jpg' : '/brand/protech-logo-trim-dark.png';
    expect(html).toContain('src="' + origin + cover + '"');
    for (const href of ['tel:' + support.number, 'sms:' + support.number, 'mailto:' + support.email, contact]) {
      expect(html).toContain('href="' + href + '"');
    }
    expect(html).toMatch(/#0a233b/i);
    expect(html).toMatch(/#2ba5f7/i);
    for (const action of ['Call', 'Text', 'Email', 'Add to contacts']) {
      expect(html.replace(/<[^>]*>/g, ' ')).toContain(action);
    }
    expect(html).toContain(membershipSignature().html);
    expect(text).toContain('Thanks,\nBen');
    for (const body of [html, text]) {
      const copy = body.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
      expect(copy).toContain('Congratulations, Avery!');
      expect(copy).toContain('Priority Support is active at Garden Hall.');
      expect(copy).toContain('Your PDF receipt is attached.');
      expect(body).toContain(support.email);
      expect(body).toContain(support.phone);
      expect(body).toContain(contact);
      expect(body.indexOf(support.phone)).toBeLessThan(body.indexOf('What’s included'));
      expect(body.match(/\bBen\b/g)).toHaveLength(1);
      expect(body).not.toMatch(/Longjohn|Owner \| System Designer|398-3756|Preview only/);
      expect(body).not.toContain(plan.address);
      expect(body).not.toMatch(/\$|#membership|Review my support plan|\/service-access\/(?!support\.vcf)/);
      for (const [, title, caption] of summary) {
        expect(copy).toContain(title);
        expect(copy).toContain(caption);
      }
      for (const benefit of priorityBenefits) expect(copy).not.toContain(benefit.body);
    }
    for (const [icon] of summary) expect(html).toContain('src="' + origin + '/membership/icons/' + icon + '.png"');
  });

  it('uses the signed benefits and excludes the consent, private details and signatory from the email', () => {
    const signed = { name: 'Private signer', consent: 'Private authorization', at: '2026-12-29T15:25:00Z' };
    const benefits = [{ title: 'Trip fee waived', body: 'One service visit per year at this location.' }];
    const { html, text } = membershipConfirmation({ ...plan, signed, benefits }, origin);
    for (const body of [html, text]) {
      expect(body).toContain(benefits[0].body);
      expect(body).not.toMatch(/Private signer|Private authorization|30-minute first response|Travel time may still apply/);
    }
  });

  it('labels the synthetic preview and shows the same default coverage as the plan page', () => {
    const { html, text } = membershipConfirmation(samplePlan, origin, true);
    for (const body of [html, text]) {
      expect(body).toContain('Preview only. No charge or membership.');
      expect(body).toContain('sample PDF receipt');
      expect(body).not.toMatch(/Congratulations|Priority Support is active|Longjohn/);
      for (const [, title] of summary) expect(body).toContain(title);
    }
  });

  it('escapes all client and plan fields and rejects unsafe or private site URLs', () => {
    const { html, text, subject } = membershipConfirmation(
      {
        ...plan,
        name: '<script> Bad',
        property: 'Lee’s <img onerror="run"> & Co.\r\nBcc: bad',
        benefits: [{ title: '<svg/onload=1>', body: '<a href="https://example.invalid">go</a>' }],
      },
      origin,
    );
    expect(subject).toBe('ProTech 24/7 Support Confirmation');
    expect(html).not.toMatch(/<script>|<img onerror|<svg|href="https:\/\/example.invalid/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;svg/onload=1&gt;');
    expect(html).toContain('Lee’s &lt;img onerror=&quot;run&quot;&gt; &amp; Co.');
    expect(html).toContain('&lt;a href=&quot;https://example.invalid&quot;');
    expect(text).not.toMatch(/[\r\n]Bcc:/);
    for (const unsafe of [
      'http://example.test',
      'https://ben:key@example.test',
      origin + '/service-access/secret',
      origin + '?key=secret',
      origin + '#private',
      'javascript:alert(1)',
    ]) {
      expect(() => membershipConfirmation(plan, unsafe)).toThrow();
    }
  });
});
