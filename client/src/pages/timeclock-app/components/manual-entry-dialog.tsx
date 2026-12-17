import { useForm } from "react-hook-form";
import type { Resolver } from "react-hook-form";
import { workerLabel, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { ProjectSelector, selectedJob } from "@/pages/timeclock-app/components/project-selector";
import { LocationChoice, LocationChoices } from "@/pages/timeclock-app/components/location-choices";
import { manualEntrySchema, type ManualEntryInput, type Project, type User } from "@shared/schema/timeclock";
import { useEffect, useState } from "react";
import { easternToday } from "@/pages/timeclock-app/hooks/use-pto";
import { locationOptionsIn, CLOCK_IN_ORDER } from "@/pages/timeclock-app/lib/location-options";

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

const locationOptions = locationOptionsIn(CLOCK_IN_ORDER);

export function ManualEntryDialog({ projects, onSubmit, isLoading, users, triggerButton, open: controlledOpen, onOpenChange: controlledOnOpenChange, userRole }: ManualEntryDialogProps) {
  const remoteOnly = userRole === "manager" && !users;
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? (controlledOnOpenChange || (() => {})) : setInternalOpen;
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
    if (users && !users.some(worker => worker.id === data.userId)) {
      form.setError("userId", { message: "Please select a worker" });
      return;
    }
    if ((requiresProject || data.projectId) && !selectedJob(projects, data.projectId)) {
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
            <Button variant="secondary" size="sm" className="gap-1.5 [&_svg]:size-3.5" data-testid="button-manual-entry">
              <Plus />
              Manual Entry
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent className="tc-datetime-fields min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-hidden p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Add Manual Time Entry</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="flex min-h-0 min-w-0 w-full flex-col [&_*]:min-w-0 [&_input]:max-w-full [&_input[type=date]]:appearance-none [&_input[type=time]]:appearance-none [&_input::-webkit-date-and-time-value]:text-left">
            <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain scroll-py-4 px-1 py-1 [&_input]:focus-visible:ring-2 [&_input]:focus-visible:ring-brand [&_input::-webkit-calendar-picker-indicator]:opacity-100">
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
                    <Input className="min-w-0 min-h-11 bg-surface-sunk text-ink dark:[color-scheme:dark]" type="date" {...field} data-testid="input-manual-date" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid min-w-0 grid-cols-2 gap-3 [&>div]:min-w-0">
              <FormField
                control={form.control}
                name="startTime"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start Time <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input className="min-w-0 min-h-11 bg-surface-sunk text-ink dark:[color-scheme:dark]" type="time" {...field} data-testid="input-manual-start" />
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
                      <Input className="min-w-0 min-h-11 bg-surface-sunk text-ink dark:[color-scheme:dark]" type="time" {...field} data-testid="input-manual-end" />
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
                  <LocationChoices label="Location type" className="mt-1.5 [&_button]:min-h-11">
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
                            form.setValue("address", "");
                          }
                        }}
                        data-testid={`button-manual-location-${option.type}`}
                      />
                    ))}
                  </LocationChoices>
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
                      onValueChange={(projectId, project) => {
                        field.onChange(projectId || undefined);
                        form.setValue("address", project?.address || "");
                      }}
                      allowClear={!requiresProject}
                      resetKey={`${open}-${selectedType || ""}`}
                      testIdPrefix="button-manual-project"
                      searchTestId="input-manual-project-search"
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {showProjectField && userRole === "admin" && (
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

            </div>
            <div className="flex shrink-0 gap-3 pt-3 [&_button]:min-h-11">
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
    </Dialog>
  );
}
