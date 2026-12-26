import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Clock, Loader2, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AddressAutocomplete } from "@/pages/timeclock-app/components/address-autocomplete";
import { Textarea } from "@/components/ui/textarea";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { z } from "zod";

interface ClockOutRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timeEntryId: string;
  originalClockOutTime?: Date | null;
  userRole?: string | null;
}

const requestFormSchema = z.object({
  requestedTime: z.string().min(1, "Please select a time"),
  requestedDate: z.string().min(1, "Please select a date"),
  address: z.string().optional(),
  notes: z.string().optional(),
});

type RequestFormInput = z.infer<typeof requestFormSchema>;

export function ClockOutRequestDialog({ 
  open, 
  onOpenChange, 
  timeEntryId,
  originalClockOutTime,
  userRole
}: ClockOutRequestDialogProps) {
  const { toast } = useToast();

  const now = new Date();
  const defaultDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const defaultTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  const form = useForm<RequestFormInput>({
    resolver: zodResolver(requestFormSchema),
    defaultValues: {
      requestedDate: defaultDate,
      requestedTime: defaultTime,
      notes: "",
    },
  });

  useEffect(() => {
    if (open) {
      const resetDateObj = originalClockOutTime ? new Date(originalClockOutTime) : now;
      const resetDate = `${resetDateObj.getFullYear()}-${String(resetDateObj.getMonth() + 1).padStart(2, "0")}-${String(resetDateObj.getDate()).padStart(2, "0")}`;
      const resetTime = originalClockOutTime
        ? `${String(new Date(originalClockOutTime).getHours()).padStart(2, "0")}:${String(new Date(originalClockOutTime).getMinutes()).padStart(2, "0")}`
        : defaultTime;
      
      form.reset({
        requestedDate: resetDate,
        requestedTime: resetTime,
        address: "",
        notes: "",
      });
    }
  }, [open, originalClockOutTime]);

  const submitRequestMutation = useMutation({
    mutationFn: async (data: RequestFormInput) => {
      const requestedClockOutTime = new Date(`${data.requestedDate}T${data.requestedTime}`);
      const res = await apiRequest("POST", "/api/clock-out-requests", {
        timeEntryId,
        requestedClockOutTime: requestedClockOutTime.toISOString(),
        originalClockOutTime: originalClockOutTime ? new Date(originalClockOutTime).toISOString() : null,
        address: userRole === "admin" ? data.address || null : null,
        notes: data.notes || null,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to submit request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/clock-out-requests/pending"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      toast({
        title: userRole === "admin" ? "Clock-out time updated" : "Request submitted",
        description: userRole === "admin" ? "The clock-out time has been applied immediately." : "Your clock-out change request has been sent to your manager for approval.",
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
    submitRequestMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="tc-datetime-fields w-[calc(100%-2rem)] min-w-0 max-w-md max-h-[85dvh] overflow-y-auto p-4 sm:p-6 [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock className="h-4 w-4" />
            Request Clock-Out Time Change
          </DialogTitle>
          <DialogDescription>
            Submit a request to change your clock-out time. Your manager will be notified and must approve before the change is applied.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="min-w-0 space-y-3 [&>*]:min-w-0">
            <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-3 [&>*]:min-w-0">
              <FormField
                control={form.control}
                name="requestedDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Date <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input
                        type="date"
                        className="min-w-0 max-w-full"
                        {...field}
                        data-testid="input-clock-out-request-date"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="requestedTime"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Time <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input
                        type="time"
                        className="min-w-0 max-w-full"
                        {...field}
                        data-testid="input-clock-out-request-time"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {originalClockOutTime && (
              <div className="text-sm text-muted-foreground bg-muted/50 rounded-md p-3">
                <span className="font-medium">Original clock-out:</span>{" "}
                {new Date(originalClockOutTime).toLocaleString("en-US", {
                  timeZone: "America/New_York",
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  hour12: true,
                })}
              </div>
            )}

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
                        placeholder="Enter updated address"
                        data-testid="input-clock-out-request-address"
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Reason/Notes (optional)</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Explain why you need to change your clock-out time..."
                      className="resize-none"
                      rows={2}
                      {...field}
                      data-testid="input-clock-out-request-notes"
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <div className="flex gap-3 pt-2">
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
                disabled={submitRequestMutation.isPending}
                data-testid="button-submit-clock-out-request"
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
