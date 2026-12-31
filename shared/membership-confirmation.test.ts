import { describe, expect, it } from 'vitest';
import { membershipConfirmation } from './membership-confirmation';
import { membershipSignature } from './membership-email';
import { samplePlan } from './membership-sample';
import { priorityBenefits } from './service-membership';
import { support } from './support-contact';

const origin = 'https://example.test';
const plan = { ...samplePlan, name: 'Avery Test', property: 'Garden Hall', benefits: priorityBenefits };
const contact = origin + '/api/service-access/support.vcf';

describe('ProTech 24/7 support confirmation', () => {
  it.each(['sports', 'standard'] as const)('makes support easy to find in both %s email formats', (theme) => {
    const { subject, html, text } = membershipConfirmation({ ...plan, theme }, origin + '/');
    expect(subject).toBe('ProTech 24/7 Support Confirmation');
    const cover = theme === 'sports' ? '/membership/email-cover.jpg' : '/brand/protech-logo-trim-dark.png';
    expect(html).toContain('src="' + origin + cover + '"');
    for (const href of ['tel:' + support.number, 'sms:' + support.number, 'mailto:' + support.email, contact]) {
      expect(html).toContain('href="' + href + '"');
    }
    expect(html).toContain(membershipSignature(true).html);
    expect(text.endsWith(membershipSignature(true).text)).toBe(true);
    for (const body of [html, text]) {
      expect(body).toContain('Hey Avery,');
      expect(body).toContain('Thanks for signing up for Priority Support at Garden Hall.');
      expect(body).toContain('payment receipt as a PDF');
      expect(body).toContain(support.email);
      expect(body).toContain(support.phone);
      expect(body).toContain(contact);
      expect(body.indexOf(support.phone)).toBeLessThan(body.indexOf('What’s included'));
      expect(body.split('Ben Longjohn')).toHaveLength(2);
      expect(body).not.toContain('Preview only');
      expect(body).not.toContain(plan.address);
      expect(body).not.toMatch(/\$|#membership|Review my support plan|\/service-access\/(?!support\.vcf)/);
      for (const { title } of priorityBenefits) expect(body).toContain(title);
      expect(body).toContain('first response within 30 minutes');
      expect(body).toContain('Hourly rates apply');
      expect(body).toContain('within five days');
      expect(body).toContain('one technician during business hours');
      expect(body).toContain('After-hours rates are separate');
      expect(body).toContain('Separate travel time may still be billable');
    }
  });

  it('uses the signed benefits and excludes the consent, private details and signatory from the email', () => {
    const signed = { name: 'Private signer', consent: 'Private authorization', at: '2026-12-29T15:25:00Z' };
    const benefits = [{ title: 'Trip fee waived', body: 'One service visit per year at this location.' }];
    const { html, text } = membershipConfirmation({ ...plan, signed, benefits }, origin);
    for (const body of [html, text]) {
      expect(body).toContain(benefits[0].body);
      expect(body).not.toMatch(/Private signer|Private authorization|30-minute response|Separate travel time/);
    }
  });

  it('labels the synthetic preview and shows the same default coverage as the plan page', () => {
    const { html, text } = membershipConfirmation(samplePlan, origin, true);
    for (const body of [html, text]) {
      expect(body).toContain('Preview only. No charge or membership.');
      expect(body).toContain('sample PDF receipt');
      expect(body).not.toContain('Thanks for signing up');
      for (const { title } of priorityBenefits) expect(body).toContain(title);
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
