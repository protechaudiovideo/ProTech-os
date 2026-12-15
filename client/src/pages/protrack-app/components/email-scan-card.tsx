import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import { Mail, RefreshCw, CheckCircle2, AlertCircle, Clock, Settings2, LogOut } from "lucide-react";
import { SiGoogle } from "@/pages/protrack-app/components/brand-icons";
import { formatRelativeEST } from "@/pages/protrack-app/lib/date-utils";
import { useEffect, useState } from "react";

interface EmailScanStatus {
  connected: boolean;
  email?: string;
  configured: boolean;
}

interface EmailSettings {
  emailScanEnabled: boolean;
  emailScanInterval: 'manual' | '15min' | '30min' | '1hour' | '6hours' | 'daily';
  lastEmailScan?: string;
}

interface EmailScanCardProps {
  isAdmin?: boolean;
}

export function EmailScanCard({ isAdmin = false }: EmailScanCardProps) {
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const { data: status, isLoading: statusLoading, isError: statusError } = useQuery<EmailScanStatus>({
    queryKey: ["/api/email/status"],
    refetchOnMount: "always",
  });

  // This GET can queue an overdue scan. Only request it after the manager opens the controls.
  const { data: settings, isError: settingsError } = useQuery<EmailSettings>({
    enabled: isAdmin && open && !!status?.connected && !statusError,
    queryKey: ["/api/email/settings"],
    staleTime: 0,
    refetchInterval: 30000, // Refresh every 30 seconds to show updated last scan time
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('gmail_connected') === 'true') {
      queryClient.invalidateQueries({ queryKey: ["/api/email/status"] });
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (params.get('gmail_error')) {
      toast({
        title: "Connection Failed",
        description: "Failed to connect your Gmail account. Please try again.",
        variant: "destructive",
      });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [toast]);

  const connectGmailMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("GET", "/api/gmail/auth");
      const data = await response.json();
      return data;
    },
    onSuccess: (data: { authUrl?: string }) => {
      if (data.authUrl) {
        window.location.href = data.authUrl;
      }
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({
        title: "Connection Failed",
        description: error.message || "Failed to start Gmail connection.",
        variant: "destructive",
      });
    },
  });

  const disconnectGmailMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest("POST", "/api/gmail/disconnect");
    },
    onSuccess: () => {
      setOpen(false);
      setChoosing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/email/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/email/settings"] });
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: "Failed to disconnect Gmail.",
        variant: "destructive",
      });
    },
  });

  const scanMutation = useMutation({
    mutationFn: async () => {
      const result = await apiRequest("POST", "/api/email/scan");
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/email/settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Scan Failed",
        description: error.message || "Failed to scan emails. Please try again.",
        variant: "destructive",
      });
    },
  });

  const updateSettingsMutation = useMutation({
    mutationFn: async (newSettings: Partial<EmailSettings>) => {
      return await apiRequest("PATCH", "/api/email/settings", newSettings);
    },
    onSuccess: () => {
      setChoosing(false);
      return queryClient.invalidateQueries({ queryKey: ["/api/email/settings"] });
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update settings.",
        variant: "destructive",
      });
    },
  });

  const interval = settings?.emailScanInterval ?? "manual";
  const automatic = !!settings?.emailScanEnabled && interval !== "manual";
  const lastScanTime = settings?.lastEmailScan && Number.isFinite(Date.parse(settings.lastEmailScan))
    ? formatRelativeEST(settings.lastEmailScan)
    : null;

  if (statusError) return <p role="alert" className="text-sm text-muted-foreground">Gmail status is unavailable.</p>;

  if (statusLoading) {
    return (
      <Card>
        <CardContent className="p-6">
          <div className="animate-pulse space-y-4">
            <div className="h-6 bg-muted rounded w-32" />
            <div className="h-4 bg-muted rounded w-48" />
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-heading flex items-center gap-2">
          <Mail className="h-4 w-4" />
          Shipping mailbox
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex shrink-0">
              {status?.connected ? (
                <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
              ) : (
                <AlertCircle className="h-4 w-4 text-muted-foreground" />
              )}
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="font-medium text-sm">
                {status?.connected ? "Gmail Connected" : "Gmail Not Connected"}
              </p>
              <p className="text-xs text-muted-foreground">
                {status?.email || (isAdmin ? "Connect to scan for tracking numbers" : "Contact admin to connect Gmail")}
              </p>
            </div>
          </div>
          {status?.connected && isAdmin && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => disconnectGmailMutation.mutate()}
              disabled={disconnectGmailMutation.isPending}
              title="Disconnect Gmail"
              data-testid="button-disconnect-gmail"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          )}
        </div>

        {!status?.connected && isAdmin && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Connect your own Gmail to find tracking numbers in shipping confirmations. This is separate from the shared Calendar account.
            </p>
            {!status?.configured && (
              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-md p-3 text-sm">
                <p className="text-amber-800 dark:text-amber-200">
                  Gmail integration requires setup. Contact the administrator to configure Google OAuth credentials.
                </p>
              </div>
            )}
            <Button 
              onClick={() => connectGmailMutation.mutate()}
              disabled={connectGmailMutation.isPending || !status?.configured}
              className="w-full"
              variant="outline"
              data-testid="button-connect-gmail"
            >
              {connectGmailMutation.isPending ? (
                <>
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                  Connecting...
                </>
              ) : (
                <>
                  <SiGoogle className="h-4 w-4 mr-2" />
                  Connect Gmail
                </>
              )}
            </Button>
          </div>
        )}

        {!status?.connected && !isAdmin && (
          <div className="bg-muted/50 rounded-md p-3 text-sm text-muted-foreground">
            Gmail integration is managed by administrators. Contact your admin to enable email scanning.
          </div>
        )}

        {status?.connected && !isAdmin && (
          <div className="bg-muted/50 rounded-md p-3 text-sm text-muted-foreground">
            Connected to Gmail{status.email ? `: ${status.email}` : ""}. Only administrators can modify this connection.
          </div>
        )}

        {status?.connected && isAdmin && (
          <div className="space-y-3 border-t pt-3">
            <p className="text-xs text-muted-foreground">
              This mailbox belongs to your account, separate from the shared Calendar connection.
              Opening scan settings can queue an overdue scan.
            </p>
            <Button variant="outline" aria-expanded={open} data-testid="button-open-scan-settings"
              onClick={() => { setOpen(!open); setChoosing(false); }}>
              {open ? "Close scan settings" : "Open scan settings"}
            </Button>
            {open && (settingsError ? <p role="alert">Scan settings are unavailable.</p>
              : !settings ? <p role="status">Loading scan settings…</p>
              : <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="auto-scan" className="flex items-center gap-2 text-sm">
                    <Settings2 className="size-4" /> Automatic scanning
                  </Label>
                  <Switch
                    id="auto-scan"
                    checked={automatic}
                    disabled={updateSettingsMutation.isPending}
                    onCheckedChange={(checked) => {
                      if (checked && interval === "manual") setChoosing(true);
                      else updateSettingsMutation.mutate({ emailScanEnabled: checked });
                    }}
                    data-testid="switch-auto-scan"
                  />
                </div>
                <p className="text-sm text-muted-foreground" role="status" data-testid="scan-status">
                  {automatic ? "Automatic scans are on. The exact next scan time is unavailable."
                    : settings.emailScanEnabled ? "Paused. Choose a frequency to replace the saved Manual setting."
                    : choosing ? "Choose a frequency to turn on automatic scans."
                    : "Manual only. Use Scan Now to check this mailbox."}
                </p>
                {(settings.emailScanEnabled || choosing) && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="scan-interval" className="text-sm">Scan frequency</Label>
                      {choosing && !settings.emailScanEnabled && (
                        <Button variant="ghost" size="sm" onClick={() => setChoosing(false)}>Cancel</Button>
                      )}
                    </div>
                    <Select value={choosing && !settings.emailScanEnabled ? "" : interval} disabled={updateSettingsMutation.isPending}
                      onValueChange={(value) => {
                        if (value === "manual" && !settings.emailScanEnabled) { setChoosing(false); return; }
                        updateSettingsMutation.mutate({
                          emailScanEnabled: value !== "manual",
                          emailScanInterval: value as EmailSettings["emailScanInterval"],
                        });
                      }}>
                      <SelectTrigger id="scan-interval" data-testid="select-scan-interval">
                        <SelectValue placeholder="Select frequency" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="manual">Manual only</SelectItem>
                        <SelectItem value="15min">Every 15 minutes</SelectItem>
                        <SelectItem value="30min">Every 30 minutes</SelectItem>
                        <SelectItem value="1hour">Every hour</SelectItem>
                        <SelectItem value="6hours">Every 6 hours</SelectItem>
                        <SelectItem value="daily">Once daily</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Clock className="size-3.5" />
                  <span>{lastScanTime ? `Last completed scan ${lastScanTime}` : "No completed scans yet"}</span>
                </div>
              </div>)}
          </div>
        )}

        {status?.connected && (
            <Button 
              onClick={() => scanMutation.mutate()}
              disabled={scanMutation.isPending}
              className="w-full"
              data-testid="button-scan-emails"
            >
              {scanMutation.isPending ? (
                <>
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                  Scanning Emails...
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4 mr-2" />
                  Scan Now
                </>
              )}
            </Button>
        )}
      </CardContent>
    </Card>
  );
}
