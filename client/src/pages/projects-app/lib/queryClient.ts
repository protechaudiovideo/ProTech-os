// The app's query client, with one change for ProTech OS: its API lives under /api/projects, and manual
// files under /api/projects/_root/os-manuals (see server/projects/index.ts). Callers keep the app's own
// paths (/api/..., /os-manuals/...), including query keys, so cache keys and invalidations are unchanged.
import { QueryClient, QueryFunction } from "@tanstack/react-query";

export function projectsUrl(url: string): string {
  if (url.startsWith("/api/projects/projects") || url.startsWith("/api/projects/_root")) return url;
  if (url.startsWith("/api/")) return `/api/projects/${url.slice(5)}`;
  if (url.startsWith("/os-manuals/") || url.startsWith("/uploads/manuals")) return `/api/projects/_root${url}`;
  return url;
}

/** fetch() with the app's paths mapped onto ProTech OS. */
export function projectsFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(projectsUrl(input), init);
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw Object.assign(new Error(`${res.status}: ${text}`), { status: res.status });
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const res = await fetch(projectsUrl(url), {
    method,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(projectsUrl(queryKey.join("/") as string), {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
