import { useQuery } from '@tanstack/react-query';
import type { EquipmentLocation } from '@shared/layout/equipment';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { queryClient as osClient } from '@/lib/queryClient';

export function EquipmentPlans({ itemId, userId }: { itemId: string; userId: string }) {
  const locations = useQuery({
    queryKey: ['project-equipment-locations', userId, itemId],
    queryFn: () => get<EquipmentLocation[]>('/api/layout/equipment/items/' + encodeURIComponent(itemId)),
    staleTime: 0, gcTime: 0, retry: false,
  }, osClient);
  if (locations.isError) return <Button type="button" size="inline" variant="ghost" tone="brand" onClick={() => void locations.refetch()}>Retry floor plans</Button>;
  return locations.data?.map(place => {
    const q = new URLSearchParams({ deviceId: place.deviceId, version: String(place.version) });
    const label = [place.name, place.floor, place.label, 'Unit ' + place.unit, place.gang ? 'Gang ' + place.gang : '', place.warning].filter(Boolean).join(' · ');
    return <Button asChild surface="record" key={place.planId + '-' + place.unit}>
      <a href={'/layout/plans/' + place.planId + '?' + q} target="_blank" rel="noopener noreferrer"
        title={label} aria-label={'Show on plan · ' + label}>
        <span className="block text-small text-brand-ink">Show on plan<span className="max-md:hidden"> · {place.name}</span> · Unit {place.unit}{place.warning ? ' · Review link' : ''}</span>
      </a>
    </Button>;
  });
}
