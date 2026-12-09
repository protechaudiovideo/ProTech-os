import { useQuery, useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/projects-app/components/ui/card";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/pages/projects-app/components/ui/tabs";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/pages/projects-app/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/pages/projects-app/components/ui/dialog";
import { Switch } from "@/pages/projects-app/components/ui/switch";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/pages/projects-app/components/ui/form";
import { 
  Plus, 
  Pencil, 
  Trash2, 
  MapPin, 
  Activity, 
  Layers,
  Monitor,
  Package,
  Building2,
  Tag,
  FolderTree,
  UserCheck,
  Loader2,
  Lock,
  Eye,
  EyeOff,
  Settings2,
  ListChecks,
  ArrowUp,
  ArrowDown
} from "lucide-react";
import { Label } from "@/pages/projects-app/components/ui/label";
import type { DropdownOption, DropdownType } from "@shared/schema/projects";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { STATUS_COLOR_PRESETS, COLOR_CSS_MAP } from "@/pages/projects-app/lib/status-colors";
import { useFeatureSettings, useFeatureSettingsMutation } from "@/pages/projects-app/hooks/use-feature-settings";
import { FEATURE_DEFINITIONS } from "@shared/projects/feature-settings";
import type { FeatureId } from "@shared/projects/feature-settings";
import { McpAdmin } from "@/pages/projects-app/components/mcp-admin";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
  confirmPassword: z.string(),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

type ChangePasswordFormValues = z.infer<typeof changePasswordSchema>;

const dropdownCategories: { type: DropdownType; label: string; icon: any; description: string }[] = [
  { type: "pickup_location", label: "Pickup Locations", icon: MapPin, description: "Where items can be picked up" },
  { type: "status", label: "Statuses", icon: Activity, description: "Item order and shipping statuses" },
  { type: "system", label: "Systems", icon: Monitor, description: "System types for items" },
  { type: "item_type", label: "Item Types", icon: Package, description: "Types of materials" },
  { type: "vendor", label: "Vendors", icon: Building2, description: "Equipment suppliers" },
  { type: "category", label: "Categories", icon: FolderTree, description: "Item categories" },
  { type: "who_supplies", label: "Who Supplies", icon: UserCheck, description: "Who provides the item" },
];

export default function AdminSettings() {
  const [mainTab, setMainTab] = useState<"account" | "features" | "dropdowns" | "mcp">("account");
  const [activeDropdownTab, setActiveDropdownTab] = useState<DropdownType>("pickup_location");
  const [editingOption, setEditingOption] = useState<DropdownOption | null>(null);
  const [newValue, setNewValue] = useState("");
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role?.toLowerCase() === "admin";

  const passwordForm = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
  });

  const changePasswordMutation = useMutation({
    mutationFn: async (data: ChangePasswordFormValues) => {
      const response = await apiRequest("POST", "/api/auth/change-password", data);
      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Password Changed",
        description: "Your password has been updated successfully.",
      });
      passwordForm.reset();
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to change password",
        variant: "destructive",
      });
    },
  });

  const onPasswordSubmit = (data: ChangePasswordFormValues) => {
    changePasswordMutation.mutate(data);
  };

  const { data: options, isLoading } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  const {
    data: featureSettings,
    isLoading: featureSettingsLoading,
    isError: featureSettingsError,
    refetch: refetchFeatureSettings,
  } = useFeatureSettings();
  const featureMutation = useFeatureSettingsMutation();

  useEffect(() => {
    if (featureMutation.error) {
      toast({
        title: "Could not update feature",
        description: (featureMutation.error as Error).message || "Try again in a moment.",
        variant: "destructive",
      });
    }
  }, [featureMutation.error, toast]);

  const filteredOptions = options?.filter((opt) => opt.type === activeDropdownTab) || [];

  const createMutation = useMutation({
    mutationFn: async (data: { type: string; value: string }) => {
      return apiRequest("POST", "/api/dropdown-options", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option added", description: "The option has been added." });
      setNewValue("");
      setAddDialogOpen(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to add option", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: Partial<DropdownOption> }) => {
      return apiRequest("PATCH", `/api/dropdown-options/${id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option updated", description: "The option has been updated." });
      setEditingOption(null);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update option", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest("DELETE", `/api/dropdown-options/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({ title: "Option deleted", description: "The option has been removed." });
    },
    onError: (error: Error) => {
      console.error("Delete error:", error);
      toast({ title: "Error", description: error.message || "Failed to delete option", variant: "destructive" });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async (items: { id: string; sortOrder: number }[]) => {
      return apiRequest("POST", "/api/dropdown-options/reorder", { items });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to reorder options", variant: "destructive" });
    },
  });

  const handleMoveOption = (index: number, direction: "up" | "down") => {
    const sorted = [...filteredOptions];
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= sorted.length) return;
    [sorted[index], sorted[swapIndex]] = [sorted[swapIndex], sorted[index]];
    const items = sorted.map((opt, i) => ({ id: opt.id, sortOrder: i + 1 }));
    reorderMutation.mutate(items);
  };

  const handleAddOption = () => {
    if (!newValue.trim()) return;
    createMutation.mutate({ type: activeDropdownTab, value: newValue.trim() });
  };

  const handleToggleActive = (option: DropdownOption) => {
    updateMutation.mutate({ id: option.id, updates: { isActive: !option.isActive } });
  };

  const handleUpdateValue = () => {
    if (!editingOption || !editingOption.value.trim()) return;
    const updates: Partial<DropdownOption> = { value: editingOption.value };
    if (editingOption.type === "status") {
      updates.color = editingOption.color || null;
    }
    updateMutation.mutate({ id: editingOption.id, updates });
  };

  const activeCategory = dropdownCategories.find((c) => c.type === activeDropdownTab);

  return (
    <div className="flex-1 overflow-auto">
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight" data-testid="text-page-title">
            Settings
          </h1>
          <p className="text-muted-foreground">
            Manage your account and application settings
          </p>
        </div>

        <Tabs value={mainTab} onValueChange={(v) => setMainTab(v as "account" | "features" | "dropdowns" | "mcp")}>
          <TabsList className="mb-6">
            <TabsTrigger value="account" className="gap-2" data-testid="tab-account">
              <Settings2 className="h-4 w-4" />
              Account
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="features" className="gap-2" data-testid="tab-features">
                <Settings2 className="h-4 w-4" />
                Features
              </TabsTrigger>
            )}
            {isAdmin && <TabsTrigger value="mcp" data-testid="tab-mcp">MCP access</TabsTrigger>}
            <TabsTrigger value="dropdowns" className="gap-2" data-testid="tab-dropdowns">
              <ListChecks className="h-4 w-4" />
              Dropdown Options
            </TabsTrigger>
          </TabsList>

          <TabsContent value="account" className="space-y-6">
            <Card className="max-w-md">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lock className="h-5 w-5" />
                  Change Password
                </CardTitle>
                <CardDescription>
                  Update your password to keep your account secure
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Form {...passwordForm}>
                  <form onSubmit={passwordForm.handleSubmit(onPasswordSubmit)} className="space-y-4">
                    <FormField
                      control={passwordForm.control}
                      name="currentPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Current Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input
                                {...field}
                                type={showCurrentPassword ? "text" : "password"}
                                placeholder="Current password"
                                className="pr-10"
                                data-testid="input-current-password"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                                data-testid="button-toggle-current-password"
                                tabIndex={-1}
                              >
                                {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={passwordForm.control}
                      name="newPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>New Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input
                                {...field}
                                type={showNewPassword ? "text" : "password"}
                                placeholder="New password"
                                className="pr-10"
                                data-testid="input-new-password"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                                onClick={() => setShowNewPassword(!showNewPassword)}
                                data-testid="button-toggle-new-password"
                                tabIndex={-1}
                              >
                                {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={passwordForm.control}
                      name="confirmPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Confirm New Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input
                                {...field}
                                type={showConfirmPassword ? "text" : "password"}
                                placeholder="Confirm password"
                                className="pr-10"
                                data-testid="input-confirm-password"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                data-testid="button-toggle-confirm-password"
                                tabIndex={-1}
                              >
                                {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <Button 
                      type="submit" 
                      disabled={changePasswordMutation.isPending}
                      data-testid="button-change-password"
                    >
                      {changePasswordMutation.isPending ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Changing...
                        </>
                      ) : (
                        "Change Password"
                      )}
                    </Button>
                  </form>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="features" className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold">Advanced features</h2>
              <p className="text-sm text-muted-foreground">
                Control optional integrations and automation without removing any existing project data.
              </p>
            </div>
            {featureSettingsLoading ? (
              <div className="grid gap-4 lg:grid-cols-2">
                {[1, 2, 3, 4, 5, 6].map((item) => <Skeleton key={item} className="h-24 w-full" />)}
              </div>
            ) : featureSettingsError || !featureSettings?.features ? (
              <Card>
                <CardContent className="space-y-3 p-6">
                  <p className="text-sm text-destructive">
                    Feature settings could not be loaded. Optional controls remain unavailable until the current values are known.
                  </p>
                  <Button variant="outline" onClick={() => refetchFeatureSettings()}>Retry</Button>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-6">
                {(["connections", "ai_automation", "docs_reporting"] as const).map((category) => {
                  const definitions = FEATURE_DEFINITIONS.filter((definition) => {
                    const normalized = String(definition.category).toLowerCase().replace(/[\s/-]+/g, "_");
                    const id = String(definition.id);
                    if (category === "connections") return normalized.includes("connection") || normalized.includes("outside") || normalized.includes("integration")
                      || ["external_app_links", "inventory_webhook", "package_sync", "calendar_sync", "dtools", "dtools_auto_import"].includes(id);
                    if (category === "ai_automation") return normalized.includes("ai") || normalized.includes("automation")
                      || ["ai_scope_formatting", "ai_checklist", "manual_matching", "ai_manual_matching"].includes(id);
                    return normalized.includes("doc") || normalized.includes("report")
                      || ["manuals", "manual_uploads", "project_documents", "reports", "exports"].includes(id);
                  });
                  if (!definitions.length) return null;
                  const categoryLabel = category === "connections"
                    ? "Connections & outside apps"
                    : category === "ai_automation"
                      ? "AI & automation"
                      : "Documents & reporting";
                  return (
                    <Card key={category}>
                      <CardHeader>
                        <CardTitle>{categoryLabel}</CardTitle>
                        <CardDescription>These settings apply across the application for all users.</CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        {definitions.map((definition) => {
                          const id = definition.id as FeatureId;
                          const parentDefinition = definition.parent
                            ? FEATURE_DEFINITIONS.find((candidate) => candidate.id === definition.parent)
                            : undefined;
                          const parentEnabled = !definition.parent || featureSettings.features[definition.parent as FeatureId] === true;
                          const requested = featureSettings.requestedFeatures?.[id] ?? featureSettings.features[id] ?? false;
                          const pending = featureMutation.isPending && featureMutation.variables?.id === id;
                          return (
                            <div key={id} className="flex items-start justify-between gap-6 rounded-lg border p-4">
                              <div className="min-w-0 space-y-1">
                                <Label htmlFor={`feature-toggle-${id}`} className="font-medium">{definition.label}</Label>
                                <p className="text-sm text-muted-foreground">{definition.description}</p>
                                {!parentEnabled && (
                                  <p className="text-xs text-amber-600 dark:text-amber-400">
                                    Unavailable while {parentDefinition?.label || "its parent feature"} is disabled. Your preference is saved.
                                  </p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                {pending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                                <Switch
                                  id={`feature-toggle-${id}`}
                                  checked={Boolean(requested)}
                                  onCheckedChange={(enabled) => featureMutation.mutate({ id, enabled })}
                                  disabled={pending || !isAdmin || !parentEnabled}
                                  aria-label={definition.label}
                                  data-testid={`switch-feature-${id}`}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {isAdmin && <TabsContent value="mcp"><McpAdmin /></TabsContent>}
          <TabsContent value="dropdowns">
            <div className="flex flex-col gap-6 lg:flex-row">
              <Card className="lg:w-64 shrink-0">
                <CardHeader>
                  <CardTitle className="text-base">Categories</CardTitle>
                </CardHeader>
                <CardContent className="p-2">
                  <div className="space-y-1">
                    {dropdownCategories.map((category) => {
                      const count = options?.filter((o) => o.type === category.type).length || 0;
                      return (
                        <button
                          key={category.type}
                          onClick={() => setActiveDropdownTab(category.type)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-sm transition-colors ${
                            activeDropdownTab === category.type 
                              ? "bg-primary text-primary-foreground" 
                              : "hover-elevate"
                          }`}
                          data-testid={`tab-${category.type}`}
                        >
                          <div className="flex items-center gap-2">
                            <category.icon className="h-4 w-4" />
                            <span>{category.label}</span>
                          </div>
                          <Badge variant="secondary" className="text-xs">
                            {count}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>

              <Card className="flex-1">
            <CardHeader className="flex flex-row items-start justify-between gap-4">
              <div>
                <CardTitle className="flex items-center gap-2">
                  {activeCategory && <activeCategory.icon className="h-5 w-5" />}
                  {activeCategory?.label}
                </CardTitle>
                <CardDescription>{activeCategory?.description}</CardDescription>
              </div>
              <Button 
                onClick={() => setAddDialogOpen(true)} 
                className="gap-2"
                data-testid="button-add-option"
              >
                <Plus className="h-4 w-4" />
                Add Option
              </Button>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="space-y-3">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Skeleton key={i} className="h-12" />
                  ))}
                </div>
              ) : filteredOptions.length === 0 ? (
                <div className="text-center py-8">
                  <Package className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <p className="text-muted-foreground mb-4">No options configured yet</p>
                  <Button onClick={() => setAddDialogOpen(true)} variant="outline" className="gap-2">
                    <Plus className="h-4 w-4" />
                    Add First Option
                  </Button>
                </div>
              ) : (
                <>
                {activeDropdownTab === "status" && (
                  <p className="text-sm text-muted-foreground mb-4">
                    Statuses are ordered from lowest to highest. Automated updates and package syncs will only move items up this list, never down.
                  </p>
                )}
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-16 text-center">Order</TableHead>
                      <TableHead>Value</TableHead>
                      <TableHead className="w-24 text-center">Active</TableHead>
                      <TableHead className="w-24 text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredOptions.map((option, index) => (
                      <TableRow key={option.id} data-testid={`row-option-${option.id}`}>
                        <TableCell>
                          <div className="flex items-center justify-center gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              disabled={index === 0 || reorderMutation.isPending}
                              onClick={() => handleMoveOption(index, "up")}
                              data-testid={`button-move-up-${option.id}`}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              disabled={index === filteredOptions.length - 1 || reorderMutation.isPending}
                              onClick={() => handleMoveOption(index, "down")}
                              data-testid={`button-move-down-${option.id}`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            {option.type === "status" && option.color && COLOR_CSS_MAP[option.color] && (
                              <span className={`inline-block h-3 w-3 rounded-full shrink-0 ${COLOR_CSS_MAP[option.color].swatch}`} />
                            )}
                            {option.value}
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          <Switch
                            checked={option.isActive ?? true}
                            onCheckedChange={() => handleToggleActive(option)}
                            data-testid={`switch-active-${option.id}`}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setEditingOption(option)}
                              data-testid={`button-edit-${option.id}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => deleteMutation.mutate(option.id)}
                              disabled={deleteMutation.isPending}
                              data-testid={`button-delete-${option.id}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                </>
              )}
            </CardContent>
              </Card>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add {activeCategory?.label?.slice(0, -1)}</DialogTitle>
            <DialogDescription>
              Add a new option to the {activeCategory?.label?.toLowerCase()} list.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <Input
              placeholder={`Enter ${activeCategory?.label?.slice(0, -1).toLowerCase()} name`}
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              data-testid="input-new-option-value"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleAddOption} 
              disabled={createMutation.isPending || !newValue.trim()}
              data-testid="button-confirm-add-option"
            >
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add Option
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingOption} onOpenChange={() => setEditingOption(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Option</DialogTitle>
            <DialogDescription>
              Update the option value{editingOption?.type === "status" ? " and badge color" : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Value</Label>
              <Input
                placeholder="Option value"
                value={editingOption?.value || ""}
                onChange={(e) => setEditingOption(editingOption ? { ...editingOption, value: e.target.value } : null)}
                data-testid="input-edit-option-value"
              />
            </div>
            {editingOption?.type === "status" && (
              <div className="space-y-2">
                <Label>Badge Color</Label>
                <div className="flex items-center gap-2 mb-2">
                  {editingOption.color && COLOR_CSS_MAP[editingOption.color] ? (
                    <Badge variant="secondary" className={`${COLOR_CSS_MAP[editingOption.color].bg} ${COLOR_CSS_MAP[editingOption.color].text}`}>
                      {editingOption.value || "Preview"}
                    </Badge>
                  ) : (
                    <span className="text-sm text-muted-foreground">Default (auto)</span>
                  )}
                </div>
                <div className="grid grid-cols-8 gap-1.5">
                  {STATUS_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setEditingOption(editingOption ? { ...editingOption, color: preset.value } : null)}
                      className={`h-7 w-7 rounded-md ${COLOR_CSS_MAP[preset.value]?.swatch || "bg-gray-500"} transition-all ${
                        editingOption.color === preset.value ? "ring-2 ring-offset-2 ring-primary ring-offset-background" : "hover:scale-110"
                      }`}
                      title={preset.name}
                      data-testid={`color-swatch-${preset.value}`}
                    />
                  ))}
                </div>
                {editingOption.color && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditingOption(editingOption ? { ...editingOption, color: null } : null)}
                    className="text-muted-foreground mt-1"
                    data-testid="button-clear-color"
                  >
                    Reset to default
                  </Button>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingOption(null)}>
              Cancel
            </Button>
            <Button 
              onClick={handleUpdateValue} 
              disabled={updateMutation.isPending || !editingOption?.value.trim()}
              data-testid="button-confirm-edit-option"
            >
              {updateMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
