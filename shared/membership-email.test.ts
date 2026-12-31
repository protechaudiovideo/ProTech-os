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
    expect(preview.html).toContain('class="pt-frame" align="center" bgcolor="#f1f4f7" style="padding:32px 0"');
    expect(preview.html).toContain('.pt-frame{padding:16px 0!important}');
    expect(preview.html).toContain('href="#membership"');
    expect(preview.html).toContain(origin + '/membership/priority-cover.jpg');
    expect(preview.text).toContain('#membership');
    for (const body of [preview.html, preview.text]) {
      expect(body).toMatch(/(?:Hey|Hi) Avery,/);
      expect(body.match(/Review my support plan/g)).toHaveLength(1);
      expect(body).toContain('expires in 7 days');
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
      expect(email.html).toContain('src="' + origin + '/brand/protech-logo-trim-dark.png"');
      expect(email.html.includes(origin + '/membership/priority-cover.jpg')).toBe(theme === 'sports');
      expect(email.html).toMatch(/#2ba5f7/i);
      const header = email.html.split('</head>')[1].split('Hey Avery,')[0];
      expect(header).toContain('Priority Support');
      expect(header).toContain(plan.property);
      expect(email.html).toContain('href="' + link + '"');
      expect(email.subject).toBe('Your Priority Support plan for Garden Hall');
      for (const body of [email.text, email.html]) {
        const copy = body.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
        expect(copy).toContain('Here’s your Priority Support plan for Garden Hall.');
        expect(copy).toContain('You can review the benefits and terms, then sign up when you’re ready.');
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

  it('signs previews and private drafts once with Ben’s first name and no footer links', () => {
    for (const email of [invitationEmail(plan, origin), invitationEmail(plan, origin, link)]) {
      expect(email.text.endsWith('Thanks,\nBen')).toBe(true);
      expect(email.html.replace(/<[^>]*>/g, ' ')).toMatch(/Thanks,\s+Ben\s*$/);
      expect(email.html.match(/<a\s/gi)).toHaveLength(1);
      for (const body of [email.text, email.html]) {
        expect(body.match(/\bBen\b/g)).toHaveLength(1);
        expect(body).not.toMatch(/Longjohn|Owner \| System Designer|\(267\)|Office:|24\/7 Support:/);
      }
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
    expect(file).toContain('From: Ben Longjohn <ben@protechaudiovideo.com>\r\n');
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
