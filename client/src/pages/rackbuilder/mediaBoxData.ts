import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { coverClearance, type MediaBoxDoc, type MediaBoxItem, type MediaBoxPart, type MediaBoxSpec } from '@shared/media-box';
import { mediaBoxCatalog } from '@shared/media-box-catalog';
import type { MediaBoxLibrary } from '@shared/media-box-api';
import { API, newId } from './api';

export const boxesApi = API + '/media-boxes';

export function useMediaLibrary(jobId?: string) {
  const query = useQuery({
    queryKey: ['media-library', jobId],
    queryFn: () => get<MediaBoxLibrary>(boxesApi + '/library' + (jobId ? '?jobId=' + encodeURIComponent(jobId) : '')),
    enabled: !!jobId, staleTime: 60000,
  });
  const options = useMemo(() => mediaBoxCatalog([...(query.data?.catalog ?? []), ...(query.data?.equipment ?? [])]), [query.data]);
  return { ...query, ...options };
}

export function boxPath(id: string, search: URLSearchParams, version?: number) {
  const params = new URLSearchParams();
  for (const key of ['jobId', 'planId', 'deviceId']) {
    const value = search.get(key);
    if (value) params.set(key, value);
  }
  if (version) params.set('version', String(version));
  return '/media-boxes' + (id ? '/' + encodeURIComponent(id) : '') + (params.size ? '?' + params : '');
}

export function planPath(search: URLSearchParams, id?: string, version?: number) {
  const plan = search.get('planId'), device = search.get('deviceId');
  if (!plan || !device) return null;
  const params = new URLSearchParams({ deviceId: device });
  if (id && version) {
    params.set('mediaBoxId', id);
    params.set('mediaBoxVersion', String(version));
  }
  return '~/layout/plans/' + encodeURIComponent(plan) + '?' + params;
}

export const customBox: MediaBoxSpec = { id: 'custom', name: 'Custom enclosure' };
export function dimensions(spec: Pick<MediaBoxSpec, 'width' | 'height' | 'depth'>) {
  const sizes = [spec.width, spec.height, spec.depth];
  return sizes.some(Boolean) ? sizes.map(v => v ?? '–').join(' × ') + ' in' : 'Measurements needed';
}
export function interior(spec: MediaBoxSpec) {
  return dimensions({ width: spec.usableWidth, height: spec.usableHeight, depth: spec.usableDepth });
}
export const titleCase = (s: string) => ['hdmi', 'usb'].includes(s) ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1);

export function newItem(part: MediaBoxPart, sourceKey?: string, unit?: number): MediaBoxItem {
  return { ...structuredClone(part), id: newId(), partId: part.catalogId ?? (part.projectItemId ? undefined : part.id), rotation: 0, x: 0, y: 0, z: 0, sourceKey, unit };
}

export function portName(doc: MediaBoxDoc, end: { itemId: string; portId: string }) {
  const item = doc.items.find(i => i.id === end.itemId);
  const port = item?.ports?.find(p => p.id === end.portId);
  return item && port ? item.name + ' · ' + port.label : 'Check port';
}

export function lidGap(doc: MediaBoxDoc) {
  const value = coverClearance(doc);
  if (value === null) return 'Confirm lid, parts and plugs';
  return Math.abs(value) + ' in ' + (value < 0 ? 'over' : 'clear');
}
