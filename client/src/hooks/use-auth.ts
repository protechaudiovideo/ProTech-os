import { useQuery } from '@tanstack/react-query';
import type { AuthState } from '@/lib/types';

export function useAuth() {
  const q = useQuery<AuthState>({ queryKey: ['/api/auth/state'], staleTime: 60_000 });
  return { ...q, user: q.data?.user ?? null };
}
