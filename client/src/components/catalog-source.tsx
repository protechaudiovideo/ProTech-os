import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { isSafeHttpsUrl } from '@shared/proposals/schemas';
import { ChoiceField } from '@/components/ui/choice-field';

const suppliers = [
  'SnapAV', 'Snap One Partner Store', 'ADI', 'B&H', 'UniFi Store', 'Amazon Business',
  'Origin Acoustics', 'Screen Innovations', 'K-array USA', 'Dell Motorized Solutions',
  'Aurora Group', 'BlackWire Designs', 'Home Depot', 'IC Realtime', 'Liteline', 'Next Level Acoustics',
];

export function ProductPageLink({ name, url }: { name: string; url?: string | null }) {
  if (!url || !isSafeHttpsUrl(url)) return null;
  const host = new URL(url).hostname.replace(/^www\./, '');
  return (
    <a data-tap="inline" className="inline-flex shrink-0 items-center text-brand" href={url} target="_blank" rel="noopener noreferrer"
      title={host} aria-label={`Open ${name} at ${host} in a new tab`}>
      <ExternalLink className="size-4" aria-hidden />
    </a>
  );
}

export function CatalogSupplier({ name, value, save }: {
  name: string;
  value?: string | null;
  save?: (supplier: string) => Promise<void>;
}) {
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState(false);
  if (!save) return <span className="text-xs text-muted-foreground">{value || 'Unassigned'}</span>;

  async function change(next: string) {
    setPending(next);
    setFailed(false);
    try {
      await save?.(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <div className="min-w-0">
      <ChoiceField aria-label={`Supplier for ${name}`} title={value || 'Choose supplier'} density="compact"
        className="w-full min-w-0 truncate" value={pending ?? value ?? ''} disabled={pending !== undefined}
        onChange={event => void change(event.target.value)}>
        <option value="">Unassigned</option>
        {value && !suppliers.includes(value) && <option value={value}>{value}</option>}
        {suppliers.map(supplier => <option key={supplier} value={supplier}>{supplier}</option>)}
      </ChoiceField>
      {failed && <span role="alert" className="text-xs text-destructive">Supplier not saved. Refresh and retry.</span>}
    </div>
  );
}
