import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Building2, Laptop, HardHat, Wrench, Car, Users, MapPin, Loader2, CalendarPlus } from "lucide-react";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Input } from "@/pages/timeclock-app/components/ui/input";
import { Textarea } from "@/pages/timeclock-app/components/ui/textarea";
import { Checkbox } from "@/pages/timeclock-app/components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/pages/timeclock-app/components/ui/form";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/pages/timeclock-app/components/ui/dialog";
import { cn } from "@/pages/timeclock-app/lib/utils";
import { reverseGeocode } from "@/pages/timeclock-app/lib/geocoding";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { ProjectSelector } from "@/pages/timeclock-app/components/project-selector";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { clockInSchema, insertProjectSchema, type ClockInInput, type Project, type InsertProject, LOCATION_TYPES, type LocationType } from "@shared/schema/timeclock";
import { z } from "zod";
import { requestGpsFix, type GpsStatus } from "@/pages/timeclock-app/lib/gps";
import { locationOptionsIn, CLOCK_IN_ORDER } from "@/pages/timeclock-app/lib/location-options";

interface ClockInFormProps {
  projects: Project[];
  onClockIn: (data: ClockInInput) => void;
  isLoading?: boolean;
  headerAction?: React.ReactNode;
  userRole?: string | null;
  onOpenLeave?: () => void;
}

const locationOptions = locationOptionsIn(CLOCK_IN_ORDER);


const projectFormSchema = insertProjectSchema.pick({ clientName: true, address: true }).extend({
  clientName: z.string().min(1, "Client name is required"),
});

export function ClockInForm({ projects, onClockIn, isLoading, headerAction, userRole, onOpenLeave }: ClockInFormProps) {
  const remoteOnly = userRole === "manager";
  const { toast } = useToast();
  const [showNotes, setShowNotes] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>("idle");
  const [gpsCoords, setGpsCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);
  const [addressLoading, setAddressLoading] = useState(false);
  const [addProjectDialogOpen, setAddProjectDialogOpen] = useState(false);
  const [newlyCreatedProject, setNewlyCreatedProject] = useState<Project | undefined>();

  const projectForm = useForm<z.infer<typeof projectFormSchema>>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: {
      clientName: "",
      address: "",
    },
  });

  const createProjectMutation = useMutation({
    mutationFn: async (data: { clientName: string; address?: string }) => {
      const res = await apiRequest("POST", "/api/projects", { 
        name: data.clientName, 
        clientName: data.clientName,
        address: data.address || null,
        status: "active" 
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
      setAddProjectDialogOpen(false);
      projectForm.reset();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to create project", description: error.message, variant: "destructive" });
    },
  });

  const handleOpenAddProjectDialog = (search: string) => {
    projectForm.setValue("clientName", search);
    projectForm.setValue("address", resolvedAddress || "");
    setAddProjectDialogOpen(true);
  };

  const handleProjectSubmit = (data: z.infer<typeof projectFormSchema>) => {
    createProjectMutation.mutate({ clientName: data.clientName, address: data.address || undefined });
  };
  
  const form = useForm<ClockInInput>({
    resolver: zodResolver(clockInSchema),
    defaultValues: {
      locationType: remoteOnly ? "remote" : undefined,
      projectId: undefined,
      notes: "",
    },
  });

  useEffect(() => {
    if (remoteOnly) {
      form.setValue("locationType", "remote");
      form.setValue("projectId", undefined);
    }
  }, [remoteOnly, form]);

  const selectedType = form.watch("locationType");
  const isJobType = !remoteOnly && (selectedType === "on-site" || selectedType === "service-call" || selectedType === "consultation");
  // Company setting (default on, MNY-054): job clock-ins need a project so hours count toward the job's labor.
  const { data: projectSetting } = useQuery<{ requireProject: boolean }>({ queryKey: ["/api/settings/require-project"] });
  const requiresProject = isJobType && (projectSetting?.requireProject ?? true);
  const selectedProjectId = form.watch("projectId");

  const requestGpsLocation = () => requestGpsFix({
    setGpsStatus, setGpsError, setGpsCoords, setAddressLoading,
    onAddress: (address) => {
      setResolvedAddress(address);
    },
  });

  useEffect(() => {
    requestGpsLocation();
  }, []);

  const handleSubmit = (data: ClockInInput) => {
    if (requiresProject && !data.projectId) {
      form.setError("projectId", { message: "Please select a project" });
      return;
    }
    const payload = {
      ...data,
      locationType: remoteOnly ? "remote" as const : data.locationType,
      projectId: remoteOnly ? undefined : data.projectId,
      latitude: gpsCoords?.latitude,
      longitude: gpsCoords?.longitude,
      address: resolvedAddress || undefined,
    };
    onClockIn(payload);
  };

  const getGpsStatusDisplay = () => {
    switch (gpsStatus) {
      case "loading":
        return (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Getting location...</span>
          </div>
        );
      case "success":
        return (
          <div className="flex items-start gap-2 text-sm text-green-600 dark:text-green-500 max-w-full">
            <MapPin className="h-4 w-4 shrink-0 mt-0.5" />
            {addressLoading ? (
              <span>Getting address...</span>
            ) : resolvedAddress ? (
              <span className="break-words" title={resolvedAddress}>{resolvedAddress}</span>
            ) : (
              <span>Location captured</span>
            )}
          </div>
        );
      case "denied":
        return (
          <div className="flex items-center gap-2 text-sm text-amber-600 dark:text-amber-500">
            <MapPin className="h-4 w-4" />
            <span>Location access denied</span>
            <Button 
              type="button" 
              variant="ghost" 
              size="sm"
              onClick={requestGpsLocation}
              className="h-6 px-2 text-xs"
            >
              Retry
            </Button>
          </div>
        );
      case "error":
        return (
          <div className="flex items-center gap-2 text-sm text-amber-600 dark:text-amber-500">
            <MapPin className="h-4 w-4" />
            <span>{gpsError}</span>
            <Button 
              type="button" 
              variant="ghost" 
              size="sm"
              onClick={requestGpsLocation}
              className="h-6 px-2 text-xs"
            >
              Retry
            </Button>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <Card className="border-2" data-testid="card-clock-in">
      <CardHeader className="p-4 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl">
            Clock-In
          </CardTitle>
          {headerAction}
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-2">
            <FormField
              control={form.control}
              name="locationType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-base font-semibold">
                    Location Type <span className="text-destructive">*</span>
                  </FormLabel>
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
                            }
                          }}
                          className={cn(
                            "flex min-h-11 items-center justify-center gap-2 px-2 py-1 rounded-md border-2 transition-all text-center",
                            "hover-elevate active-elevate-2",
                            isSelected
                              ? "border-primary bg-primary/5"
                              : "border-border hover:border-muted-foreground/30"
                          )}
                          data-testid={`button-location-${option.type}`}
                          aria-pressed={isSelected}
                        >
                          <Icon className={cn(
                            "h-4 w-4",
                            isSelected ? "text-primary" : "text-muted-foreground"
                          )} />
                          <span className={cn(
                            "font-medium text-xs",
                            isSelected ? "text-primary" : "text-foreground"
                          )}>
                            {option.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {/* ProTech OS (D-41): a leave request, not a location, so it is a secondary link below the
                      location choices rather than a filled tile among them. */}
                  {onOpenLeave && (
                    <button
                      type="button"
                      onClick={onOpenLeave}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-1 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="button-location-leave"
                    >
                      <CalendarPlus className="h-4 w-4" />
                      PTO / Sick
                    </button>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {isJobType && (
              <FormField
                control={form.control}
                name="projectId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base font-semibold">
                      Select Project/Job {requiresProject && <span className="text-destructive">*</span>}
                    </FormLabel>
                    <ProjectSelector
                      projects={projects}
                      collapseOnSelect
                      value={field.value}
                      selectedProject={newlyCreatedProject?.id === field.value ? newlyCreatedProject : undefined}
                      onValueChange={(projectId) => {
                        field.onChange(projectId);
                        if (projectId !== newlyCreatedProject?.id) setNewlyCreatedProject(undefined);
                      }}
                      onAddProject={handleOpenAddProjectDialog}
                      testIdPrefix="button-project"
                      searchTestId="input-project-search"
                      addTestId="button-add-new-project"
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={showNotes}
                onCheckedChange={(checked) => {
                  setShowNotes(checked === true);
                  if (checked !== true) form.setValue("notes", "");
                }}
                aria-controls="clock-in-notes"
                data-testid="checkbox-add-notes"
              />
              Add notes
            </label>
            {showNotes && <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes (optional)</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Add any notes about this shift..."
                      id="clock-in-notes"
                      rows={2}
                      className="min-h-16 resize-none"
                      {...field}
                      data-testid="input-notes"
                    />
                  </FormControl>
                </FormItem>
              )}
            />}

            <Button
              type="submit"
              className="w-full h-12 text-base font-semibold"
              disabled={isLoading || (!remoteOnly && !selectedType) || (requiresProject && !selectedProjectId)}
              data-testid="button-clock-in"
            >
              {isLoading ? "Clocking In..." : "Clock In"}
            </Button>
            
            {gpsStatus === "success" && gpsCoords && (
              <div className="text-center text-xs text-green-600 dark:text-green-500 flex items-start justify-center gap-1 max-w-full flex-wrap">
                <MapPin className="h-3 w-3 shrink-0 mt-0.5" />
                {addressLoading ? (
                  "Looking up address..."
                ) : resolvedAddress ? (
                  <span className="break-words text-center" title={resolvedAddress}>
                    {resolvedAddress}
                  </span>
                ) : (
                  `${gpsCoords.latitude.toFixed(4)}, ${gpsCoords.longitude.toFixed(4)}`
                )}
              </div>
            )}
            {(gpsStatus === "denied" || gpsStatus === "error") && (
              <div className="text-center text-xs text-amber-600 dark:text-amber-500">
                GPS location not available - entry will be saved without coordinates
              </div>
            )}
            {gpsStatus === "loading" && (
              <div className="text-center text-xs text-muted-foreground">
                Waiting for GPS location...
              </div>
            )}
          </form>
        </Form>
      </CardContent>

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
                        data-testid="input-new-project-client-name" 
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
                        coords={gpsCoords}
                        data-testid="input-new-project-address"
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
                  data-testid="button-save-new-project"
                >
                  {createProjectMutation.isPending ? "Saving..." : "Save"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
