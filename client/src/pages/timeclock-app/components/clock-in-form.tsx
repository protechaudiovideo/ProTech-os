import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Building2, Laptop, HardHat, Wrench, Car, Users, MapPin, Loader2, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/pages/timeclock-app/lib/utils";
import { reverseGeocode } from "@/pages/timeclock-app/lib/geocoding";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { ProjectSelector } from "@/pages/timeclock-app/components/project-selector";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { clockInSchema, insertProjectSchema, type ClockInInput, type Project, type InsertProject, LOCATION_TYPES, type LocationType } from "@shared/schema/timeclock";
import { z } from "zod";
import { requestGpsFix, type GpsStatus } from "@/pages/timeclock-app/lib/gps";
import { locationOptionsIn, CLOCK_IN_ORDER } from "@/pages/timeclock-app/lib/location-options";
import { LocationChoice, LocationChoices } from "@/pages/timeclock-app/components/location-choices";

interface ClockInFormProps {
  projects: Project[];
  onClockIn: (data: ClockInInput) => void;
  isLoading?: boolean;
  /** Shown at the right of the card's bottom row (the Time Change menu). */
  footerAction?: React.ReactNode;
  userRole?: string | null;
  onOpenLeave?: () => void;
}

const locationOptions = locationOptionsIn(CLOCK_IN_ORDER);


const projectFormSchema = insertProjectSchema.pick({ clientName: true, address: true }).extend({
  clientName: z.string().min(1, "Client name is required"),
});

export function ClockInForm({ projects, onClockIn, isLoading, footerAction, userRole, onOpenLeave }: ClockInFormProps) {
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
              className="px-2"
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
              className="px-2"
            >
              Retry
            </Button>
          </div>
        );
      default:
        return null;
    }
  };

  // D-47 clean-up: one flat surface (no card-in-card), small section labels, the segmented location choices, the
  // job list, a notes row, one Clock In button, the GPS note in small muted text, then PTO / Sick and Time Change.
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card" data-testid="card-clock-in">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-3">
            <FormField
              control={form.control}
              name="locationType"
              render={({ field }) => (
                <FormItem className="space-y-0">
                  <FormLabel className="mb-1.5 block text-[12px] font-medium leading-4 text-ink-muted">
                    Location Type <span className="text-destructive">*</span>
                  </FormLabel>
                  <LocationChoices label="Location type">
                    {locationOptions.filter(option => !remoteOnly || option.type === "remote").map((option) => (
                      <LocationChoice
                        key={option.type}
                        icon={option.icon}
                        label={option.label}
                        selected={field.value === option.type}
                        onClick={() => {
                          field.onChange(option.type);
                          if (option.type !== "on-site" && option.type !== "service-call" && option.type !== "consultation") {
                            form.setValue("projectId", undefined);
                          }
                        }}
                        data-testid={`button-location-${option.type}`}
                      />
                    ))}
                  </LocationChoices>
                  <FormMessage className="mt-1" />
                </FormItem>
              )}
            />

            {isJobType && (
              <FormField
                control={form.control}
                name="projectId"
                render={({ field }) => (
                  <FormItem className="space-y-0">
                    <FormLabel className="mb-1.5 block text-[12px] font-medium leading-4 text-ink-muted">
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
                    <FormMessage className="mt-1" />
                  </FormItem>
                )}
              />
            )}

            <div>
              <label className="flex min-h-9 w-fit cursor-pointer items-center gap-2 text-[14px] text-ink">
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
                  <FormItem className="space-y-1">
                    <FormLabel className="sr-only">Notes (optional)</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="Add any notes about this shift..."
                        id="clock-in-notes"
                        aria-label="Notes (optional)"
                        rows={2}
                        className="min-h-14 resize-none"
                        {...field}
                        data-testid="input-notes"
                      />
                    </FormControl>
                  </FormItem>
                )}
              />}
            </div>

            <div className="space-y-1.5">
              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={isLoading || (!remoteOnly && !selectedType) || (requiresProject && !selectedProjectId)}
                data-testid="button-clock-in"
              >
                {isLoading ? "Clocking In…" : !remoteOnly && !selectedType ? "Choose a location to clock in" : requiresProject && !selectedProjectId ? "Choose a project to clock in" : "Clock In"}
              </Button>

              {gpsStatus === "success" && gpsCoords && (
                <p className="flex max-w-full items-start justify-center gap-1 text-center text-[12px] leading-4 text-ink-muted">
                  <MapPin className="mt-px h-3 w-3 shrink-0 text-ok" />
                  {addressLoading ? (
                    "Looking up address..."
                  ) : resolvedAddress ? (
                    <span className="min-w-0 break-words" title={resolvedAddress}>
                      {resolvedAddress}
                    </span>
                  ) : (
                    `${gpsCoords.latitude.toFixed(4)}, ${gpsCoords.longitude.toFixed(4)}`
                  )}
                </p>
              )}
              {(gpsStatus === "denied" || gpsStatus === "error") && (
                <p className="flex items-start justify-center gap-1 text-center text-[12px] leading-4 text-ink-muted">
                  <MapPin className="mt-px h-3 w-3 shrink-0 text-warn" />
                  GPS unavailable · Time will be saved without coordinates.
                </p>
              )}
              {gpsStatus === "loading" && (
                <p className="flex items-center justify-center gap-1 text-center text-[12px] leading-4 text-ink-muted">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Waiting for GPS location...
                </p>
              )}
            </div>
          </form>
        </Form>

      {(onOpenLeave || footerAction) && (
        <div className="-mx-4 -mb-2 mt-3 flex items-center justify-between gap-2 border-t border-line px-2 pt-1.5">
          {/* ProTech OS (D-41): a leave request, not a location, so it is a secondary action, not a tile. */}
          {onOpenLeave ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onOpenLeave}
              className="gap-1.5 px-2 text-brand [&_svg]:size-3.5"
              data-testid="button-location-leave"
            >
              <CalendarPlus />
              PTO / Sick
            </Button>
          ) : <span />}
          {footerAction}
        </div>
      )}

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
    </div>
  );
}
