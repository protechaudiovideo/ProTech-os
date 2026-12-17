import { QueryClientProvider } from '@tanstack/react-query';
import { useAuth } from '@/hooks/use-auth';
import { queryClient } from '@/lib/queryClient';
import { VendorReturns } from '@/pages/purchasing/more';
import { NativeReturns } from '@/pages/purchasing/native-returns';
import { ReturnDetailPage } from '@/pages/purchasing/returns';
import { atLeast } from '@shared/modules';

// Retain order and refund permissions and the OS query client. The parcel
// client's default fetcher prefixes all URLs with /api/protrack.
function Requests({ linkedIds }: { linkedIds: ReadonlySet<string> }) {
  const { user } = useAuth();
  return <>
    {atLeast(user?.access.purchasing ?? 'none', 'view') && <VendorReturns linkedIds={linkedIds} />}
  </>;
}

export function ReturnRequests({ linkedIds }: { linkedIds: ReadonlySet<string> }) {
  return <>
    <NativeReturns />
    <QueryClientProvider client={queryClient}><Requests linkedIds={linkedIds} /></QueryClientProvider>
  </>;
}

export function ReturnDetail({ id }: { id: string }) {
  return <QueryClientProvider client={queryClient}>
    <div className="px-4 py-4 sm:px-6"><ReturnDetailPage key={id} id={id} /></div>
  </QueryClientProvider>;
}
