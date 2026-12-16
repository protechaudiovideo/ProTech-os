import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowRight } from "lucide-react";
import type { AuthState } from "@/lib/types";
import { queryClient as shellClient } from "@/lib/queryClient";
import { queryClient as projectsClient } from "@/pages/projects-app/lib/queryClient";
import { FEATURE_SETTINGS_QUERY_KEY, type FeatureSettingsResponse } from "@/pages/projects-app/hooks/use-feature-settings";

// The embedded apps rewrite API paths. Read the shell and Projects caches with their
// own clients so we share the editor's result, including a change made moments ago.
export function useShellUser() {
  return useQuery<AuthState>({ queryKey: ["/api/auth/state"], staleTime: 60_000 }, shellClient).data?.user;
}

export function ProjectConnection({ app }: { app: "inventory" | "protrack" }) {
  const access = useShellUser()?.access.projects;
  const allowed = !!access && access !== "none";
  const { data, isLoading, isError } = useQuery<FeatureSettingsResponse>({
    queryKey: FEATURE_SETTINGS_QUERY_KEY,
    enabled: allowed,
    staleTime: 0,
    refetchOnWindowFocus: true,
  }, projectsClient);
  if (!allowed) return null;

  const stock = app === "inventory";
  const parent = stock ? "inventory_app" : "package_tracker_app";
  const child = stock ? "inventory_webhook" : "package_sync";
  const connected = data?.features?.[parent];
  const effective = data?.features?.[child];
  const requested = data?.requestedFeatures?.[child];
  const paused = requested && !effective;
  const action = stock ? "Automatic stock deductions" : "Tracking updates to project items";

  return (
    <section className="rounded-xl border bg-card p-4 text-sm" data-testid={`${app}-project-connection`}>
      <h2 className="font-heading text-base font-semibold">{stock ? "Stock rules in Projects" : "Package tracking in Projects"}</h2>
      <p className="mt-1 text-muted-foreground">
        {stock ? "The Inventory connection allows reservation notes. Stock deductions also require status updates."
          : "The Package Track connection allows package lookups. Tracking sync can update matching project items."}
      </p>
      <div className="mt-3" role="status">
        {isLoading ? "Checking settings…" : isError || connected == null || effective == null
          ? "Project settings are unavailable."
          : <>
              <div className="flex justify-between gap-2 border-t py-2"><span>Connection</span><strong>{connected ? "On" : "Off"}</strong></div>
              <div className="flex justify-between gap-2 border-t py-2"><span>{action}</span><strong>{effective ? "On" : paused ? "Paused" : "Off"}</strong></div>
              {paused && <p className="text-xs text-muted-foreground">
                {connected ? "Saved as on, but currently unavailable." : "Saved as on. The connection is off."}
              </p>}
            </>}
      </div>
      <Link href="~/jobs/settings?section=materials" className="mt-1 inline-flex min-h-10 items-center gap-2 font-medium text-primary">
        {access === "manage" ? "Manage in Projects" : "View in Projects"} <ArrowRight aria-hidden className="size-4" />
      </Link>
    </section>
  );
}
