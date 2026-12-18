import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ClientProfile } from '@/pages/crm/client-profile';

const page = 'https://app.notion.com/p/0123456789abcdef0123456789abcdef';
const block = [
  'Notion client profile · 2026-12-14',
  'Preferred contact — Text',
  'Confirm the visit a day ahead. Partner unconfirmed.',
  page,
].join('\r\n');

function render(notes: string | null, profile: unknown = null, showEmpty = false) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['/api/crm/customers/client-1/profile'], { profile });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ClientProfile, { customerId: 'client-1', notes, showEmpty })));
}

describe('Clients profile', () => {
  it('leaves ordinary CRM notes unchanged and renders no empty profile', () => {
    expect(render(null)).toBe('');
    expect(render(null, null, true)).toContain('>—<');
    expect(render('Use <side door>\nKids: 2')).toContain('Use &lt;side door&gt;\nKids: 2');
  });

  it('keeps uncertainty and surrounding notes while replacing a legacy Notion link with an action', () => {
    const html = render('Earlier note.\n' + block + '\nLater note.');
    expect(html).toContain('Earlier note.');
    expect(html).toContain('Later note.');
    expect(html).toContain('>Preferred contact<');
    expect(html).toContain('>Text<');
    expect(html).toContain('Dec 14, 2026');
    expect(html).toContain('Partner unconfirmed.');
    expect(html).toContain('Open in Notion');
    expect(html).toContain(`href="${page}"`);
    expect(html.split(page)).toHaveLength(2);
    expect(html).toContain('noopener noreferrer');
  });

  it('renders the detailed profile once and keeps user notes separate', () => {
    const profile = {
      url: page, updated: '2026-12-16', preferred: 'Phone', communication: 'Call before 2pm.',
      sections: [
        { title: 'Household', items: ['Partner: Sam (unconfirmed)', 'Children: Taylor and Casey'] },
        { title: 'Preferences', items: ['Use matching remotes.'] },
        { title: 'Service history', items: ['Site visit', 'Design', 'Install', 'Check-in'] },
      ],
    };
    for (const notes of [null, block + '\nPlease park on the street.']) {
      const html = render(notes, profile, true);
      expect(html).not.toContain('>—<');
      expect(html).toContain('>Phone<');
      expect(html).toContain('Call before 2pm.');
      expect(html).toContain('Sam (unconfirmed)');
      expect(html).toContain('Taylor and Casey');
      expect(html).toContain('Use matching remotes.');
      expect(html).toMatch(/<summary[^>]*>Service history/);
      expect(html).toContain('Check-in');
      expect(html).not.toContain('Confirm the visit');
      expect(html.split('Open in Notion')).toHaveLength(2);
      if (notes) expect(html).toContain('Please park on the street.');
    }
  });

  it('does not turn malformed URLs or impersonator domains into clickable links', () => {
    for (const bad of ['javascript:alert(1)', page.replace('notion.com', 'notion.com.example.org'), page.replace('https:', 'http:'), page.replace('notion.com', 'notion.com@example.org')]) {
      const html = render(block.replace(page, bad));
      expect(html).not.toContain('href=');
      expect(html).toContain(bad);
    }
  });
});
