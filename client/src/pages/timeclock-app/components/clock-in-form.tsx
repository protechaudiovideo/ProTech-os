import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { MapPin, Loader2, CalendarPlus } from "lucide-react";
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

  // The GPS note under Clock in: where this entry will be pinned, or why it will not be.
  const gpsNote = (() => {
    switch (gpsStatus) {
      case "loading":
        return (
          <p className="flex items-center justify-center gap-1.5 text-small text-ink-muted" data-testid="text-gps-status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Waiting for GPS location...
          </p>
        );
      case "success":
        return gpsCoords ? (
          <p className="flex max-w-full flex-wrap items-start justify-center gap-1.5 text-center text-small text-ok" data-testid="text-gps-status">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {addressLoading ? "Looking up address..." : resolvedAddress ? (
              <span className="break-words" title={resolvedAddress}>{resolvedAddress}</span>
            ) : `${gpsCoords.latitude.toFixed(4)}, ${gpsCoords.longitude.toFixed(4)}`}
          </p>
        ) : null;
      case "denied":
      case "error":
        return (
          <div className="flex flex-wrap items-center justify-center gap-x-2 text-center text-small text-warn" data-testid="text-gps-status">
            <span>{gpsStatus === "denied" ? "Location access denied" : gpsError}. The entry will be saved without GPS.</span>
            <Button type="button" variant="ghost" size="sm" onClick={requestGpsLocation} className="min-h-8 text-brand" data-testid="button-gps-retry">
              Retry
            </Button>
          </div>
        );
      default:
        return null;
    }
  })();

  const visibleOptions = locationOptions.filter(option => !remoteOnly || option.type === "remote");

  return (
    <section className="w-full min-w-0" data-testid="card-clock-in">
      {headerAction}
      <Form {...form}>
        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
          <FormField
            control={form.control}
            name="locationType"
            render={({ field }) => (
              <FormItem className="space-y-2">
                <FormLabel className="block px-1 text-small font-semibold text-ink-muted">
                  Where are you working? <span className="text-danger">*</span>
                </FormLabel>
                {/* Large choices, two to a row (D-45): the whole tile is the target, thumb-sized. */}
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Location type">
                  {visibleOptions.map((option) => {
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
                          "flex min-h-12 min-w-0 items-center gap-2.5 rounded-xl border px-3 text-left text-[15px] font-medium leading-[20px] transition-colors",
                          "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand",
                          isSelected
                            ? "border-brand bg-brand-soft text-brand-ink"
                            : "border-line bg-surface text-ink shadow-card hover:bg-surface-sunk/60",
                        )}
                        data-testid={`button-location-${option.type}`}
                        aria-pressed={isSelected}
                      >
                        <Icon className={cn("h-[18px] w-[18px] shrink-0", isSelected ? "text-brand-ink" : "text-ink-muted")} />
                        <span className="truncate">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
                {/* A leave request, not a location: a plain link under the choices. */}
                {onOpenLeave && (
                  <button
                    type="button"
                    onClick={onOpenLeave}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-[15px] font-medium text-brand focus-visible:outline-2 focus-visible:outline-brand"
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
                <FormItem className="space-y-2">
                  <FormLabel className="block px-1 text-small font-semibold text-ink-muted">
                    Job {requiresProject && <span className="text-danger">*</span>}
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

          <div className="space-y-2">
            <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2.5 px-1 text-[15px] font-medium text-ink">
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
                  <FormLabel className="sr-only">Notes (optional)</FormLabel>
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
          </div>

          <div className="space-y-2">
            <Button
              type="submit"
              size="lg"
              className="min-h-12 w-full text-[17px]"
              disabled={isLoading || (!remoteOnly && !selectedType) || (requiresProject && !selectedProjectId)}
              data-testid="button-clock-in"
            >
              {isLoading ? "Clocking in..." : "Clock in"}
            </Button>
            {gpsNote}
          </div>
        </form>
      </Form>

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
    </section>
  );
}
