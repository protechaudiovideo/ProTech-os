import { useQuery } from '@tanstack/react-query';

type Level = 'none' | 'view' | 'edit' | 'manage';
const ORDER: Level[] = ['none', 'view', 'edit', 'manage'];

/** The signed-in person's Proposals level in ProTech OS (view, edit or manage), to hide what they cannot do. */
export function useProposalsLevel(): Level {
  const q = useQuery({
    queryKey: ['protech-auth-state'],
    queryFn: async () => (await (await fetch('/api/auth/state', { credentials: 'same-origin' })).json()) as { user?: { isAdmin?: boolean; access?: Record<string, Level> } | null },
    staleTime: 60_000,
  });
  return q.data?.user?.access?.proposals ?? 'view';
}

export const atLeast = (have: Level, need: Level) => ORDER.indexOf(have) >= ORDER.indexOf(need);
