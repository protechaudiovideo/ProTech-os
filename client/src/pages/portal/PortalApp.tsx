// The client portal (docs/features/client-portal.md): one private link per job, no login. Pages:
//   /portal/<token>                        the job: proposals, change orders, invoices, payments, signed documents
//   /portal/<token>/proposals/<id>         one proposal: options, accept and sign, deposit
//   /portal/<token>/change-orders/<id>     one change order: accept and sign or decline, pay
import { useEffect } from 'react';
import { Link, useLocation } from 'wouter';
import { BrandLogo } from '@/components/brand-logo';
import { PortalHome } from './PortalHome';
import { ProposalPage } from './ProposalPage';
import { ChangeOrderPage } from './ChangeOrderPage';

export default function PortalApp({ token }: { token: string }) {
  const [location] = useLocation();
  const rest = location.slice(`/portal/${token}`.length);
  useEffect(() => {
    // Private pages: never indexed, never sent as a referrer.
    const tags = [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']].map(([name, content]) => {
      const m = document.createElement('meta');
      m.name = name!;
      m.content = content!;
      document.head.appendChild(m);
      return m;
    });
    const title = document.title;
    document.title = 'Your project · ProTech Audio & Video';
    return () => { tags.forEach((t) => t.remove()); document.title = title; };
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [rest]);

  const proposal = /^\/proposals\/([A-Za-z0-9_\-:.]+)$/.exec(rest);
  const co = /^\/change-orders\/([0-9a-f-]{36})$/.exec(rest);
  if (proposal) return (
    <main className="proposal-page light">
      <ProposalPage key={proposal[1]} token={token} id={proposal[1]!} />
    </main>
  );
  return (
    <div className="min-h-svh bg-muted/30">
      <header data-portal-header className="top-row-divider sticky top-0 z-20 bg-background">
        <div className="top-row mx-auto flex max-w-3xl justify-between gap-3 px-4">
          <Link href={`/portal/${token}`} className="flex items-center" aria-label="Your project page" data-testid="link-portal-home"><BrandLogo className="h-8" /></Link>
          <span className="text-xs text-muted-foreground">Your private project page</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-32 pt-5">
        {co ? <ChangeOrderPage key={co[1]} token={token} id={co[1]!} />
            : <PortalHome token={token} />}
      </main>
    </div>
  );
}
