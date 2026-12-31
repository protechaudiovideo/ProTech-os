import { describe, expect, it } from 'vitest';
import { invitationEmail, invitationFile } from './membership-email';
import type { MembershipPlan } from './service-membership';

const plan: MembershipPlan = {
  name: 'Avery Test',
  property: 'Garden Hall',
  address: '123 Example Street',
  theme: 'sports',
  cadence: 'annual',
  monthly: 16900,
  amount: 182520,
  starts: null,
  tax: 'unresolved',
};
const origin = 'https://membership.example.test';
const link = origin + '/service-access/' + 'Ab_d-5'.repeat(7) + 'Q';
const recipient = 'client+fixture@example.test';

describe('Priority membership invitation', () => {
  it('keeps both preview formats personal and the review button inert', () => {
    const preview = invitationEmail(plan, origin);
    expect(preview.subject).toBe('Your Priority Support plan for Garden Hall');
    expect(preview.html).toContain('href="#membership"');
    expect(preview.html).toContain('src="' + origin + '/membership/email-cover.jpg"');
    expect(preview.text).toContain('#membership');
    for (const body of [preview.html, preview.text]) {
      expect(body).toMatch(/(?:Hey|Hi) Avery,/);
      expect(body).toContain('Ben Longjohn');
      expect(body.match(/Review my support plan/g)).toHaveLength(1);
      expect(body).toContain('expires in seven days');
      expect(body).not.toContain('/service-access/');
      expect(body).not.toContain(plan.address);
    }
    expect(() => invitationFile(preview, recipient)).toThrow(/private service link/);
  });

  it.each(['sports', 'standard'] as const)(
    'keeps the %s invitation short and leaves pricing and billing changes on the plan',
    (theme) => {
      const offer = { ...plan, theme };
      const email = invitationEmail(offer, origin, link);
      const cover = theme === 'sports' ? '/membership/email-cover.jpg' : '/brand/protech-logo-trim-dark.png';
      expect(email.html).toContain('src="' + origin + cover + '"');
      expect(email.html).toContain('href="' + link + '"');
      expect(email.subject).toBe('Your Priority Support plan for Garden Hall');
      for (const body of [email.text, email.html]) {
        const copy = body.replace(/<[^>]*>/g, ' ');
        expect(copy).toMatch(/benefits/i);
        expect(copy).not.toMatch(/\$|\b(?:discount|annual|monthly|tax|billing|billed|savings)\b/i);
        expect(copy).not.toMatch(/cable box|during a game|delay|30 minutes|pay twice|confirm the change/i);
        expect(copy.match(/Review my support plan/g)).toHaveLength(1);
        expect(body.split(link)).toHaveLength(2);
      }
      expect(invitationEmail({ ...offer, tax: 'exempt', replacesBilling: true }, origin, link)).toEqual(email);
      const monthly = { ...offer, cadence: 'monthly', amount: 16900, tax: 'inclusive' } as const;
      expect(invitationEmail(monthly, origin, link)).toEqual(email);
      expect(invitationEmail({ ...monthly, replacesBilling: true }, origin, link)).toEqual(email);
    },
  );

  it('uses the Gmail sign-off once in each format and keeps the signature link inert in previews', () => {
    const preview = invitationEmail(plan, origin);
    const draft = invitationEmail(plan, origin, link);
    const signature =
      'Best,\nBen\n\n--\nBen Longjohn\nOwner | System Designer\nProTech Audio & Video\nprotechaudiovideo.com\nOffice: (267) 398-3756\n24/7 Support: (267) 214-6664';
    for (const email of [preview, draft]) {
      expect(email.text.endsWith(signature)).toBe(true);
      expect(email.text.match(/Ben Longjohn/g)).toHaveLength(1);
      expect(email.html.match(/Ben Longjohn/g)).toHaveLength(1);
      expect(email.html).toContain('Owner | System Designer');
      expect(email.html).toContain('24/7 Support: (267) 214-6664');
    }
    expect(preview.html.match(/href=/g)).toHaveLength(1);
    expect(draft.html).toContain('href="https://protechaudiovideo.com"');
    expect(draft.html.match(/href=/g)).toHaveLength(2);
  });

  it('escapes customer text and rejects extra recipients and injected headers', () => {
    const email = invitationEmail(
      { ...plan, property: 'Lee’s <img onerror="run"> & Co.\nBcc: bad', name: '<script> Doe' },
      origin,
      link,
    );
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).not.toMatch(/<script>|<img onerror/);
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('&lt;img onerror=&quot;run&quot;&gt; &amp; Co.');
    for (const value of [
      'bad',
      recipient + '\r\nBcc: b@example.test',
      recipient + ',b@example.test',
      recipient + '\n',
    ]) {
      expect(() => invitationFile(email, value)).toThrow(/single email address/);
    }
  });

  it('permits only canonical same-site URLs and no active link from a local preview', () => {
    for (const wrong of [
      '',
      link.replace('https:', 'http:'),
      link.replace(origin, origin + '.invalid'),
      link.replace(origin, origin + '@example.test'),
      link + '?redirect=/other',
      link + '#other',
      link + '\n',
      link.slice(0, -1),
      link + 'x',
      '/service-access/test',
      link.replace('/service-access/', '/admin/../service-access/'),
      'javascript:alert(1)',
    ])
      expect(() => invitationEmail(plan, origin, wrong)).toThrow();
    expect(() => invitationEmail(plan, 'https://u:p@example.test')).toThrow();
    expect(() => invitationEmail(plan, 'http://example.test')).toThrow();
    expect(invitationEmail(plan, 'http://127.0.0.1:5173').html).toContain('href="#membership"');
    expect(() => invitationEmail(plan, 'http://localhost', link.replace(origin, 'http://localhost'))).toThrow();
  });

  it('round-trips non-ASCII subjects, both MIME alternatives and one identical link in an unsent draft', () => {
    const email = invitationEmail({ ...plan, property: '🍽️ L’établissement du théâtre 長庚'.repeat(3) }, origin, link);
    const file = invitationFile(email, recipient);
    expect(file).toContain('X-Unsent: 1\r\n');
    expect(file).toContain('To: ' + recipient + '\r\n');
    expect(file).not.toMatch(/[^\x00-\x7f]|(?<!\r)\n|\r(?!\n)/);
    const words = [...file.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g)];
    expect(words.map((m) => Buffer.from(m[1], 'base64').toString()).join('')).toBe(email.subject);
    const boundary = /multipart\/alternative; boundary="([^"]+)"/.exec(file)![1];
    const [, plain, html, end] = file.split('--' + boundary);
    expect(end).toBe('--\r\n');
    for (const [segment, type, content] of [
      [plain, 'plain', email.text],
      [html, 'html', email.html],
    ]) {
      const [header, body] = segment.split('\r\n\r\n');
      expect(header).toContain('Content-Type: text/' + type + '; charset=UTF-8');
      expect(header).toContain('Content-Transfer-Encoding: base64');
      expect(body.split('\r\n').every((line) => line.length <= 76)).toBe(true);
      expect(Buffer.from(body, 'base64').toString().replaceAll('\r\n', '\n')).toBe(content);
    }
    expect(() => invitationFile({ ...email, text: email.text.replace(link, '#membership') }, recipient)).toThrow();
  });
});
