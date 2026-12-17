import { useQuery } from '@tanstack/react-query';
import type { AuthState } from '@/lib/types';

export function useAuth() {
  const q = useQuery<AuthState>({
    queryKey: ['/api/auth/state'],
    // After enrollment the session is active. Keep the one-time recovery screen
    // mounted when the user switches apps to save the codes.
    staleTime: query => query.state.data?.challenge ? Infinity : 60_000,
  });
  return { ...q, user: q.data?.user ?? null };
}
