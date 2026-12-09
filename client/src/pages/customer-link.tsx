// The page a customer opens from their private link: their proposals and signed documents. No login.
import { useQuery } from '@tanstack/react-query';
import { FileSignature, FileText } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError } from '@/lib/api';

interface Doc { kind: string; title: string; occurredAt: string }
interface LinkData { customerName: string; proposals: Doc[]; signatures: Doc[] }

export function CustomerLinkPage({ token }: { token: string }) {
  const { data, error, isLoading } = useQuery<LinkData>({ queryKey: [`/api/public/customer-link/${token}`], retry: false });
  return (
    <div className="min-h-svh bg-background px-4 py-8">
      <div className="mx-auto max-w-2xl space-y-6">
        <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className="h-10 w-auto dark:rounded-md dark:bg-white dark:px-2 dark:py-1" />
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && (
          <Card><CardContent className="py-8 text-center text-sm" data-testid="text-link-invalid">
            {error instanceof ApiError && error.status === 404 ? 'This link is no longer active. Please ask ProTech for a new one.' : 'This page could not load. Please try again later.'}
          </CardContent></Card>
        )}
        {data && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-link-customer">{data.customerName}</h1>
            <DocList title="Proposals" icon={<FileText className="size-4" />} docs={data.proposals} empty="No proposals yet." />
            <DocList title="Signed documents" icon={<FileSignature className="size-4" />} docs={data.signatures} empty="No signed documents yet." />
          </>
        )}
      </div>
    </div>
  );
}

function DocList({ title, icon, docs, empty }: { title: string; icon: React.ReactNode; docs: Doc[]; empty: string }) {
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base">{icon} {title}</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {docs.length === 0 && <p className="text-muted-foreground">{empty}</p>}
        {docs.map((d, i) => (
          <div key={i} className="flex flex-wrap justify-between gap-2"><span>{d.title}</span><span className="text-muted-foreground">{new Date(d.occurredAt).toLocaleDateString()}</span></div>
        ))}
      </CardContent>
    </Card>
  );
}
