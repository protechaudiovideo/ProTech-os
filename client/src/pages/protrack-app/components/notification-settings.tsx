import { LayoutRow } from '@/components/ui/layout-stack';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Bell, BellOff, BellRing, Truck, Camera, Package, CheckCircle, PackagePlus } from "lucide-react";
// ProTech OS (D-16): these switches control ProTrack's in-app and phone notifications, which replace Slack.
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";

interface AppSettings {
  id: string;
  slackNotificationsEnabled: boolean;
  slackOutForDeliveryNotifications: boolean;
  slackDeliveredNotifications: boolean;
  slackPickupNotifications: boolean;
  slackArchiveNotifications: boolean;
  slackPhotoNotifications: boolean;
  slackProcessedNotifications: boolean;
  slackNewPackageNotifications: boolean;
  updatedAt: string;
}

export function NotificationSettings() {
  const { data: settings, isLoading, isError } = useQuery<AppSettings>({
    queryKey: ['/api/settings'],
  });

  const { data: user } = useQuery<{ role: string }>({
    queryKey: ['/api/auth/user'],
  });

  const isAdmin = user?.role === 'admin';

  const updateSettings = useMutation({
    mutationFn: async (updates: Partial<AppSettings>) => {
      return apiRequest('PATCH', '/api/settings', updates);
    },
    onSuccess: () => {
      return queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
    },
  });

  if (isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading team alerts…</p>;
  if (isError || !settings) return <p role="alert" className="text-sm text-muted-foreground">Could not load team alerts.</p>;

  const isEnabled = settings?.slackNotificationsEnabled ?? true;

  const notificationTypes = [
    {
      key: 'slackOutForDeliveryNotifications' as const,
      label: 'Out for Delivery',
      description: 'When packages are out for delivery',
      icon: Truck,
    },
    {
      key: 'slackDeliveredNotifications' as const,
      label: 'Delivered',
      description: 'When packages are delivered',
      icon: Package,
    },
    {
      key: 'slackPickupNotifications' as const,
      label: 'Pickup Notifications',
      description: 'When packages are picked up',
      icon: Package,
    },
    {
      key: 'slackPhotoNotifications' as const,
      label: 'Photo Notifications',
      description: 'When photos are added',
      icon: Camera,
    },
    {
      key: 'slackProcessedNotifications' as const,
      label: 'Processed Notifications',
      description: 'When packages are processed',
      icon: CheckCircle,
    },
    {
      key: 'slackNewPackageNotifications' as const,
      label: 'New Package Notifications',
      description: 'When new packages are added',
      icon: PackagePlus,
    },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-heading flex items-center gap-2">
          <Bell className="h-4 w-4" />
          Team alerts
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {updateSettings.isError && <p role="alert" className="text-sm text-destructive">Could not save team alerts. Try again.</p>}
        <div className="flex items-center justify-between gap-4">
          <LayoutRow space="group" wrap={false}>
            <div className="flex shrink-0">
              {isEnabled ? (
                <BellRing className="h-4 w-4 text-green-600 dark:text-green-400" />
              ) : (
                <BellOff className="h-4 w-4 text-muted-foreground" />
              )}
            </div>
            <div>
              <p className="font-medium text-sm">
                {isEnabled ? "Notifications On" : "Notifications Off"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isEnabled 
                  ? "Everyone with Package Track access gets the selected alerts in ProTech OS. Phone delivery depends on device settings."
                  : "Team alerts are paused. Your choices below are saved."}
              </p>
            </div>
          </LayoutRow>
        </div>

        <div className="flex items-center justify-between">
          <Label htmlFor="slack-notifications" className="text-sm font-medium">
            Enable team alerts
          </Label>
          <Switch
            id="slack-notifications"
            checked={isEnabled}
            onCheckedChange={(checked) => {
              if (isAdmin) {
                updateSettings.mutate({ slackNotificationsEnabled: checked });
              }
            }}
            disabled={isLoading || updateSettings.isPending || !isAdmin}
            data-testid="switch-slack-notifications"
          />
        </div>

        <div className="border-t pt-3 space-y-3">
          <p className="text-xs text-muted-foreground font-medium">
            Package events
          </p>
          {notificationTypes.map((type) => {
            const Icon = type.icon;
            const isTypeEnabled = settings?.[type.key] ?? true;
            return (
              <div key={type.key} className="flex items-center justify-between py-1">
                <LayoutRow space="group" wrap={false}>
                  <Icon className={`h-4 w-4 ${isTypeEnabled ? 'text-foreground' : 'text-muted-foreground'}`} />
                  <div>
                    <p className={`text-sm ${isTypeEnabled ? 'text-foreground' : 'text-muted-foreground'}`}>
                      {type.label}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {type.description}
                    </p>
                  </div>
                </LayoutRow>
                <Switch
                  id={type.key}
                  aria-label={type.label}
                  checked={isTypeEnabled}
                  onCheckedChange={(checked) => {
                    if (isAdmin && isEnabled) {
                      updateSettings.mutate({ [type.key]: checked });
                    }
                  }}
                  disabled={!isEnabled || updateSettings.isPending || !isAdmin}
                  data-testid={`switch-${type.key}`}
                />
              </div>
            );
          })}
        </div>

        {!isAdmin && (
          <p className="text-xs text-muted-foreground">
            Only admins can change notification settings.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
