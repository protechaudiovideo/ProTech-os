// Shared pieces of the service pages: the section tabs, the customer picker and the permissions the server sends.
import { LayoutStack, LayoutRow } from '@/components/ui/layout-stack';
import { CustomerMatches } from '../crm/customer-matches';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { LayoutList,ScrollText,LifeBuoy, MapPin, ShieldCheck } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface ServicePermissions { works: boolean; runs: boolean; finances: boolean; prices: boolean; approve: boolean }

export function ServiceTabs() {
  const [location] = useLocation();
  return (
    <ModuleTabs
      label="Service Tickets sections"
      bleed
      tabs={[
        {href:'/service/overview',label:'Overview',icon:LayoutList,testId:'tab-service-overview'},
        {href:'/service/contracts',label:'Contracts',icon:ScrollText,testId:'tab-service-contracts'},
        { href: '/service', label: 'Tickets', icon: LifeBuoy, active: location === '/service' || location.startsWith('/service/tickets'), testId: 'tab-service-tickets' },
        { href: '/service/sites', label: 'Sites', icon: MapPin, testId: 'tab-service-sites' },
        { href: '/service/plans', label: 'Plans', icon: ShieldCheck, testId: 'tab-service-plans' },
      ]}
    />
  );
}

export const serviceForm = '[&_input]:min-w-0 [&_select]:min-w-0';

/** Search CRM customers by name, email or phone. */
export function CustomerPicker({ value, onChange, testId = 'input-customer-search' }: { value: { id: string; name: string } | null; onChange: (c: { id: string; name: string } | null) => void; testId?: string }) {
  const [q, setQ] = useState('');
  const { data, isLoading, isError } = useQuery<{ items: Array<{ id: string; displayName: string; city: string | null }> }>({ queryKey: [`/api/crm/customers?q=${encodeURIComponent(q)}`], enabled: q.trim().length >= 2 });
  if (value) {
    return <LayoutRow wrap={false} className="justify-between rounded-xl border border-line bg-surface px-3 py-1 text-sm"><span className="min-w-0 font-medium [overflow-wrap:anywhere]" data-testid="text-picked-customer">{value.name}</span><Button size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button></LayoutRow>;
  }
  return (
    <LayoutStack space="tight">
      <Input id={testId} placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} data-testid={testId} />
      {q.trim().length >= 2 && (
        <div role="status" className="text-sm text-muted-foreground empty:hidden">
          {isLoading ? 'Searching…' : isError ? 'Could not load clients. Try again.' : !data?.items.length ? 'No clients found. Try another name, email or phone.' : null}
        </div>
      )}
      {q.trim().length >= 2 && (
        <CustomerMatches items={(data?.items ?? []).slice(0, 6)}
          details={(c) => c.city}
          onPick={(c) => onChange({ id: c.id, name: c.displayName })}
        />
      )}
    </LayoutStack>
  );
}

