import { PageTools } from '@/shell/PageTools';
import { Search } from 'lucide-react';
// The icon key (/layout/icons): every ProTech device icon with its full name, by category, as it prints on plans.
// Technicians use it on site to read a plan.
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { ListGroup, ListRow } from '@/components/ds';
import { PageHeader } from '@/components/page-chrome';
import { CATEGORIES, DEVICES } from '@shared/layout/devices';
import { IconPreview } from './Prims';
import { LayoutNav } from './common';

export default function IconsPage() {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = DEVICES.filter((d) => [d.name, d.code, d.category].some((v) => v.toLowerCase().includes(term)));
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Icon key" />
      <LayoutNav />
      <PageTools
        search={
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-3 z-10 size-4 text-ink-muted" />
            <Input type="search" aria-label="Find an icon" placeholder="Search icons" value={query} onChange={e => setQuery(e.target.value)} leadingIconInset className="min-w-0" />
          </div>
        }
      />
      {!matches.length && <p role="status" className="py-4 text-sm text-ink-muted">No matching icons.</p>}
      <div className="grid gap-x-6 md:grid-cols-2">
        {CATEGORIES.map((cat) => {
          const items = matches.filter((d) => d.category === cat);
          if (!items.length) return null;
          return (
            <ListGroup key={cat} title={cat} testId={`icons-${cat}`}>
              {items.map((d) => (
                <ListRow key={d.type} title={d.name} meta={d.code ? `Marked ${d.code}` : undefined}
                  lead={<span className="flex size-9 shrink-0 items-center justify-center"><IconPreview def={d} size={30} /></span>} testId={`icon-${d.type}`} />
              ))}
            </ListGroup>
          );
        })}
      </div>
    </div>
  );
}
