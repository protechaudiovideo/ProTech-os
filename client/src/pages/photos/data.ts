// Photos data hooks and small helpers shared by the projects home, the timelines, the viewer and the job and
// customer tabs (docs/features/photos.md).
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PhotoView } from '@shared/photos';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, get } from '@/lib/api';

type Access = Record<string, string> | undefined;
const lvl = (a: Access, m: string) => a?.[m] ?? 'none';
export function usePhotoAccess() {
  const { user } = useAuth();
  const a = user?.access as Access;
  const see = lvl(a, 'photos') !== 'none' && lvl(a, 'crm') !== 'none';
  return { see, take: see && ['edit', 'manage'].includes(lvl(a, 'photos')), admin: !!user?.isAdmin && see };
}

export const errText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');
export const invalidatePhotos = (qc: ReturnType<typeof useQueryClient>) => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/photos') });

const qsOf = (params: Record<string, string | undefined>) => new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();

const PAGE = 60;
export function usePhotoList(params: Record<string, string | undefined>) {
  const qs = qsOf(params);
  return useInfiniteQuery({
    queryKey: [`/api/photos?${qs}`, 'list'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => get<{ photos: PhotoView[]; total: number; permissions: { take: boolean; delete: boolean } }>(`/api/photos?${qs}${qs ? '&' : ''}limit=${PAGE}&offset=${pageParam}`),
    getNextPageParam: (last, all) => { const n = all.reduce((s, p) => s + p.photos.length, 0); return last.photos.length && n < last.total ? n : undefined; },
  });
}

export type OriginalProject = { id: string; name: string; count: number };
export interface Facets {
  originalProjects?: OriginalProject[];
  jobs: Array<{ id: string; name: string; customerName: string | null; count: number }>;
  customers: Array<{ id: string; name: string; count: number }>;
  tags: Array<{ tag: string; count: number }>;
  people: Array<{ id: string; name: string; count: number }>;
}
/** The filters' choices: everything, or one customer's / one project's photos. */
export const useFacets = (scope?: string | Record<string, string | undefined>) => {
  const qs = typeof scope === 'string' ? qsOf({ customerId: scope }) : scope ? qsOf(scope) : '';
  return useQuery<Facets>({ queryKey: [`/api/photos/facets${qs ? `?${qs}` : ''}`] });
};

// ---------- Projects (PHO-100..105) ----------

export type PhotoProjectKind = 'job' | 'customer' | 'none' | 'archive';
export interface PhotoProject {
  key: string; kind: PhotoProjectKind; id: string | null;
  jobId: string | null; customerId: string | null;
  displayProjectName?: string | null;
  name: string; number: string | null; customerName: string | null; address: string | null; status: string | null;
  count: number; lastAt: string | null; coverId: string | null; cover: string | null;
}
export interface ProjectPage { historyLimited?: boolean; ambiguousClients?: boolean; projects: PhotoProject[]; total: number; totals: { photos: number; noJob: number }; permissions: { take: boolean; delete: boolean } }

export function usePhotoProjects(params: { q?: string; sort?: string; scope?: string }) {
  const qs = qsOf(params);
  // The alphabetical directory needs all folder names. Covers are still lazy-loaded by the browser.
  const limit = params.sort === 'name' ? 200 : 40;
  return useInfiniteQuery({
    queryKey: [`/api/photos/projects?${qs}`, 'projects'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => get<ProjectPage>(`/api/photos/projects?${qs}${qs ? '&' : ''}limit=${limit}&offset=${pageParam}`),
    getNextPageParam: (last, all) => {
      const n = all.reduce((s, p) => s + p.projects.length, 0);
      return last.projects.length && n < last.total ? n : undefined;
    },
  });
}
export const usePhotoProject = (key: string) => useQuery<PhotoProject>({ queryKey: [`/api/photos/projects/${key}`] });

/** The timeline filter for one project. */
export function projectParams(p: Pick<PhotoProject, 'kind' | 'id' | 'customerId'>): Record<string, string | undefined> {
  if (p.kind === 'archive' && p.customerId) return { customerId: p.customerId, noJob: '1' };
  if (p.kind === 'job') return { jobId: p.id ?? undefined };
  if (p.kind === 'customer') return { customerId: p.id ?? undefined, noJob: '1', folderOnly: '1' };
  return { noJob: '1', noCustomer: '1', folderOnly: '1' };
}

// ---------- Dates ----------

export const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
export const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
};
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
/** "2:14 PM", "Yesterday", "Mon", "Dec 3", "Dec 3, 2025": how recent the last photo is, in a project row. */
export function shortWhen(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (days < 1 || (days < 2 && new Date(Date.now() - 86_400_000).toDateString() === d.toDateString())) return 'Yesterday';
  if (days < 7 && d < now) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
