import { Card, CardContent, CardHeader, CardTitle } from "@/pages/protrack-app/components/ui/card";
import { Switch } from "@/pages/protrack-app/components/ui/switch";
import { Label } from "@/pages/protrack-app/components/ui/label";
import { Camera, CameraOff } from "lucide-react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";

interface AppSettings {
  id: string;
  photoRequiredForProcessing: boolean;
  updatedAt: string;
}

export function PhotoRequirementsSettings() {
  const { data: settings, isLoading } = useQuery<AppSettings>({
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
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
    },
  });

  const isEnabled = settings?.photoRequiredForProcessing ?? true;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-heading flex items-center gap-2">
          <Camera className="h-4 w-4" />
          Photo Requirements
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className={`h-10 w-10 rounded-md flex items-center justify-center ${
              isEnabled 
                ? "bg-blue-100 dark:bg-blue-900/30" 
                : "bg-muted"
            }`}>
              {isEnabled ? (
                <Camera className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              ) : (
                <CameraOff className="h-5 w-5 text-muted-foreground" />
              )}
            </div>
            <div>
              <p className="font-medium text-sm">
                {isEnabled ? "Photos Required" : "Photos Optional"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isEnabled 
                  ? "Packages need at least 1 photo to be processed" 
                  : "Packages can be processed without photos"}
              </p>
            </div>
          </div>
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
