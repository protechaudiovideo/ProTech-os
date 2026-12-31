import { useState } from 'react';
import { Button } from '../ui';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { useQuery } from '@tanstack/react-query';
import { catalogManualIndex } from '@shared/projects/catalog-manuals';
import type { Product } from '@shared/proposals/schemas';
import type { ProductManual } from '@shared/schema/projects';
import { projectsFetch, projectsUrl } from '@/pages/projects-app/lib/queryClient';

type ListedManual = ProductManual & { fileStatus: 'stored' | 'link' | 'missing' };

export function CatalogManuals({ product }: { product: Product }) {
  const [open, setOpen] = useState(false);
  const library = useQuery({
    queryKey: ['catalog-manuals'],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const res = await projectsFetch('/api/manuals', { signal });
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new Error('Could not open the manual library.');
      return await res.json() as ListedManual[];
    },
  });
  const guides = catalogManualIndex([product], library.data ?? []).get(product.id) ?? [];
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <DisclosureSummary>Product manuals</DisclosureSummary>
      {open && (library.isPending ? <p role="status">Checking Projects…</p>
        : library.isError ? <Button size="s" onClick={() => void library.refetch()}>Couldn’t load manuals. Try again</Button>
        : library.data === null ? <p className="muted">Projects manual access is required.</p>
        : <>
          {guides.length === 0 && <p className="muted">No matching manual on file.</p>}
          {guides.map((guide) => (
            <a key={guide.id} className="block py-2 break-words" href={projectsUrl(guide.fileUrl)} target="_blank" rel="noopener noreferrer">
              {guide.name} ↗
            </a>
          ))}
          <a className="block py-2 text-sm" href="/jobs/manuals" target="_blank" rel="noopener noreferrer">Open Projects manual library ↗</a>
        </>)}
    </details>
  );
}
