import { useQuery } from "@tanstack/react-query";
import type { User } from "@shared/schema/protrack";

export function useAuth() {
  const { data: user, isLoading, error, refetch } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    // PackageStartup already made the request. Let the profile error offer Retry.
    retryOnMount: false,
    retry: false,
  });

  return {
    user,
    isLoading,
    error, refetch,
    isAuthenticated: !!user,
  };
}
