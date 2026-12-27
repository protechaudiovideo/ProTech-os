// The client portal (docs/features/client-portal.md): one private link per job, no login. Pages:
//   /portal/<token>                        the job: proposals, change orders, invoices, payments, signed documents
//   /portal/<token>/proposals/<id>         one proposal: options, accept and sign, deposit
//   /portal/<token>/change-orders/<id>     one change order: accept and sign or decline, pay
import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LayoutRow } from '@/components/ui/layout-stack';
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
    <ProposalPage key={proposal[1]} token={token} id={proposal[1]!} statusFrame={PortalFrame} />
  );
  return (
    <PortalFrame token={token}>
      {co ? <ChangeOrderPage key={co[1]} token={token} id={co[1]!} />
          : <PortalHome token={token} />}
    </PortalFrame>
  );
}

function PortalFrame({ token, children }: { token: string; children: ReactNode }) {
  return (
    <div className="min-h-svh bg-muted/30">
      <header data-portal-header className="top-row-divider sticky top-0 z-20 bg-background">
        <LayoutRow space="group" className="top-row mx-auto max-w-3xl justify-between px-4">
          <Link href={`/portal/${token}`} className="flex items-center" aria-label="Your project page" data-testid="link-portal-home"><BrandLogo className="h-8" /></Link>
          <span className="text-xs text-muted-foreground">Your private project page</span>
        </LayoutRow>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-32 pt-5">
        {children}
      </main>
    </div>
  );
}
