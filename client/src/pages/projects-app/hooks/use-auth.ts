import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
/** The signed-in ProTech OS user, as the app sees it (server/projects/replit_integrations/auth.ts). */
export type User = { id: string; email: string; firstName: string; lastName: string; role: "admin" | "manager" | "user"; status: "active" | "disabled"; profileImageUrl?: string | null };
import { apiRequest, projectsFetch } from "@/pages/projects-app/lib/queryClient";

async function fetchUser(): Promise<User | null> {
  const response = await projectsFetch("/api/auth/user", {
    credentials: "include",
  });

  if (response.status === 401) {
    throw Object.assign(new Error("Session expired"), { status: 401 });
  }

  if (!response.ok) {
    throw Object.assign(new Error(response.statusText), { status: response.status });
  }

  return response.json();
}

export function useAuth() {
  const queryClient = useQueryClient();
  const { data: user, isLoading, error, refetch } = useQuery<User | null>({
    queryKey: ["/api/auth/user"],
    queryFn: fetchUser,
    retry: false,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });

  const loginMutation = useMutation({
    mutationFn: async (data: { email: string; password: string }) => {
      const response = await apiRequest("POST", "/api/auth/login", data);
      return response.json();
    },
    onSuccess: (user) => {
      queryClient.setQueryData(["/api/auth/user"], user);
    },
  });

  const registerMutation = useMutation({
    mutationFn: async (data: { email: string; password: string; confirmPassword: string; firstName: string; lastName: string }) => {
      const response = await apiRequest("POST", "/api/auth/register", data);
      return response.json();
    },
    onSuccess: (user) => {
      queryClient.setQueryData(["/api/auth/user"], user);
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/auth/logout", {});
    },
    onSuccess: () => {
      queryClient.setQueryData(["/api/auth/user"], null);
    },
  });

  return {
    user,
    // Projects maps OS edit and manage to manager and admin respectively.
    canEditProjects: user?.role === "manager" || user?.role === "admin",
    isLoading,
    error, refetch,
    isAuthenticated: !!user,
    login: loginMutation.mutateAsync,
    loginError: loginMutation.error,
    isLoggingIn: loginMutation.isPending,
    register: registerMutation.mutateAsync,
    registerError: registerMutation.error,
    isRegistering: registerMutation.isPending,
    logout: logoutMutation.mutate,
    isLoggingOut: logoutMutation.isPending,
  };
}
