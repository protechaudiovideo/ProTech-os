import { LayoutRow } from '@/components/ui/layout-stack';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Camera, CameraOff } from "lucide-react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";

interface AppSettings {
  id: string;
  photoRequiredForProcessing: boolean;
  updatedAt: string;
}

export function PhotoRequirementsSettings() {
  const { data: settings, isLoading, isError } = useQuery<AppSettings>({
    queryKey: ['/api/settings'],
  });

  const { data: user } = useQuery<{ role: string }>({
    queryKey: ['/api/auth/user'],
  });

  const isAdmin = user?.role === 'admin';

  const updateSettings = useMutation({
    mutationFn: async (enabled: boolean) => {
      return apiRequest('PATCH', '/api/settings', { photoRequiredForProcessing: enabled });
    },
    onSuccess: () => {
      return queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
    },
  });

  if (isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading photo requirements…</p>;
  if (isError || !settings) return <p role="alert" className="text-sm text-muted-foreground">Could not load photo requirements.</p>;

  const isEnabled = settings?.photoRequiredForProcessing ?? true;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-heading flex items-center gap-2">
          <Camera className="h-4 w-4" />
          Package photos
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {updateSettings.isError && <p role="alert" className="text-sm text-destructive">Could not save photo requirements. Try again.</p>}
        <div className="flex items-center justify-between gap-4">
          <LayoutRow space="group" wrap={false}>
            <div className="flex shrink-0">
              {isEnabled ? (
                <Camera className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              ) : (
                <CameraOff className="h-4 w-4 text-muted-foreground" />
              )}
            </div>
            <div>
              <p className="font-medium text-sm">
                {isEnabled ? "Photos Required" : "Photos Optional"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isEnabled 
                  ? "Each package needs a photo, including when processed in bulk."
                  : "Single and bulk processing allow packages without photos."}
              </p>
            </div>
          </LayoutRow>
        </div>

        <div className="flex items-center justify-between">
          <Label htmlFor="photo-requirements" className="text-sm">
            Require photos for processing
          </Label>
          <Switch
            id="photo-requirements"
            checked={isEnabled}
            onCheckedChange={(checked) => {
              if (isAdmin) {
                updateSettings.mutate(checked);
              }
            }}
            disabled={isLoading || updateSettings.isPending || !isAdmin}
            data-testid="switch-photo-requirements"
          />
        </div>

        {!isAdmin && (
          <p className="text-xs text-muted-foreground">
            Only admins can change photo requirement settings.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
