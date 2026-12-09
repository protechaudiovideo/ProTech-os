import { useForm } from "react-hook-form";
import type { Resolver } from "react-hook-form";
import { workerLabel, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Building2, Laptop, HardHat, Wrench, Car, Users, Plus } from "lucide-react";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/pages/timeclock-app/components/ui/dialog";
import { Input } from "@/pages/timeclock-app/components/ui/input";
import { Textarea } from "@/pages/timeclock-app/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/pages/timeclock-app/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/pages/timeclock-app/components/ui/form";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { ProjectSelector } from "@/pages/timeclock-app/components/project-selector";
import { cn } from "@/pages/timeclock-app/lib/utils";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { manualEntrySchema, insertProjectSchema, type ManualEntryInput, type Project, type LocationType, type User } from "@shared/schema/timeclock";
import { z } from "zod";
import { useEffect, useState } from "react";
import { easternToday } from "@/pages/timeclock-app/hooks/use-pto";
import { locationOptionsIn, MANUAL_ENTRY_ORDER } from "@/pages/timeclock-app/lib/location-options";

const projectFormSchema = insertProjectSchema.pick({ clientName: true, address: true }).extend({
  clientName: z.string().min(1, "Client name is required"),
});

interface ManualEntryDialogProps {
  projects: Project[];
  onSubmit: (data: ManualEntryInput) => void;
  isLoading?: boolean;
  users?: (Pick<User, "id" | "username" | "displayName" | "role"> & WorkerIdentity)[];
  triggerButton?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  userRole?: string | null;
}

const locationOptions = locationOptionsIn(MANUAL_ENTRY_ORDER);

export function ManualEntryDialog({ projects, onSubmit, isLoading, users, triggerButton, open: controlledOpen, onOpenChange: controlledOnOpenChange, userRole }: ManualEntryDialogProps) {
  const remoteOnly = userRole === "manager" && !users;
  const { toast } = useToast();
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? (controlledOnOpenChange || (() => {})) : setInternalOpen;
  const [addProjectDialogOpen, setAddProjectDialogOpen] = useState(false);
  const [newlyCreatedProject, setNewlyCreatedProject] = useState<Project | undefined>();

  const projectForm = useForm<z.infer<typeof projectFormSchema>>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: { clientName: "", address: "" },
  });

  const createProjectMutation = useMutation({
    mutationFn: async (data: { clientName: string; address?: string }) => {
      const res = await apiRequest("POST", "/api/projects", {
        name: data.clientName,
        clientName: data.clientName,
        address: data.address || null,
        status: "active",
      });
      return await res.json() as Project;
    },
    onSuccess: (newProject: Project) => {
      queryClient.setQueryData<Project[]>(["/api/projects"], (current = []) =>
        current.some((project) => project.id === newProject.id) ? current : [...current, newProject]
      );
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({ title: "Project created!", description: `"${newProject.clientName || newProject.name}" has been added` });
      form.setValue("projectId", newProject.id);
      setNewlyCreatedProject(newProject);
      if (newProject.address) {
        form.setValue("address", newProject.address);
      }
      setAddProjectDialogOpen(false);
      projectForm.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to create project", description: error.message, variant: "destructive" });
    },
  });

  const handleOpenAddProjectDialog = (search: string) => {
    projectForm.setValue("clientName", search);
    projectForm.setValue("address", form.getValues("address") || "");
    setAddProjectDialogOpen(true);
  };

  const handleProjectSubmit = (data: z.infer<typeof projectFormSchema>) => {
    createProjectMutation.mutate({ clientName: data.clientName, address: data.address || undefined });
  };
  
  // ProTech OS: today's Eastern date (the app used the UTC date, so after ~7–8 PM it showed tomorrow; audit A-TCK-22).
  const today = easternToday();
  
  const form = useForm<ManualEntryInput>({
    resolver: zodResolver(manualEntrySchema) as unknown as Resolver<ManualEntryInput>, // zod 4 input/output types
    defaultValues: {
      date: today,
      startTime: "09:00",
      endTime: "17:00",
      locationType: remoteOnly ? "remote" : undefined,
      projectId: undefined,
      breakMinutes: 0,
      notes: "",
      userId: undefined,
      address: "",
    },
  });

  useEffect(() => {
    if (remoteOnly) {
      form.setValue("locationType", "remote");
      form.setValue("projectId", undefined);
    }
  }, [remoteOnly, form]);

  const selectedType = form.watch("locationType");
  const requiresProject = !remoteOnly && (selectedType === "on-site" || selectedType === "service-call" || selectedType === "consultation");
  const showProjectField = !remoteOnly && !!selectedType;

  const handleSubmit = (data: ManualEntryInput) => {
    if (users && !data.userId) {
      form.setError("userId", { message: "Please select a worker" });
      return;
    }
    if (requiresProject && !data.projectId) {
      form.setError("projectId", { message: "Please select a project" });
      return;
    }
    onSubmit(remoteOnly ? { ...data, locationType: "remote", projectId: undefined } : data);
    setOpen(false);
    form.reset({
      date: today,
      startTime: "09:00",
      endTime: "17:00",
      locationType: remoteOnly ? "remote" : undefined,
      projectId: undefined,
      breakMinutes: 0,
      notes: "",
      userId: undefined,
      address: "",
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!isControlled && (
        <DialogTrigger asChild>
          {triggerButton || (
            <Button variant="outline" className="gap-2" data-testid="button-manual-entry">
              <Plus className="h-4 w-4" />
              Manual Entry
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Add Manual Time Entry</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="min-w-0 w-full space-y-4 [&_*]:min-w-0 [&_input]:max-w-full [&_input[type=date]]:appearance-none [&_input[type=time]]:appearance-none [&_input::-webkit-date-and-time-value]:text-left">
            {users && (
              <FormField
                control={form.control}
                name="userId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Worker <span className="text-destructive">*</span></FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full min-w-0 [&>span]:truncate" data-testid="select-manual-user">
                          <SelectValue placeholder="Select worker..." />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {users.map((u) => (
                          <SelectItem key={u.id} value={u.id} data-testid={`select-manual-user-${u.id}`}>
                            {workerLabel(u)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            <FormField
              control={form.control}
              name="date"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Date <span className="text-destructive">*</span></FormLabel>
                  <FormControl>
                    <Input type="date" {...field} data-testid="input-manual-date" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="startTime"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start Time <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input type="time" {...field} data-testid="input-manual-start" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="endTime"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>End Time <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input type="time" {...field} data-testid="input-manual-end" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="locationType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Location Type <span className="text-destructive">*</span></FormLabel>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    {locationOptions.filter(option => !remoteOnly || option.type === "remote").map((option) => {
                      const Icon = option.icon;
                      const isSelected = field.value === option.type;
                      return (
                        <button
                          key={option.type}
                          type="button"
                          onClick={() => {
                            field.onChange(option.type);
                            if (option.type !== "on-site" && option.type !== "service-call" && option.type !== "consultation") {
                              form.setValue("projectId", undefined);
                               form.setValue("address", "");
                            }
                          }}
                          className={cn(
                            "flex min-w-0 items-center gap-2 p-2 sm:p-3 rounded-md border-2 transition-all text-left",
                            "hover-elevate active-elevate-2",
                            isSelected
                              ? "border-primary bg-primary/5"
                              : "border-border"
                          )}
                          data-testid={`button-manual-location-${option.type}`}
                        >
                          <Icon className={cn(
                            "h-4 w-4 shrink-0",
                            isSelected ? "text-primary" : "text-muted-foreground"
                          )} />
                          <span className={cn(
                            "font-medium text-sm",
                            isSelected ? "text-primary" : "text-foreground"
                          )}>
                            {option.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            {showProjectField && (
              <FormField
                control={form.control}
                name="projectId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Project/Job {requiresProject && <span className="text-destructive">*</span>}</FormLabel>
                    <ProjectSelector
                      projects={projects}
                      value={field.value}
                      selectedProject={newlyCreatedProject?.id === field.value ? newlyCreatedProject : undefined}
                      onValueChange={(projectId, project) => {
                        field.onChange(projectId || undefined);
                        form.setValue("address", project?.address || "");
                        if (projectId !== newlyCreatedProject?.id) setNewlyCreatedProject(undefined);
                      }}
                      onAddProject={handleOpenAddProjectDialog}
                      allowClear={!requiresProject}
                      resetKey={`${open}-${selectedType || ""}`}
                      testIdPrefix="button-manual-project"
                      searchTestId="input-manual-project-search"
                      addTestId="button-manual-add-new-project"
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {showProjectField && (
              <FormField
                control={form.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Address</FormLabel>
                    <FormControl>
                      <AddressAutocomplete
                        value={field.value || ""}
                        onChange={field.onChange}
                        placeholder="Enter job site address..."
                        data-testid="input-manual-address"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name="breakMinutes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Break (minutes)</FormLabel>
                  <FormControl>
                    <Input 
                      type="number" 
                      min="0"
                      {...field}
                      onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                      data-testid="input-manual-break"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes (optional)</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Add any notes..."
                      className="resize-none"
                      {...field}
                      data-testid="input-manual-notes"
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <div className="flex gap-3 pt-2">
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button 
                type="submit" 
                className="flex-1"
                disabled={isLoading || (users !== undefined && users.length === 0) || (!remoteOnly && !selectedType)}
                data-testid="button-manual-submit"
              >
                {isLoading ? "Saving..." : "Save Entry"}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>

      <Dialog open={addProjectDialogOpen} onOpenChange={setAddProjectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New Project</DialogTitle>
          </DialogHeader>
          <Form {...projectForm}>
            <form onSubmit={projectForm.handleSubmit(handleProjectSubmit)} className="space-y-4">
              <FormField
                control={projectForm.control}
                name="clientName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Client Name <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input
                        placeholder="e.g., Acme Corporation"
                        {...field}
                        value={field.value || ""}
                        data-testid="input-manual-new-project-client-name"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={projectForm.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Address</FormLabel>
                    <FormControl>
                      <AddressAutocomplete
                        value={field.value || ""}
                        onChange={field.onChange}
                        placeholder="Start typing an address..."
                        data-testid="input-manual-new-project-address"
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              <div className="flex gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1"
                  onClick={() => setAddProjectDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="flex-1"
                  disabled={createProjectMutation.isPending}
                  data-testid="button-manual-save-new-project"
                >
                  {createProjectMutation.isPending ? "Saving..." : "Save"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}
