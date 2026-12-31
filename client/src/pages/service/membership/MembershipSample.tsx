import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { samplePlan } from '@shared/membership-sample';
import { post } from '@/lib/api';
import { Membership } from './Membership';

// A test return just demonstrates the contact card. It cannot verify payment,
// open a client record, write an agreement or provision service.
export function MembershipSample() {
  const [fragment, setFragment] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const change = () => {
      setFragment(location.hash.slice(1));
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const returned = fragment === 'support';
  const { data, error } = useQuery({
    queryKey: ['membership-sample', fragment],
    queryFn: () => post<{ checkoutUrl: string | null }>('/api/service-access/sample/preview', { token: fragment }),
    enabled: !returned,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  if (!returned && !data)
    return (
      <main className="mx-auto max-w-xl px-4 py-12" role="status">
        {!error
          ? 'Opening your sample…'
          : 'This private test link is unavailable. Request a new test email.'}
      </main>
    );
  return (
    <main>
      <div className="bg-brand-soft px-4 py-2 text-center text-control text-brand-ink">
        <strong>Test preview</strong> ·{' '}
        {returned
          ? 'Sample support contact'
          : data?.checkoutUrl
            ? 'Use the $1 Stripe test at the end'
            : 'Practice only'}{' '}
        · No charge or subscription
      </div>
      <Membership key={fragment} plan={samplePlan} sample={{ checkoutUrl: data?.checkoutUrl ?? null, returned }} />
    </main>
  );
}
