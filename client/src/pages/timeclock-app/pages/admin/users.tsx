import { PageTools } from '@/shell/PageTools';
import { PageHeader } from '@/components/page-chrome';
import { queryClient as shellClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { useState } from "react";
import { AdminPtoSettings } from "@/pages/timeclock-app/components/admin-pto-settings";
import { SubcontractorDialog } from "@/pages/timeclock-app/components/subcontractor-dialog";
import { isSubcontractor, workerName, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { queryClient, apiRequest } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Plus, Search, Users, Trash2, Loader2, BellRing, BellOff, RotateCcw } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { type User } from "@shared/schema/timeclock";
import { cn } from "@/pages/timeclock-app/lib/utils";

const editUserSchema = z.object({
  username: z.string().min(1),
  password: z.string().optional(),
  role: z.string().min(1),
  displayName: z.string().optional(),
});

type CreateUserInput = EditUserInput;
type EditUserInput = z.infer<typeof editUserSchema>;

export default function AdminUsers() {
  // Timeclock's provider rewrites API paths. Observe the existing OS session,
  // including sign-outs and permission changes, without fetching a second time.
  const { data: session } = useQuery<AuthState>({ queryKey: ["/api/auth/state"], enabled: false }, shellClient);
  const osAdmin = session?.user?.isAdmin === true;
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [leaveUser, setLeaveUser] = useState<User | null>(null);
  const [deactivateUser, setDeactivateUser] = useState<User | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [workerType, setWorkerType] = useState("all");
  const [subcontractorDialog, setSubcontractorDialog] = useState<{ worker: (User & WorkerIdentity) | null } | null>(null);
  const [loginEnabled, setLoginEnabled] = useState(true);

  const { data: users = [], isLoading, isError, refetch } = useQuery<(User & WorkerIdentity)[]>({
    queryKey: ["/api/admin/users"],
  });

  const form = useForm<EditUserInput>({
    resolver: zodResolver(editUserSchema),
    defaultValues: {
      username: "",
      password: "",
      role: "technician",
      displayName: "",
    },
  });

  const createMutation = useMutation({
    mutationFn: (data: CreateUserInput) => apiRequest("POST", "/api/admin/users", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "User created successfully!" });
      setDialogOpen(false);
      form.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to create user", description: error.message, variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, any> }) => 
      apiRequest("PATCH", `/api/admin/users/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "User updated successfully!" });
      setDialogOpen(false);
      setEditingUser(null);
      form.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update user", description: error.message, variant: "destructive" });
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/users/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Worker archived. Their time history is preserved." });
      queryClient.invalidateQueries({ queryKey: ["/api/time-adjustment/users"] });
      setDeactivateUser(null);
    },
    onError: (error: Error) => {
      toast({ title: "Failed to deactivate user", description: error.message, variant: "destructive" });
    },
  });

  const reactivateMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/admin/users/${id}/reactivate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "User reactivated successfully!" });
      queryClient.invalidateQueries({ queryKey: ["/api/time-adjustment/users"] });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to reactivate user", description: error.message, variant: "destructive" });
    },
  });

  const toggleRemindersMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      apiRequest("PATCH", `/api/admin/users/${id}`, { followUpReminders: enabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update reminders", description: error.message, variant: "destructive" });
    },
  });

  const toggleMuteMutation = useMutation({
    mutationFn: ({ id, muted }: { id: string; muted: boolean }) => {
      if (muted) {
        const endOfDay = new Date();
        endOfDay.setHours(23, 59, 59, 999);
        return apiRequest("PATCH", `/api/admin/users/${id}`, { remindersMutedUntil: endOfDay.toISOString() });
      } else {
        return apiRequest("PATCH", `/api/admin/users/${id}`, { remindersMutedUntil: null });
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: variables.muted ? "Reminders muted for today" : "Reminders unmuted" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update mute", description: error.message, variant: "destructive" });
    },
  });

  const handleOpenDialog = (user?: User & WorkerIdentity) => {
    if (user && isSubcontractor(user)) {
      setSubcontractorDialog({ worker: user });
      return;
    }
    setLoginEnabled(user?.loginEnabled !== false);
    if (user) {
      setEditingUser(user);
      form.reset({
        username: user.username || "",
        password: "",
        role: user.role || "technician",
        displayName: user.displayName || "",
      });
    } else {
      setEditingUser(null);
      form.reset({
        username: "",
        password: "",
        role: "technician",
        displayName: "",
      });
    }
    setDialogOpen(true);
  };

  const handleSubmit = (data: EditUserInput) => {
    if (editingUser) {
      const updateData: Record<string, any> = {
        role: data.role,
        displayName: data.displayName,
        loginEnabled,
      };
      updateMutation.mutate({ id: editingUser.id, data: updateData });
    } else {
      if (!data.password) {
        form.setError("password", { message: "Password is required" });
        return;
      }
      createMutation.mutate(data);
    }
  };

  const activeUsers = users.filter(u => u.isActive !== false);
  const inactiveUsers = users.filter(u => u.isActive === false);

  const displayedUsers = (showInactive ? users : activeUsers)
    .filter(u => workerType === "all" || (isSubcontractor(u) ? "subcontractor" : "employee") === workerType)
    .filter(u => [workerName(u), u.email, u.vendorCompany].some(value => value?.toLowerCase().includes(search.toLowerCase())))
    .sort((a, b) => compareNames(workerName(a), workerName(b)));

  const adminCount = activeUsers.filter(u => u.role === "admin").length;
  const technicianCount = activeUsers.filter(u => u.role === "technician").length;
  const managerCount = activeUsers.filter(u => u.role === "manager").length;
  const projectManagerCount = activeUsers.filter(u => u.role === "project_manager").length;
  const subcontractorCount = activeUsers.filter(isSubcontractor).length;
  const countLabel = (count: number, role: string) => `${count} ${role}${count === 1 ? "" : "s"}`;

  const roleLabel = (role: string | null) => !role ? "No role" : role === "project_manager"
    ? "Project Manager"
    : role.charAt(0).toUpperCase() + role.slice(1);

  const UserRow = ({ user, index }: { user: User & { coreInactive?: boolean }; index: number }) => {
    const inactive = user.isActive === false;
    return (
      <TableRow key={user.id} data-alpha-index={index} data-testid={`row-user-${user.id}`} className={cn(inactive && "opacity-50")}>
        <TableCell>
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center text-sm font-medium">
              {workerName(user).charAt(0).toUpperCase()}
            </div>
            <div>
              <span className="font-medium">{workerName(user)}</span>
              {!isSubcontractor(user) && (user as WorkerIdentity).loginEnabled === false && <Badge variant="secondary" className="ml-2">Sign-in disabled</Badge>}
              <div className="text-xs text-muted-foreground">{isSubcontractor(user) ? "Subcontractor · Tracking only" : "Employee"}{(user as WorkerIdentity).vendorCompany ? ` · ${(user as WorkerIdentity).vendorCompany}` : ""}</div>
              {inactive && <Badge variant="secondary" className="ml-2">Archived</Badge>}
            </div>
          </div>
        </TableCell>
        <TableCell className="text-muted-foreground">{isSubcontractor(user) ? "No sign-in" : user.username || user.email || "Not provided"}</TableCell>
        <TableCell>
          <Badge
            variant="secondary"
            className={cn(
              "capitalize",
              user.role === "admin" && "bg-primary/15 text-primary",
              user.role === "manager" && "bg-amber-500/15 text-amber-700 dark:text-amber-400",
              user.role === "project_manager" && "bg-green-500/15 text-green-700 dark:text-green-400"
            )}
          >
            {isSubcontractor(user) ? "Tracking only" : roleLabel(user.role)}
          </Badge>
        </TableCell>
        <TableCell className="text-center">
          {!isSubcontractor(user) && (user.role === "technician" || user.role === "manager") && !inactive ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="inline-flex items-center gap-2">
                  <Switch
                    checked={!!user.followUpReminders}
                    onCheckedChange={(checked) =>
                      toggleRemindersMutation.mutate({ id: user.id, enabled: checked })
                    }
                    aria-label={`Follow-up reminders for ${workerName(user)}`}
                    data-testid={`switch-follow-up-reminders-${user.id}`}
                  />
                  <BellRing className={cn("h-4 w-4", user.followUpReminders ? "text-primary" : "text-muted-foreground/40")} />
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {user.followUpReminders ? "Follow-up reminders ON" : "Follow-up reminders OFF"}
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className="text-muted-foreground text-sm">N/A</span>
          )}
        </TableCell>
        <TableCell className="text-center">
          {!isSubcontractor(user) && (user.role === "technician" || user.role === "manager") && !inactive ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="inline-flex items-center gap-2">
                  <Switch
                    checked={!!(user.remindersMutedUntil && new Date(user.remindersMutedUntil) > new Date())}
                    onCheckedChange={(checked) =>
                      toggleMuteMutation.mutate({ id: user.id, muted: checked })
                    }
                    aria-label={`Mute reminders today for ${workerName(user)}`}
                    data-testid={`switch-mute-reminders-${user.id}`}
                  />
                  <BellOff className={cn(
                    "h-4 w-4",
                    user.remindersMutedUntil && new Date(user.remindersMutedUntil) > new Date()
                      ? "text-destructive"
                      : "text-muted-foreground/40"
                  )} />
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {user.remindersMutedUntil && new Date(user.remindersMutedUntil) > new Date()
                  ? "Reminders muted for today"
                  : "Reminders active"}
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className="text-muted-foreground text-sm">N/A</span>
          )}
        </TableCell>
        <TableCell>
          <div className="flex justify-end gap-1">
            {!inactive && !isSubcontractor(user) && <Button variant="ghost" size="sm" onClick={() => setLeaveUser(user)} aria-label={`Manage leave for ${workerName(user)}`} data-testid={`button-user-leave-${user.id}`}>Leave</Button>}
            {user.coreInactive ? <span className="text-xs text-muted-foreground">Restore in ProTech OS Users first</span> : inactive ? (
              <Button
                variant="ghost"
                size="sm"
                className="gap-1"
                onClick={() => reactivateMutation.mutate(user.id)}
                disabled={reactivateMutation.isPending}
                data-testid={`button-reactivate-user-${user.id}`}
              >
                <RotateCcw className="h-3 w-3" />
                Reactivate
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleOpenDialog(user)}
                  aria-label={`Edit ${workerName(user)}`}
                  data-testid={`button-edit-user-${user.id}`}
                >
                  <EditIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setDeactivateUser(user)}
                  aria-label={`Archive ${workerName(user)}`}
                  tone="destructive" className="hover:text-destructive"
                  data-testid={`button-delete-user-${user.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
        </TableCell>
      </TableRow>
    );
  };

  const UserCard = ({ user, index }: { user: User & { coreInactive?: boolean }; index: number }) => {
    const inactive = user.isActive === false;
    return (
      <div key={user.id} data-alpha-index={index} className={cn("border-b border-line px-3 py-2.5 last:border-b-0", inactive && "opacity-50")} data-testid={`card-user-${user.id}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="h-8 w-8 rounded-full bg-surface-sunk flex items-center justify-center text-[13px] font-medium flex-shrink-0">
              {workerName(user).charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] font-medium leading-5 [overflow-wrap:anywhere]">
                {workerName(user)}
                {!isSubcontractor(user) && (user as WorkerIdentity).loginEnabled === false && <Badge variant="secondary">Sign-in disabled</Badge>}
                {inactive && <Badge variant="secondary">Archived</Badge>}
              </div>
              <div className="text-[12px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">{isSubcontractor(user) ? "Subcontractor · No sign-in" : `Employee · ${user.username || user.email || "No username"}`}</div>
              {(user as WorkerIdentity).vendorCompany && <div className="text-xs text-muted-foreground">{(user as WorkerIdentity).vendorCompany}</div>}
            </div>
          </div>
          <Badge
            variant="secondary"
            className={cn(
              "capitalize flex-shrink-0",
              user.role === "admin" && "bg-primary/15 text-primary",
              user.role === "manager" && "bg-amber-500/15 text-amber-700 dark:text-amber-400",
              user.role === "project_manager" && "bg-green-500/15 text-green-700 dark:text-green-400"
            )}
          >
            {isSubcontractor(user) ? "Tracking only" : roleLabel(user.role)}
          </Badge>
        </div>
        {!isSubcontractor(user) && (user.role === "technician" || user.role === "manager") && !inactive && (
          <>
            <div className="flex min-h-11 items-center justify-between mt-2 border-t border-line">
              <div className="flex items-center gap-2 text-[13px]">
                <BellRing className={cn("h-3.5 w-3.5", user.followUpReminders ? "text-primary" : "text-muted-foreground/40")} />
                <span className="text-muted-foreground">Follow-up Reminders</span>
              </div>
              <Switch
                checked={!!user.followUpReminders}
                onCheckedChange={(checked) =>
                  toggleRemindersMutation.mutate({ id: user.id, enabled: checked })
                }
                aria-label={`Follow-up reminders for ${workerName(user)}`} data-testid={`switch-follow-up-reminders-mobile-${user.id}`}
              />
            </div>
            <div className="flex min-h-11 items-center justify-between border-t border-line">
              <div className="flex items-center gap-2 text-[13px]">
                <BellOff className={cn(
                  "h-3.5 w-3.5",
                  user.remindersMutedUntil && new Date(user.remindersMutedUntil) > new Date()
                    ? "text-destructive"
                    : "text-muted-foreground/40"
                )} />
                <span className="text-muted-foreground">Day Off (mute today)</span>
              </div>
              <Switch
                checked={!!(user.remindersMutedUntil && new Date(user.remindersMutedUntil) > new Date())}
                onCheckedChange={(checked) =>
                  toggleMuteMutation.mutate({ id: user.id, muted: checked })
                }
                aria-label={`Mute reminders today for ${workerName(user)}`} data-testid={`switch-mute-reminders-mobile-${user.id}`}
              />
            </div>
          </>
        )}
        <div className="mt-1 flex flex-wrap justify-end gap-2 border-t border-line pt-2 [&_button]:min-h-10 [&_svg]:size-3.5">
          {!inactive && !isSubcontractor(user) && <Button variant="outline" size="sm" onClick={() => setLeaveUser(user)} data-testid={`button-user-leave-mobile-${user.id}`}>Leave</Button>}
          {user.coreInactive ? <span className="text-xs text-muted-foreground">Restore in ProTech OS Users first</span> : inactive ? (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => reactivateMutation.mutate(user.id)}
              disabled={reactivateMutation.isPending}
              data-testid={`button-reactivate-user-mobile-${user.id}`}
            >
              <RotateCcw className="h-4 w-4" />
              Reactivate
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => handleOpenDialog(user)}
                data-testid={`button-edit-user-mobile-${user.id}`}
              >
                <EditIcon />
                Edit
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label={`More actions for ${workerName(user)}`}>More</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem tone="destructive" className="min-h-11" onSelect={() => setDeactivateUser(user)}
                    data-testid={`button-delete-user-mobile-${user.id}`}>
                    Archive {workerName(user)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="px-4 pt-3 md:p-6 space-y-3 md:space-y-4">
      <div className="flex items-end justify-between gap-x-4 gap-y-2 flex-wrap">
        <div className="w-full sm:w-auto">
          <PageHeader title="Users" />
          <p className="text-muted-foreground text-sm mt-1">
            Manage employees and tracking-only subcontractors
          </p>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setSubcontractorDialog({ worker: null })} data-testid="button-add-subcontractor"><Plus />Add Subcontractor</Button>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <PageTools search={
            <div className="relative min-w-[10rem] flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute z-10 left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                aria-label="Search users" placeholder="Search users…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                leadingIconInset
                data-testid="input-search-users"
              />
            </div>
          } action={
            <DialogTrigger asChild>
              <Button size="sm" className="gap-1.5" onClick={() => handleOpenDialog()} data-testid="button-add-user">
                <Plus />
                <span>Add User</span>
              </Button>
            </DialogTrigger>
          } />
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editingUser ? "Edit User" : "Add New User"}</DialogTitle>
            </DialogHeader>
            {!editingUser ? (
              // ProTech OS: people sign in with ProTech OS (D-07); employees are added there and appear here
              // once their role can open Timeclock. Subcontractors are still added on this page.
              <div className="space-y-4" data-testid="panel-add-user-protech">
                <p className="text-sm text-muted-foreground">
                  Employees are added in ProTech OS under Settings → People and access → Users.
                  They appear here as soon as their ProTech OS role can open Timeclock, ready for their rate, reminders and leave.
                </p>
                <p className="text-sm text-muted-foreground">Use Add Subcontractor for tracking-only workers.</p>
                {osAdmin ? <Button asChild className="w-full"><a href="/admin/users">Manage employees in Users</a></Button>
                  : <p className="text-sm">Ask a ProTech OS administrator to add employees.</p>}
                <Button type="button" variant="outline" className="w-full" onClick={() => setDialogOpen(false)}>Close</Button>
              </div>
            ) : (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
                <FormField
                  control={form.control}
                  name="username"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Username <span className="text-destructive">*</span></FormLabel>
                      <FormControl>
                        <Input
                          placeholder="e.g., john.doe"
                          {...field}
                          disabled={!!editingUser}
                          data-testid="input-username"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="displayName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Display Name</FormLabel>
                      <FormControl>
                        <Input placeholder="e.g., John Doe" {...field} data-testid="input-display-name" />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <p className="text-xs text-muted-foreground" data-testid="text-password-protech">
                  Sign-in and passwords are managed in ProTech OS (Settings → People and access → Users).
                </p>
                <FormField
                  control={form.control}
                  name="role"
                  render={({ field }) => (
                    <FormItem data-testid={editingUser ? "field-user-role-edit" : "field-user-role-create"}>
                      <FormLabel>Role</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-user-role">
                            <SelectValue placeholder="Select role" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="technician">Technician</SelectItem>
                          <SelectItem value="manager">Manager</SelectItem>
                          <SelectItem
                            value="project_manager"
                            data-testid={editingUser ? "option-role-project-manager-edit" : "option-role-project-manager-create"}
                          >
                            Project Manager
                          </SelectItem>
                          <SelectItem value="admin">Admin</SelectItem>
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        Anyone whose ProTech OS role has Timeclock manage access works here as Admin.
                      </p>
                    </FormItem>
                  )}
                />
                {editingUser && <div className="flex items-center justify-between gap-3"><FormLabel htmlFor="employee-login">Employee sign-in enabled</FormLabel><Switch id="employee-login" checked={loginEnabled} onCheckedChange={setLoginEnabled} data-testid="switch-employee-login" /></div>}
                <div className="flex gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1"
                    onClick={() => setDialogOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    className="flex-1"
                    disabled={createMutation.isPending || updateMutation.isPending}
                    data-testid="button-save-user"
                  >
                    {(createMutation.isPending || updateMutation.isPending) ? "Saving..." : "Save"}
                  </Button>
                </div>
              </form>
            </Form>
            )}
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Select value={workerType} onValueChange={setWorkerType}><SelectTrigger aria-label="Worker type" className="w-full sm:w-48" data-testid="select-worker-type"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All worker types</SelectItem><SelectItem value="employee">Employees</SelectItem><SelectItem value="subcontractor">Subcontractors</SelectItem></SelectContent></Select>
        <div className="flex w-full items-center gap-1.5 text-sm text-muted-foreground flex-wrap">
          <span className="text-[13px] sm:hidden">{activeUsers.length} active · {countLabel(subcontractorCount, "subcontractor")}</span>
          <div className="hidden flex-wrap gap-1.5 sm:flex">
            <Badge variant="secondary">{countLabel(technicianCount, "Technician")}</Badge>
            <Badge variant="secondary">{countLabel(subcontractorCount, "Subcontractor")}</Badge>
            <Badge variant="secondary">{countLabel(managerCount, "Manager")}</Badge>
            <Badge variant="secondary" className="bg-green-500/15 text-green-700 dark:text-green-400">{countLabel(projectManagerCount, "Project Manager")}</Badge>
            <Badge variant="secondary" className="bg-primary/15 text-primary">{countLabel(adminCount, "Admin")}</Badge>
          </div>
          {inactiveUsers.length > 0 && (
            <Button type="button" variant="link" size="inline" aria-expanded={showInactive}
              onClick={() => setShowInactive(v => !v)}>
              {showInactive ? "Hide" : "Show"} {inactiveUsers.length} archived
            </Button>
          )}
        </div>
      </div>

      {isLoading ? (
        <Skeleton className="h-96" />
      ) : isError ? (
        <Card><CardContent className="py-8 text-center"><p className="text-destructive mb-3" role="alert">Could not load workers.</p><Button variant="outline" onClick={() => refetch()}>Retry</Button></CardContent></Card>
      ) : displayedUsers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Users className="h-8 w-8 text-muted-foreground/50 mb-3" />
            <h3 className="text-lg font-medium mb-1">No users found</h3>
            <p className="text-muted-foreground text-sm text-center">
              {search ? "Try adjusting your search" : "Add your first user to get started"}
            </p>
          </CardContent>
        </Card>
      ) : (
        <AlphabetIndex names={displayedUsers.map(user => workerName(user))}>
          {/* Desktop Table */}
          <Card className="overflow-hidden hidden md:block">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="font-semibold">User</TableHead>
                  <TableHead className="font-semibold">Sign-in</TableHead>
                  <TableHead className="font-semibold w-24">Role</TableHead>
                  <TableHead className="font-semibold w-36 text-center">Follow-up Reminders</TableHead>
                  <TableHead className="font-semibold w-28 text-center">Day Off</TableHead>
                  <TableHead className="font-semibold w-28 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedUsers.map((user, i) => <UserRow key={user.id} index={i} user={user} />)}
              </TableBody>
            </Table>
          </Card>

          {/* Mobile Cards */}
          <div className="md:hidden overflow-hidden rounded-xl border border-line bg-surface">
            {displayedUsers.map((user, i) => <UserCard key={user.id} index={i} user={user} />)}
          </div>
        </AlphabetIndex>
      )}

      {/* Deactivate Confirmation Dialog */}
      <Dialog open={!!leaveUser} onOpenChange={open => { if (!open) setLeaveUser(null); }}>
        <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] max-w-2xl max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader><DialogTitle>Leave · {workerName(leaveUser)}</DialogTitle></DialogHeader>
          {leaveUser && <AdminPtoSettings key={leaveUser.id} userId={leaveUser.id} />}
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!deactivateUser} onOpenChange={(open) => !open && setDeactivateUser(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive Worker</AlertDialogTitle>
            <AlertDialogDescription>
              {workerName(deactivateUser)} will be removed from active worker lists.
              Their time history is preserved and will still appear in project reports.
              You can reactivate them at any time. {isSubcontractor(deactivateUser) ? "Reactivation keeps this subcontractor tracking-only, without sign-in or payroll access." : "Employee sign-in is disabled while archived."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deactivateUser && deactivateMutation.mutate(deactivateUser.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deactivateMutation.isPending}
              data-testid="button-confirm-delete-user"
            >
              {deactivateMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Archiving...
                </>
              ) : (
                "Archive"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {subcontractorDialog && <SubcontractorDialog worker={subcontractorDialog.worker} onClose={() => setSubcontractorDialog(null)} />}
    </div>
  );
}
