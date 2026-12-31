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
  it('keeps both preview formats inert and faithfully describes annual savings', () => {
    const preview = invitationEmail(plan, origin);
    expect(preview.subject).toBe('Your Priority Support plan for Garden Hall');
    expect(preview.html).toContain('href="#membership"');
    expect(preview.html).toContain('src="' + origin + '/membership/email-cover.jpg"');
    expect(preview.html).toContain('<strong>$1,825.20 for the year</strong> before tax.');
    for (const body of [preview.html, preview.text]) {
      expect(body).toContain('Hey Avery,');
      expect(body).toContain('one cable box again during a game');
      expect(body).toContain('within 30 minutes');
      expect(body).toContain('10% annual discount');
      expect(body).toContain('That saves you $202.80 compared with paying monthly.');
      expect(body).toContain('Review my support plan');
      expect(body).toContain('expires in seven days');
      expect(body).not.toContain('/service-access/');
      expect(body).not.toContain(plan.address);
    }
    expect(() => invitationFile(preview, recipient)).toThrow(/private service link/);
  });

  it('distinguishes requested monthly billing, standard copy and tax treatment', () => {
    const monthly = invitationEmail(
      { ...plan, theme: 'standard', cadence: 'monthly', amount: 16900, tax: 'inclusive' },
      origin,
      link,
    );
    expect(monthly.html).toContain('/brand/protech-logo-trim-dark.png');
    expect(monthly.html).toContain('href="' + link + '"');
    expect(monthly.text).toContain('$169.00 per month including tax.');
    for (const body of [monthly.text, monthly.html]) {
      expect(body).not.toMatch(/game|cable box|delay|annual|saves|year|discount|before tax/);
      expect(body.split(link)).toHaveLength(2);
    }
    expect(invitationEmail({ ...plan, tax: 'exempt' }, origin).text).toContain('$1,825.20 for the year.');
  });

  it.each([
    ['annual', 182520, 'This would replace monthly billing'],
    ['monthly', 16900, 'This would replace your current billing arrangement'],
  ] as const)('explains replacement %s billing in both formats', (cadence, amount, change) => {
    const email = invitationEmail({ ...plan, cadence, amount, replacesBilling: true }, origin, link);
    for (const body of [email.text, email.html]) {
      expect(body).toContain(change + ' for the same coverage.');
      expect(body).toContain('We’ll account for any time already billed so you don’t pay twice.');
      expect(body).toContain('read the terms and confirm the change here.');
      expect(body).not.toContain('sign up here');
    }
  });

  it('escapes customer text and rejects extra recipients and injected headers', () => {
    const email = invitationEmail(
      { ...plan, property: 'Lee’s <img onerror="run"> & Co.\nBcc: bad', name: '<script> Doe' },
      origin,
      link,
    );
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).not.toMatch(/<script>|<img onerror/);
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
