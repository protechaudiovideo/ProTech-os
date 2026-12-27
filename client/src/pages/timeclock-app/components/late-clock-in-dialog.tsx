import { WorkTypeField } from "./work-type-field";
import { withWorkType, type WorkType } from "@shared/timeclock/work-type";
import { Input } from '@/components/ui/input';
import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Building2, Laptop, HardHat, Wrench, Car, Users, Clock, MapPin, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/kit-styles";
import { Textarea } from "@/components/ui/textarea";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { cn } from "@/pages/timeclock-app/lib/utils";
import { reverseGeocode } from "@/pages/timeclock-app/lib/geocoding";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { ProjectSelector, selectedJob } from "@/pages/timeclock-app/components/project-selector";
import { LocationChoice, LocationChoices } from "@/pages/timeclock-app/components/location-choices";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { type Project, type LocationType } from "@shared/schema/timeclock";
import { z } from "zod";
import { requestGpsFix, type GpsStatus } from "@/pages/timeclock-app/lib/gps";
import { locationOptionsIn, LATE_CLOCK_IN_ORDER } from "@/pages/timeclock-app/lib/location-options";

interface LateClockInDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timeEntryId?: string;
  userRole?: string | null;
}

const locationOptions = locationOptionsIn(LATE_CLOCK_IN_ORDER);
// Keep the native date and time pickers over the compact formatted values.
const dateTimeSurface = cn(fieldClass, "kit-filter relative flex h-9 items-center justify-center px-2");

const requestFormSchema = z.object({
  locationType: z.enum(["warehouse", "remote", "on-site", "service-call", "consultation", "drive"]),
  projectId: z.string().optional(),
  notes: z.string().optional(),
  address: z.string().optional(),
  requestedTime: z.string().min(1, "Please select a time"),
  requestedDate: z.string().min(1, "Please select a date"),
});

type RequestFormInput = z.infer<typeof requestFormSchema>;

export function LateClockInDialog({ open, onOpenChange, timeEntryId, userRole }: LateClockInDialogProps) {
  const [category, setCategory] = useState<WorkType | null>(null);
  const remoteOnly = userRole === "manager";
  const { toast } = useToast();
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>("idle");
  const [gpsCoords, setGpsCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);
  const [addressLoading, setAddressLoading] = useState(false);

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const now = new Date();
  const defaultDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const defaultTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  const form = useForm<RequestFormInput>({
    resolver: zodResolver(requestFormSchema),
    defaultValues: {
      locationType: remoteOnly ? "remote" : undefined,
      projectId: undefined,
      notes: "",
      requestedDate: defaultDate,
      requestedTime: defaultTime,
    },
  });

  const selectedType = form.watch("locationType");
  const requiresProject = !remoteOnly && (selectedType === "on-site" || selectedType === "service-call" || selectedType === "consultation");
  const selectedProject = selectedJob(projects, form.watch("projectId"));

  const requestGpsLocation = () => requestGpsFix({
    setGpsStatus, setGpsError, setGpsCoords, setAddressLoading,
    onAddress: (address) => {
      setResolvedAddress(address);
      if (!form.getValues("address")) {
        form.setValue("address", address);
      }
    },
  });

  useEffect(() => {
    if (open) {
      requestGpsLocation();
      setCategory(null);
      form.reset({
        locationType: remoteOnly ? "remote" : undefined,
        projectId: undefined,
        notes: "",
        address: "",
        requestedDate: defaultDate,
        requestedTime: defaultTime,
      });
    }
  }, [open, userRole]);

  const submitRequestMutation = useMutation({
    mutationFn: async (data: RequestFormInput) => {
      const requestedClockInTime = new Date(`${data.requestedDate}T${data.requestedTime}`);
      const res = await apiRequest("POST", "/api/clock-in-requests", {
        requestedClockInTime: requestedClockInTime.toISOString(),
        locationType: remoteOnly ? "remote" : data.locationType,
        projectId: data.projectId || null,
        notes: data.projectId && category ? withWorkType(data.notes, category) : data.notes || null,
        latitude: gpsCoords?.latitude || null,
        longitude: gpsCoords?.longitude || null,
        address: userRole === "admin" ? data.address || resolvedAddress || null
          : requiresProject ? selectedProject?.address || null : resolvedAddress || null,
        timeEntryId: timeEntryId || null,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to submit request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/clock-in-requests/pending"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      toast({
        title: userRole === "admin" ? "Clock-in time updated" : "Request submitted",
        description: userRole === "admin" ? "The clock-in time has been applied immediately." : "Your clock-in request has been sent to your manager for approval.",
      });
      onOpenChange(false);
    },
    onError: (error: Error) => {
      toast({
        title: "Request failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleSubmit = (data: RequestFormInput) => {
    if ((requiresProject || data.projectId) && !selectedProject) {
      form.setError("projectId", { message: "Please select a project" });
      return;
    }
    submitRequestMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="tc-datetime-fields w-[calc(100%-2rem)] min-w-0 max-w-md max-h-[85dvh] overflow-y-auto p-4 sm:p-6 [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock className="h-4 w-4" />
            {timeEntryId ? "Adjust Clock-In Time" : "Request Late Clock-In"}
          </DialogTitle>
          <DialogDescription>
            {timeEntryId
              ? "Submit a request to change your clock-in time. Your manager will be notified and must approve the change."
              : "Submit a request for an earlier clock-in time. Your manager will be notified and must approve before the entry is recorded."}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="min-w-0 space-y-3 [&>*]:min-w-0">
            <div>
              <div className="grid grid-cols-2 gap-2">
                <FormField
                  control={form.control}
                  name="requestedDate"
                  render={({ field }) => (
                    <FormItem className="gap-y-0">
                      <FormLabel className="sr-only">Date</FormLabel>
                      <div className={dateTimeSurface}>
                        <span aria-hidden className="font-medium text-foreground">
                          {field.value ? new Date(field.value + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Select Date"}
                        </span>
                        <FormControl>
                          <Input
                            type="date"
                            {...field}
                            max={defaultDate}
                            variant="picker-overlay"
                            data-testid="input-request-date"
                          />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="requestedTime"
                  render={({ field }) => (
                    <FormItem className="gap-y-0">
                      <FormLabel className="sr-only">Time</FormLabel>
                      <div className={dateTimeSurface}>
                        <span aria-hidden className="font-medium text-foreground">
                          {field.value ? (() => { const [h, m] = field.value.split(":"); const hr = parseInt(h); return `${hr === 0 ? 12 : hr > 12 ? hr - 12 : hr}:${m} ${hr >= 12 ? "PM" : "AM"}`; })() : "Select Time"}
                        </span>
                        <FormControl>
                          <Input
                            type="time"
                            {...field}
                            variant="picker-overlay"
                            data-testid="input-request-time"
                          />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </div>

            <FormField
              control={form.control}
              name="locationType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="font-semibold">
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
                          if (field.value === option.type) return;
                          setCategory(null);
                          field.onChange(option.type);
                          if (field.value === "remote" ||
                              !["on-site", "service-call", "consultation"].includes(option.type)) {
                            form.setValue("projectId", undefined);
                            form.setValue("address", "");
                          }
                        }}
                        data-testid={`button-request-location-${option.type}`}
                      />
                    ))}
                  </LocationChoices>
                  <FormMessage />
                </FormItem>
              )}
            />

            {(requiresProject || (!timeEntryId && selectedType === "remote")) && (
              <FormField
                control={form.control}
                name="projectId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="font-semibold">
                      {requiresProject ? <>Select Project/Job <span className="text-destructive">*</span></> : "Project (optional)"}
                    </FormLabel>
                    <ProjectSelector
                      projects={projects}
                      value={field.value}
                      onValueChange={(projectId, project) => {
                        if (projectId !== field.value) setCategory(null);
                        field.onChange(projectId || undefined);
                        if (requiresProject) form.setValue("address", project?.address || "");
                      }}
                      compact={!requiresProject}
                      placeholder="No project"
                      allowClear={!requiresProject}
                      resetKey={open}
                      testIdPrefix="button-request-project"
                      searchTestId="input-request-project-search"
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {!timeEntryId && selectedProject && (
              <WorkTypeField id="request-work-type" value={category} onChange={setCategory} />
            )}

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Reason/Notes (optional)</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Explain why you need this earlier time..."
                      className="resize-none"
                      rows={2}
                      {...field}
                      data-testid="input-request-notes"
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            {userRole === "admin" && (
              <FormField
                control={form.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5" />
                      Address (optional)
                    </FormLabel>
                    <FormControl>
                      <AddressAutocomplete
                        value={field.value || ""}
                        onChange={field.onChange}
                        placeholder={addressLoading ? "Detecting location..." : "Enter address or leave blank for GPS"}
                        coords={gpsCoords}
                        data-testid="input-request-address"
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            )}

            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                inset="compact" className="min-w-0 flex-1"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                inset="compact" className="min-w-0 flex-1"
                disabled={submitRequestMutation.isPending || (!remoteOnly && !selectedType) || (requiresProject && !selectedProject)}
                data-testid="button-submit-request"
              >
                {submitRequestMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    Submitting...
                  </>
                ) : (
                  "Submit Request"
                )}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
