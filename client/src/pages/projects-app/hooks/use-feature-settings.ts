import { useMutation, useQuery } from "@tanstack/react-query";
import type { FeatureId } from "@shared/projects/feature-settings";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";

export const FEATURE_SETTINGS_QUERY_KEY = ["/api/settings/features"] as const;

export type FeatureSettingsResponse = {
  features: Record<FeatureId, boolean>;
  requestedFeatures?: Partial<Record<FeatureId, boolean>>;
};

/**
 * Feature settings deliberately have no client defaults.  Until the
 * authenticated response has arrived, optional actions stay unavailable so a
 * page cannot briefly expose a feature that is disabled by an administrator.
 */
export function useFeatureSettings() {
  const query = useQuery<FeatureSettingsResponse>({
    queryKey: FEATURE_SETTINGS_QUERY_KEY,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

  const features = query.data?.features;
  const requestedFeatures = query.data?.requestedFeatures ?? features;

  return {
    ...query,
    features,
    requestedFeatures,
    isReady: Boolean(features) && !query.isError,
    isEnabled: (id: FeatureId) => Boolean(features?.[id]),
    requestedValue: (id: FeatureId) => requestedFeatures?.[id],
  };
}

/**
 * Admin-only mutation used by the settings screen.  Related integration
 * queries are invalidated as well because they may cache the old setting and
 * should not become a second source of truth after a toggle.
 */
export function useFeatureSettingsMutation() {
  return useMutation({
    mutationFn: async ({ id, enabled }: { id: FeatureId; enabled: boolean }) => {
      const response = await apiRequest("PATCH", "/api/settings/features", { id, enabled });
      return response.json() as Promise<FeatureSettingsResponse>;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(FEATURE_SETTINGS_QUERY_KEY, data);
      for (const queryKey of [
        ["/api/settings/package-sync"],
        ["/api/admin/dtools/import"],
        ["/api/admin/dtools/import/status"],
        ["/api/projects"],
      ]) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}
