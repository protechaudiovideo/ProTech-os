// The page a customer opens from their private link: their proposals and signed documents. No login.
// Plan 5.9: proposals ProTech shared show here as the fixed copy that was presented; the client accepts by signing
// with ProTech Sign and then sees the deposit instructions (online payment only if ProTech switched it on).
import { Button } from '@/components/ui/button';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileSignature, FileText } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BrandLogo } from '@/components/brand-logo';
import { rowLink } from './clean-kit';

const CustomerProposal = lazy(() => import('./customer-proposal'));

interface Doc { kind: string; title: string; occurredAt: string }
export interface SharedProposal { id: string; title: string; number: string; version: number; totalCents: number; sharedAt: string; state: 'open' | 'signing' | 'accepted' | 'expired' | 'replaced' | 'withdrawn' }
interface LinkData { customerName: string; proposals: Doc[]; signatures: Doc[]; sharedProposals?: SharedProposal[] }

export const STATE_LABELS: Record<SharedProposal['state'], string> = {
  open: 'Ready for you to review',
  signing: 'Waiting for your signature',
  accepted: 'Accepted',
  expired: 'Expired',
  replaced: 'Replaced by a newer version',
  withdrawn: 'Being updated',
};

const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function selectedFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get('proposal');
}

export function CustomerLinkPage({ token }: { token: string }) {
  const { data, error, isLoading } = useQuery<LinkData>({ queryKey: [`/api/public/customer-link/${token}`], retry: false });
  const [selected, setSelected] = useState<string | null>(selectedFromUrl);
  useEffect(() => {
    const onPop = () => setSelected(selectedFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const open = (id: string | null) => {
    const url = id ? `${window.location.pathname}?proposal=${encodeURIComponent(id)}` : window.location.pathname;
    window.history.pushState(null, '', url);
    setSelected(id);
    window.scrollTo(0, 0);
  };
  const shared = data?.sharedProposals ?? [];
  return (
    <div className="min-h-svh bg-background px-4 pb-8">
      <div className={`mx-auto space-y-6 ${selected ? 'max-w-4xl' : 'max-w-2xl'}`}>
        <div className="top-row flex"><BrandLogo className="h-10" /></div>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && (
          <Card><CardContent className="py-8 text-center text-sm" data-testid="text-link-invalid">
            {error instanceof ApiError && error.status === 404 ? 'This link is no longer active. Please ask ProTech for a new one.' : 'This page could not load. Please try again later.'}
          </CardContent></Card>
        )}
        {data && selected && (
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
            <CustomerProposal token={token} publicationId={selected} onBack={() => open(null)} />
          </Suspense>
        )}
        {data && !selected && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-link-customer">{data.customerName}</h1>
            {shared.length > 0 && (
              <Card data-testid="card-shared-proposals">
                <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><FileText className="size-4" /> Your proposals</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {shared.map((p) => (
                    <Button surface="row"
                      key={p.id}
                      type="button"
                      tabIndex={0}
                      onClick={() => open(p.id)}
                      className={cn(rowLink, 'relative rounded-md border p-3 focus-visible:-outline-offset-3!',
                        'max-[375px]:flex-col max-[375px]:items-start max-[375px]:gap-1 max-[375px]:py-2 max-[375px]:pr-8')}
                      data-testid={`button-open-proposal-${p.id}`}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className="block font-medium">{p.title}</span>
                        <span className="block text-xs text-muted-foreground">Version {p.version} · {money(p.totalCents)}</span>
                      </span>
                      <span className="flex max-w-[45%] shrink-0 items-center gap-2 max-[375px]:max-w-full">
                        <Badge wrap variant={p.state === 'accepted' ? 'default' : p.state === 'open' || p.state === 'signing' ? 'secondary' : 'outline'}>{STATE_LABELS[p.state]}</Badge>
                        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground max-[375px]:absolute max-[375px]:right-2 max-[375px]:top-1/2 max-[375px]:-translate-y-1/2" />
                      </span>
                    </Button>
                  ))}
                </CardContent>
              </Card>
            )}
            <DocList title={shared.length ? 'Proposal history' : 'Proposals'} icon={<FileText className="size-4" />} docs={data.proposals} empty="No proposals yet." />
            <DocList title="Signed documents" icon={<FileSignature className="size-4" />} docs={data.signatures} empty="No signed documents yet." />
          </>
        )}
      </div>
    </div>
  );
}

function DocList({ title, icon, docs, empty }: { title: string; icon: React.ReactNode; docs: Doc[]; empty: string }) {
  if (!docs.length) return (
    <details className="rounded-xl border bg-card px-4">
      <summary className="cursor-pointer py-3 font-medium">{title} <span className="ml-1 text-muted-foreground">0</span></summary>
      <p className="pb-3 text-sm text-muted-foreground">{empty}</p>
    </details>
  );
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base">{icon} {title} <span className="text-sm text-muted-foreground">{docs.length}</span></CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {docs.map((d, i) => (
          <div key={i} className="flex flex-wrap justify-between gap-2"><span>{d.title}</span><span className="text-muted-foreground">{new Date(d.occurredAt).toLocaleDateString()}</span></div>
        ))}
      </CardContent>
    </Card>
  );
}
