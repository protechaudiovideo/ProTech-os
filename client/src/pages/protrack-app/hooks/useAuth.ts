import { useQuery } from "@tanstack/react-query";
import type { User } from "@shared/schema/protrack";

export function useAuth() {
  const { data: user, isLoading, error, refetch } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  return {
    user,
    isLoading,
    error, refetch,
    isAuthenticated: !!user,
  };
}
