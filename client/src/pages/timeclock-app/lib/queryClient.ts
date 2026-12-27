// The app's query client, with one change for ProTech OS: its API lives under /api/timeclock (see
// server/timeclock/index.ts). Callers keep the app's own paths, including query keys, so cache keys and
// invalidations are unchanged.
import { QueryClient, QueryFunction, useIsMutating } from "@tanstack/react-query";

// Punch times are set by the server. A queued tap could start or end a
// different shift minutes later. Fail immediately, even for lunch edits.
export class OfflineClockAction extends Error {
  constructor() {
    super("Nothing sent while offline. Reconnect and check your timesheet.");
  }
}

export const clockAction = {
  mutationKey: ["timeclock", "clock-action"],
  networkMode: "always",
  retry: false,
  onMutate() {
    if (!navigator.onLine) throw new OfflineClockAction();
  },
} as const;

// Keep a pending request locked across closing and reopening the lunch dialog.
export function useClockBusy() {
  return useIsMutating({ mutationKey: clockAction.mutationKey }) > 0;
}

export function clockActionMessage(error: Error) {
  if (error.message.startsWith("409")) return "Your shift changed. Check your timesheet before trying again.";
  if (error instanceof TypeError || error.message.startsWith("5")) {
    return "Check your connection and timesheet before trying again.";
  }
  return error.message;
}

export function timeclockUrl(url: string): string {
  if (url.startsWith("/api/timeclock/")) return url;
  if (url.startsWith("/api/")) return `/api/timeclock/${url.slice(5)}`;
  return url;
}

/** fetch() with the app's paths mapped onto ProTech OS. */
export function timeclockFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(timeclockUrl(input), init);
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
  const res = await fetch(timeclockUrl(url), {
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
    const url = queryKey[0] as string;
    const weekStart = queryKey[1] as string | undefined;
    const fullUrl = weekStart ? `${url}?weekStart=${encodeURIComponent(weekStart)}` : url;
    const res = await fetch(timeclockUrl(fullUrl), {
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

// Worker status can also change in ProTech OS. Recheck the roster when returning to a picker.
for (const path of ["/api/admin/users", "/api/time-adjustment/users"]) {
  queryClient.setQueryDefaults([path], { staleTime: 0, refetchOnWindowFocus: true });
}

// Accepted jobs and client changes originate outside Timeclock. Refresh the
// picker on return and while it is open, without polling historical entries.
queryClient.setQueryDefaults(["/api/projects"], {
  staleTime: 15_000,
  refetchOnWindowFocus: true,
  refetchInterval: query => query.queryKey.length === 1 ? 60_000 : false,
});
