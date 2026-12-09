import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/pages/inventory-app/components/ui/card";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Label } from "@/pages/inventory-app/components/ui/label";
import { Switch } from "@/pages/inventory-app/components/ui/switch";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import { Separator } from "@/pages/inventory-app/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/inventory-app/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/pages/inventory-app/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/pages/inventory-app/components/ui/dialog";
import { Avatar, AvatarFallback } from "@/pages/inventory-app/components/ui/avatar";
import {
  Settings,
  MessageSquare,
  Clock,
  Users,
  Shield,
  Loader2,
  Trash2,
  Download,
  MapPin,
  Plus,
  Pencil,
  UserPlus,
  Truck,
  Briefcase,
  Warehouse,
  Package,
  Folder,
  Box,
  Wrench,
  Cable,
  Cpu,
  HardDrive,
  Monitor,
  Speaker,
  Mic,
  Camera,
  Lightbulb,
  Zap,
  Archive,
  Boxes,
  CircuitBoard,
  Plug,
  Radio,
  Tv,
  Headphones,
  Building,
  Home,
  Navigation,
  Compass,
  Flag,
  Star,
  Heart,
  Lock,
  Key,
  Hammer,
  Scissors,
  Paintbrush,
  Palette,
  Music,
  Video,
  Film,
  Image,
  Smartphone,
  Tablet,
  Laptop,
  Server,
  Database,
  Cloud,
  Wifi,
  Bluetooth,
  Battery,
  Power,
  Sun,
  Moon,
  Thermometer,
  Gauge,
  Calendar,
  Bell,
  Gift,
  ShoppingCart,
  CreditCard,
  DollarSign,
  Percent,
  Tag,
  Bookmark,
  FileText,
  Clipboard,
  FolderOpen,
  Layers,
  Grid,
  List,
  LayoutGrid,
} from "lucide-react";
import { Textarea } from "@/pages/inventory-app/components/ui/textarea";
import { cn } from "@/pages/inventory-app/lib/utils";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useLock } from "@/pages/inventory-app/lib/edit-mode";
import { Link } from "wouter";
import { queryClient, apiRequest, inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { McpAccessCard } from "@/pages/inventory-app/components/inventory/mcp-access-card";
import type { AppSettings, User, Location, SmsApprovedNumber, VoiceAlias } from "@shared/schema/inventory";

export default function SettingsPage() {
  const { user } = useAuth();
  const { lockTimeout, setLockTimeout } = useLock();
  const { toast } = useToast();
  const [deleteUserId, setDeleteUserId] = useState<string | null>(null);
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserConfirmPassword, setNewUserConfirmPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState<"admin" | "technician" | "viewer">("technician");

  const [newPhone, setNewPhone] = useState("");
  const [newPhoneLabel, setNewPhoneLabel] = useState("");
  const [testMessage, setTestMessage] = useState("");
  const [testResult, setTestResult] = useState<any>(null);
  const [csvUploading, setCsvUploading] = useState(false);

  const isAdmin = user?.role === "admin";

  const { data: settings, isLoading: settingsLoading } = useQuery<AppSettings>({
    queryKey: ["/api/settings"],
    enabled: isAdmin,
  });

  const { data: users, isLoading: usersLoading } = useQuery<User[]>({
    queryKey: ["/api/users"],
    enabled: isAdmin,
  });

  const updateSettingsMutation = useMutation({
    mutationFn: async (data: Partial<AppSettings>) => {
      return apiRequest("PATCH", "/api/settings", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/settings/public"] });
    },
    onError: (error) => {
      toast({
        title: "Failed to update settings",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: async ({ userId, data }: { userId: string; data: Partial<User> }) => {
      return apiRequest("PATCH", `/api/users/${userId}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/users"] });
    },
    onError: (error) => {
      toast({
        title: "Failed to update user",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: async (userId: string) => {
      return apiRequest("DELETE", `/api/users/${userId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      setDeleteUserId(null);
    },
    onError: (error) => {
      toast({
        title: "Failed to delete user",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const createUserMutation = useMutation({
    mutationFn: async (data: { name: string; email: string; password: string; role: string }) => {
      return apiRequest("POST", "/api/users", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      setShowCreateUser(false);
      setNewUserName("");
      setNewUserEmail("");
      setNewUserPassword("");
      setNewUserConfirmPassword("");
      setNewUserRole("technician");
    },
    onError: (error) => {
      toast({
        title: "Failed to create user",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const { data: approvedNumbers, isLoading: numbersLoading } = useQuery<SmsApprovedNumber[]>({
    queryKey: ["/api/sms/approved-numbers"],
    enabled: isAdmin,
  });

  const addNumberMutation = useMutation({
    mutationFn: async (data: { phone: string; label: string }) => {
      return apiRequest("POST", "/api/sms/approved-numbers", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/sms/approved-numbers"] });
      setNewPhone("");
      setNewPhoneLabel("");
      toast({ title: "Phone number added" });
    },
    onError: (error) => {
      toast({ title: "Failed to add number", description: error.message, variant: "destructive" });
    },
  });

  const removeNumberMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest("DELETE", `/api/sms/approved-numbers/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/sms/approved-numbers"] });
      toast({ title: "Phone number removed" });
    },
    onError: (error) => {
      toast({ title: "Failed to remove number", description: error.message, variant: "destructive" });
    },
  });

  const testSmsMutation = useMutation({
    mutationFn: async (message: string) => {
      const resp = await apiRequest("POST", "/api/sms/test", { message });
      return resp.json();
    },
    onSuccess: (data) => {
      setTestResult(data);
    },
    onError: (error) => {
      toast({ title: "Test failed", description: error.message, variant: "destructive" });
    },
  });

  const { data: voiceAliases, isLoading: aliasesLoading } = useQuery<VoiceAlias[]>({
    queryKey: ["/api/voice-aliases"],
    enabled: isAdmin,
  });

  const deleteAliasMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest("DELETE", `/api/voice-aliases/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/voice-aliases"] });
    },
  });

  const handleCsvUpload = async (file: File, replaceExisting: boolean) => {
    setCsvUploading(true);
    try {
      const text = await file.text();
      const resp = await apiRequest("POST", "/api/voice-aliases/upload-csv", {
        csvContent: text,
        replaceExisting,
      });
      const result = await resp.json();
      queryClient.invalidateQueries({ queryKey: ["/api/voice-aliases"] });
      const formatLabel = result.format === "d-tools" ? " from D-Tools" : "";
      toast({ title: `Uploaded ${result.count} products${formatLabel}` });
    } catch (error: any) {
      toast({ title: "Upload failed", description: error.message, variant: "destructive" });
    } finally {
      setCsvUploading(false);
    }
  };

  const handleExportCSV = async () => {
    try {
      const response = await inventoryFetch("/api/items/export", {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Export failed");
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `inventory-export-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast({ title: "Export failed", variant: "destructive" });
    }
  };

  if (!isAdmin) {
    return (
      <>
        <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
          <div className="p-4 lg:p-6 space-y-4">
            <h1 className="text-2xl font-semibold">Settings</h1>
            <McpAccessCard />
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Shield className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">Admin Access Required</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Only administrators can access settings
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 max-w-4xl mx-auto space-y-6">
          <h1 className="text-2xl font-semibold">Settings</h1>
          <McpAccessCard />

          {/* Slack Integration */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <MessageSquare className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Slack Integration</CardTitle>
                  <CardDescription>
                    Get alerts when consumables run low
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {settingsLoading ? (
                <div className="space-y-3">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <Label>Enable Slack Alerts</Label>
                      <p className="text-sm text-muted-foreground">
                        Send alerts when items reach LOW or EMPTY status
                      </p>
                    </div>
                    <Switch
                      checked={settings?.slackEnabled || false}
                      onCheckedChange={(checked) =>
                        updateSettingsMutation.mutate({ slackEnabled: checked })
                      }
                      data-testid="switch-slack-enabled"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Webhook URL</Label>
                    <Input
                      type="url"
                      placeholder="https://hooks.slack.com/services/..."
                      defaultValue={settings?.slackWebhookUrl || ""}
                      onBlur={(e) =>
                        updateSettingsMutation.mutate({ slackWebhookUrl: e.target.value })
                      }
                      className="h-10"
                      data-testid="input-slack-webhook"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Channel Name (display only)</Label>
                    <Input
                      placeholder="#inventory-alerts"
                      defaultValue={settings?.slackChannelName || ""}
                      onBlur={(e) =>
                        updateSettingsMutation.mutate({ slackChannelName: e.target.value })
                      }
                      className="h-10"
                      data-testid="input-slack-channel"
                    />
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* SMS Voice Bridge */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Smartphone className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">SMS Voice Bridge (ClickSend)</CardTitle>
                  <CardDescription>
                    Control inventory via SMS text messages through Siri
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              {settingsLoading ? (
                <div className="space-y-3">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <Label>Enable SMS Voice Bridge</Label>
                      <p className="text-sm text-muted-foreground">
                        Accept inbound SMS commands from ClickSend
                      </p>
                    </div>
                    <Switch
                      checked={settings?.smsEnabled || false}
                      onCheckedChange={(checked) =>
                        updateSettingsMutation.mutate({ smsEnabled: checked })
                      }
                      data-testid="switch-sms-enabled"
                    />
                  </div>

                  <Separator />

                  <div className="space-y-4">
                    <h4 className="font-medium text-sm">ClickSend Credentials</h4>
                    <div className="space-y-2">
                      <Label>Username</Label>
                      <Input
                        placeholder="ClickSend username"
                        defaultValue={settings?.clicksendUsername || ""}
                        onBlur={(e) =>
                          updateSettingsMutation.mutate({ clicksendUsername: e.target.value })
                        }
                        data-testid="input-clicksend-username"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>API Key</Label>
                      <Input
                        type="password"
                        placeholder="ClickSend API key"
                        defaultValue={settings?.clicksendApiKey || ""}
                        onBlur={(e) =>
                          updateSettingsMutation.mutate({ clicksendApiKey: e.target.value })
                        }
                        data-testid="input-clicksend-apikey"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>ClickSend SMS Number</Label>
                      <Input
                        placeholder="+12675551234"
                        defaultValue={settings?.clicksendNumber || ""}
                        onBlur={(e) =>
                          updateSettingsMutation.mutate({ clicksendNumber: e.target.value })
                        }
                        data-testid="input-clicksend-number"
                      />
                      <p className="text-xs text-muted-foreground">
                        The number Siri will text. Must be in E.164 format.
                      </p>
                    </div>
                  </div>

                  <Separator />

                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="font-medium text-sm">Approved Phone Numbers</h4>
                      <Badge variant="outline" data-testid="badge-approved-count">
                        {approvedNumbers?.length || 0} approved
                      </Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Only SMS from these numbers will be processed. Messages from all other numbers are ignored.
                    </p>

                    {numbersLoading ? (
                      <Skeleton className="h-12 w-full" />
                    ) : (
                      <>
                        {approvedNumbers && approvedNumbers.length > 0 && (
                          <div className="border rounded-md divide-y">
                            {approvedNumbers.map((num) => (
                              <div
                                key={num.id}
                                className="flex items-center justify-between p-3"
                                data-testid={`approved-number-${num.id}`}
                              >
                                <div>
                                  <p className="font-mono text-sm">{num.phone}</p>
                                  {num.label && (
                                    <p className="text-xs text-muted-foreground">{num.label}</p>
                                  )}
                                </div>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => removeNumberMutation.mutate(num.id)}
                                  disabled={removeNumberMutation.isPending}
                                  data-testid={`button-remove-number-${num.id}`}
                                >
                                  <Trash2 className="w-4 h-4 text-destructive" />
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="flex gap-2">
                          <Input
                            placeholder="+12675551234"
                            value={newPhone}
                            onChange={(e) => setNewPhone(e.target.value)}
                            className="flex-1"
                            data-testid="input-new-phone"
                          />
                          <Input
                            placeholder="Label (optional)"
                            value={newPhoneLabel}
                            onChange={(e) => setNewPhoneLabel(e.target.value)}
                            className="w-40"
                            data-testid="input-new-phone-label"
                          />
                          <Button
                            onClick={() => addNumberMutation.mutate({ phone: newPhone, label: newPhoneLabel })}
                            disabled={!newPhone.trim() || addNumberMutation.isPending}
                            size="sm"
                            data-testid="button-add-phone"
                          >
                            {addNumberMutation.isPending ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Plus className="w-4 h-4" />
                            )}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>

                  <Separator />

                  <div className="space-y-4">
                    <h4 className="font-medium text-sm">Test SMS Command</h4>
                    <p className="text-sm text-muted-foreground">
                      Simulate an inbound SMS to verify the pipeline works. This will actually update inventory if successful.
                    </p>
                    <div className="flex gap-2">
                      <Input
                        placeholder='e.g. "Add 2 Cat6 boxes to van"'
                        value={testMessage}
                        onChange={(e) => setTestMessage(e.target.value)}
                        className="flex-1"
                        data-testid="input-test-sms"
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && testMessage.trim()) {
                            testSmsMutation.mutate(testMessage);
                          }
                        }}
                      />
                      <Button
                        onClick={() => testSmsMutation.mutate(testMessage)}
                        disabled={!testMessage.trim() || testSmsMutation.isPending}
                        size="sm"
                        data-testid="button-test-sms"
                      >
                        {testSmsMutation.isPending ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          "Send Test"
                        )}
                      </Button>
                    </div>
                    {testResult && (
                      <div className={cn(
                        "rounded-md border p-3 text-sm",
                        testResult.success ? "bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-900" : "bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-900"
                      )} data-testid="test-sms-result">
                        <p className="font-medium mb-1">
                          {testResult.success ? "Success" : "Failed"}
                        </p>
                        {testResult.error && (
                          <p className="text-muted-foreground">{testResult.error}</p>
                        )}
                        {testResult.result && (
                          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                            <p>Item: {testResult.result.itemName}</p>
                            <p>Action: {testResult.result.action}</p>
                            {testResult.result.action !== "status" ? (
                              <p>Quantity: {testResult.result.beforeQuantity} → {testResult.result.afterQuantity}</p>
                            ) : (
                              <p>Status: {testResult.result.beforeStatus} → {testResult.result.afterStatus}</p>
                            )}
                            <p>Location: {testResult.result.locationPath}</p>
                          </div>
                        )}
                        {testResult.parsedIntent && (
                          <details className="mt-2">
                            <summary className="text-xs cursor-pointer text-muted-foreground">Parsed Intent</summary>
                            <pre className="text-xs mt-1 overflow-x-auto">{JSON.stringify(testResult.parsedIntent, null, 2)}</pre>
                          </details>
                        )}
                      </div>
                    )}
                  </div>

                  <Separator />

                  <div className="flex justify-center">
                    <Link href="/sms-logs">
                      <Button variant="outline" size="sm" data-testid="button-view-sms-logs">
                        <Smartphone className="w-4 h-4 mr-2" />
                        View Inbound SMS Logs
                      </Button>
                    </Link>
                  </div>

                  <Separator />

                  <div className="space-y-2">
                    <h4 className="font-medium text-sm">Webhook URL</h4>
                    <p className="text-sm text-muted-foreground">
                      Configure this URL in your ClickSend inbound SMS settings:
                    </p>
                    <div className="flex items-center gap-2">
                      <Input
                        readOnly
                        value={`${window.location.origin}/api/sms/inbound`}
                        className="font-mono text-xs"
                        data-testid="input-webhook-url"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          navigator.clipboard.writeText(`${window.location.origin}/api/sms/inbound`);
                          toast({ title: "Copied to clipboard" });
                        }}
                        data-testid="button-copy-webhook"
                      >
                        Copy
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* Voice Aliases / CSV Upload */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Mic className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Product Catalog</CardTitle>
                  <CardDescription>
                    Upload your D-Tools product list so voice and SMS commands match the right items
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Upload your D-Tools product export and the system will use AI to match what you say to the correct product name. Just export from D-Tools and upload here.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="file"
                  accept=".csv,.txt,.tsv"
                  id="csv-upload"
                  className="hidden"
                  data-testid="input-csv-upload"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      handleCsvUpload(file, false);
                      e.target.value = "";
                    }
                  }}
                />
                <Button
                  variant="outline"
                  onClick={() => document.getElementById("csv-upload")?.click()}
                  disabled={csvUploading}
                  data-testid="button-upload-csv"
                >
                  {csvUploading ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4 mr-2" />
                  )}
                  Add from CSV
                </Button>
                <input
                  type="file"
                  accept=".csv,.txt,.tsv"
                  id="csv-replace-upload"
                  className="hidden"
                  data-testid="input-csv-replace-upload"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      handleCsvUpload(file, true);
                      e.target.value = "";
                    }
                  }}
                />
                <Button
                  variant="outline"
                  onClick={() => document.getElementById("csv-replace-upload")?.click()}
                  disabled={csvUploading}
                  data-testid="button-replace-csv"
                >
                  {csvUploading ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4 mr-2" />
                  )}
                  Replace All from CSV
                </Button>
              </div>

              {aliasesLoading ? (
                <Skeleton className="h-20 w-full" />
              ) : voiceAliases && voiceAliases.length > 0 ? (
                <div className="space-y-2">
                  <h4 className="font-medium text-sm">{voiceAliases.length} Product{voiceAliases.length !== 1 ? "s" : ""} in catalog</h4>
                  <div className="border rounded-md max-h-64 overflow-y-auto">
                    {voiceAliases.map((alias) => (
                      <div key={alias.id} className="flex items-center justify-between px-3 py-2 border-b last:border-b-0" data-testid={`alias-row-${alias.id}`}>
                        <span className="text-sm font-medium truncate">{alias.canonicalName}</span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="shrink-0 h-7 w-7 p-0"
                          onClick={() => deleteAliasMutation.mutate(alias.id)}
                          data-testid={`button-delete-alias-${alias.id}`}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-destructive" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground italic">No products uploaded yet.</p>
              )}
            </CardContent>
          </Card>

          {/* Data Export */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Download className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Data Export</CardTitle>
                  <CardDescription>
                    Export your entire inventory as CSV
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <Button 
                onClick={handleExportCSV}
                data-testid="button-export-csv"
              >
                <Download className="w-4 h-4 mr-2" />
                Download Full Inventory CSV
              </Button>
            </CardContent>
          </Card>

          {/* Lock Timeout */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Clock className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Lock Timeout</CardTitle>
                  <CardDescription>
                    Auto-lock inventory after inactivity
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {settingsLoading ? (
                <Skeleton className="h-12 w-48" />
              ) : (
                <div className="space-y-2">
                  <Label>Timeout Duration</Label>
                  <Select
                    value={String(settings?.lockTimeoutSeconds || 90)}
                    onValueChange={(v) => {
                      const seconds = parseInt(v, 10);
                      setLockTimeout(seconds);
                      updateSettingsMutation.mutate({ lockTimeoutSeconds: seconds });
                    }}
                  >
                    <SelectTrigger className="w-48 h-10" data-testid="select-lock-timeout">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">30 seconds</SelectItem>
                      <SelectItem value="60">1 minute</SelectItem>
                      <SelectItem value="90">1.5 minutes</SelectItem>
                      <SelectItem value="120">2 minutes</SelectItem>
                      <SelectItem value="180">3 minutes</SelectItem>
                      <SelectItem value="300">5 minutes</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </CardContent>
          </Card>

          {/* User Management */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                    <Users className="w-5 h-5 text-primary" />
                  </div>
                  <div>
                    <CardTitle className="text-lg">User Management</CardTitle>
                    <CardDescription>
                      Manage user roles and permissions
                    </CardDescription>
                  </div>
                </div>
                <Button
                  onClick={() => setShowCreateUser(true)}
                  data-testid="button-create-user"
                >
                  <UserPlus className="w-4 h-4 mr-2" />
                  Add User
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {usersLoading ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-16" />
                  ))}
                </div>
              ) : (
                <div className="border rounded-md overflow-hidden">
                  <div className="hidden sm:grid sm:grid-cols-[1fr_auto_auto_auto] gap-4 px-4 py-3 bg-muted/50 text-sm font-medium text-muted-foreground border-b">
                    <div>User</div>
                    <div className="w-24 text-center">Status</div>
                    <div className="w-32 text-center">Role</div>
                    <div className="w-10"></div>
                  </div>
                  <div className="divide-y">
                    {users?.map((u) => (
                      <div
                        key={u.id}
                        className="flex flex-col sm:grid sm:grid-cols-[1fr_auto_auto_auto] gap-3 sm:gap-4 p-4 sm:items-center"
                        data-testid={`user-row-${u.id}`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar className="w-10 h-10">
                            <AvatarFallback className="text-sm font-medium">
                              {u.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="font-medium truncate">{u.name}</p>
                            <p className="text-sm text-muted-foreground truncate">{u.email}</p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-center sm:w-24">
                          <span className="text-sm text-muted-foreground sm:hidden">Status:</span>
                          {u.isDisabled ? (
                            <Badge variant="secondary">Disabled</Badge>
                          ) : (
                            <Badge variant="outline" className="border-green-500/50 text-green-600 dark:text-green-400">Active</Badge>
                          )}
                        </div>

                        <div className="flex items-center justify-between sm:justify-center gap-2 sm:w-32">
                          <span className="text-sm text-muted-foreground sm:hidden">Role:</span>
                          <Select
                            value={u.role}
                            onValueChange={(role) =>
                              updateUserMutation.mutate({
                                userId: u.id,
                                data: { role: role as "admin" | "technician" | "viewer" },
                              })
                            }
                            disabled={u.id === user?.id}
                          >
                            <SelectTrigger className="w-32" data-testid={`select-role-${u.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="admin">Admin</SelectItem>
                              <SelectItem value="technician">Technician</SelectItem>
                              <SelectItem value="viewer">Viewer</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="flex items-center justify-end sm:w-10">
                          {u.id !== user?.id && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setDeleteUserId(u.id)}
                              data-testid={`button-delete-user-${u.id}`}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  {(!users || users.length === 0) && (
                    <div className="p-8 text-center text-muted-foreground">
                      No users found
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

        </div>
      </div>

      <AlertDialog open={!!deleteUserId} onOpenChange={() => setDeleteUserId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete user?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The user will no longer be able to access the system.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteUserId && deleteUserMutation.mutate(deleteUserId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteUserMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                "Delete"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={showCreateUser} onOpenChange={setShowCreateUser}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New User</DialogTitle>
            <DialogDescription>
              Create a new user account. They will receive login credentials.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="new-user-name">Full Name</Label>
              <Input
                id="new-user-name"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="John Smith"
                data-testid="input-new-user-name"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-email">Email</Label>
              <Input
                id="new-user-email"
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="john@example.com"
                data-testid="input-new-user-email"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-password">Password</Label>
              <Input
                id="new-user-password"
                type="password"
                value={newUserPassword}
                onChange={(e) => setNewUserPassword(e.target.value)}
                placeholder="Minimum 10 characters with 1 number"
                data-testid="input-new-user-password"
              />
              <p className="text-xs text-muted-foreground">
                At least 10 characters with at least 1 number
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-confirm-password">Confirm Password</Label>
              <Input
                id="new-user-confirm-password"
                type="password"
                value={newUserConfirmPassword}
                onChange={(e) => setNewUserConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                data-testid="input-new-user-confirm-password"
              />
              {newUserPassword && newUserConfirmPassword && newUserPassword !== newUserConfirmPassword && (
                <p className="text-xs text-destructive">
                  Passwords do not match
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-role">Role</Label>
              <Select
                value={newUserRole}
                onValueChange={(v) => setNewUserRole(v as "admin" | "technician" | "viewer")}
              >
                <SelectTrigger data-testid="select-new-user-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="technician">Technician</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateUser(false)}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                createUserMutation.mutate({
                  name: newUserName,
                  email: newUserEmail,
                  password: newUserPassword,
                  role: newUserRole,
                })
              }
              disabled={
                !newUserName.trim() ||
                !newUserEmail.trim() ||
                !newUserPassword.trim() ||
                !newUserConfirmPassword.trim() ||
                newUserPassword !== newUserConfirmPassword ||
                createUserMutation.isPending
              }
              data-testid="button-submit-create-user"
            >
              {createUserMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                "Create User"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export { SettingsPage as SettingsPageContent };
