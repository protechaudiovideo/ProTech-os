import type { ReactNode } from "react";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import type { FeatureId } from "@shared/projects/feature-settings";
import { AlertCircle, LockKeyhole } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/pages/projects-app/components/ui/alert";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Card, CardContent } from "@/pages/projects-app/components/ui/card";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { useLocation } from "wouter";
import { queryClient } from "@/pages/projects-app/lib/queryClient";

export function FeatureUnavailable({
  featureLabel = "This feature",
  description,
  className = "",
}: {
  featureLabel?: string;
  description?: string;
  className?: string;
}) {
  return (
    <Alert className={className} data-testid="feature-disabled-message">
      <LockKeyhole className="h-4 w-4" />
      <AlertTitle>{featureLabel} is disabled</AlertTitle>
      <AlertDescription>
        {description || "An administrator can enable it from Settings. Existing project data is unchanged."}
      </AlertDescription>
    </Alert>
  );
}

export function FeatureUnavailablePage({ featureLabel }: { featureLabel: string }) {
  const [, navigate] = useLocation();
  return (
    <div className="flex-1 p-6">
      <Card className="mx-auto max-w-xl">
        <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
          <LockKeyhole className="h-12 w-12 text-muted-foreground" />
          <div className="space-y-1">
            <h1 className="text-xl font-semibold">{featureLabel} is unavailable</h1>
            <p className="text-sm text-muted-foreground">
              This feature is disabled by an administrator. No data has been removed.
            </p>
          </div>
          <Button variant="outline" onClick={() => navigate("/settings")}>Open Settings</Button>
        </CardContent>
      </Card>
    </div>
  );
}

export function FeatureRoute({
  feature,
  featureLabel,
  children,
}: {
  feature: FeatureId;
  featureLabel: string;
  children: ReactNode;
}) {
  const { isLoading, isError, isEnabled } = useFeatureSettings();

  if (isLoading) {
    return (
      <div className="flex-1 p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-24 w-full" />
        </div>
      </div>
    );
  }
  if (isError || !isEnabled(feature)) {
    return <FeatureUnavailablePage featureLabel={featureLabel} />;
  }
  return <>{children}</>;
}

export function FeatureRetry({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <AlertCircle className="h-4 w-4" />
      <span>{children}</span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/settings/features"] })}
      >
        Retry
      </Button>
    </div>
  );
}
