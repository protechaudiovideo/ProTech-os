// Shared pieces of the service pages: the section tabs, the customer picker and the permissions the server sends.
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

export const serviceForm = 'max-sm:[&_input]:min-h-11! max-sm:[&_select]:min-h-11! max-sm:[&_button:not([aria-label])]:min-h-11!';

/** Search CRM customers by name, email or phone. */
export function CustomerPicker({ value, onChange, testId = 'input-customer-search' }: { value: { id: string; name: string } | null; onChange: (c: { id: string; name: string } | null) => void; testId?: string }) {
  const [q, setQ] = useState('');
  const { data, isLoading, isError } = useQuery<{ items: Array<{ id: string; displayName: string; city: string | null }> }>({ queryKey: [`/api/crm/customers?q=${encodeURIComponent(q)}`], enabled: q.trim().length >= 2 });
  if (value) {
    return <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"><span className="min-w-0 [overflow-wrap:anywhere]" data-testid="text-picked-customer">{value.name}</span><Button size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button></div>;
  }
  return (
    <div className="space-y-1">
      <Input id={testId} placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} data-testid={testId} />
      {q.trim().length >= 2 && (
        <div role="status" className="text-sm text-muted-foreground empty:hidden">
          {isLoading ? 'Searching…' : isError ? 'Could not load clients. Try again.' : !data?.items.length ? 'No clients found. Try another name, email or phone.' : null}
        </div>
      )}
      {q.trim().length >= 2 && (data?.items ?? []).slice(0, 6).map((c) => (
        <button key={c.id} type="button" className="block min-h-11! w-full rounded-lg bg-surface-sunk px-3 py-2 text-left [overflow-wrap:anywhere] text-sm hover:bg-accent" onClick={() => onChange({ id: c.id, name: c.displayName })} data-testid={`option-customer-${c.id}`}>
          {c.displayName}{c.city ? <span className="text-muted-foreground"> · {c.city}</span> : null}
        </button>
      ))}
    </div>
  );
}

