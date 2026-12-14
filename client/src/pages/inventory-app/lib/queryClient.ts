// The app's query client, with one change for ProTech OS: its API lives under /api/inventory and item photos
// under /api/inventory/_root/uploads (see server/inventory/index.ts). Callers keep the app's own paths,
// including query keys, so cache keys and invalidations are unchanged.
import { QueryClient, QueryFunction, MutationCache } from "@tanstack/react-query";

export function inventoryUrl(url: string): string;
export function inventoryUrl(url: string | null | undefined): string | undefined;
export function inventoryUrl(url: string | null | undefined): string | undefined {
  if (!url) return url ?? undefined;
  if (url.startsWith("/api/inventory/")) return url;
  if (url.startsWith("/api/")) return `/api/inventory/${url.slice(5)}`;
  if (url.startsWith("/uploads/")) return `/api/inventory/_root${url}`;
  return url;
}

/** fetch() with the app's paths mapped onto ProTech OS. */
export function inventoryFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(inventoryUrl(input), init);
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new Error(`${res.status}: ${text}`);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const res = await fetch(inventoryUrl(url), {
    method,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";

function buildUrl(queryKey: readonly unknown[]): string {
  const [base, params] = queryKey;
  if (typeof base !== "string") {
    throw new Error("First queryKey element must be a string URL");
  }
  if (!params || typeof params !== "object") {
    return base;
  }
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value !== undefined && value !== null && value !== "") {
      searchParams.set(key, String(value));
    }
  }
  const queryString = searchParams.toString();
  return queryString ? `${base}?${queryString}` : base;
}

export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const url = buildUrl(queryKey);
    const res = await fetch(inventoryUrl(url), {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

// Any saved change refreshes what is on screen: the folder pages, the item page, the home counts and lists (D-45
// redesign: the same item shows on several screens at once, so a change anywhere has to show everywhere).
const mutationCache = new MutationCache({
  onSuccess: () => {
    queryClient.invalidateQueries({
      predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/"),
    });
  },
});

export const queryClient = new QueryClient({
  mutationCache,
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: (query) => {
        const key = query.queryKey[0];
        if (typeof key === "string" && key.endsWith("/page-data")) {
          return true;
        }
        return false;
      },
      staleTime: (query) => {
        const key = query.queryKey[0];
        if (typeof key === "string" && key.endsWith("/page-data")) {
          return 30_000;
        }
        return Infinity;
      },
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
