// "Record a Day" (TCK-033): one shared mutation for the home page and the Current Shift card (audit A-TCK-27;
// the app had the same code copied in dashboard.tsx and clock-out-card.tsx). Behaviour is unchanged: the day is
// sent as a clock-in request with a clock-out time and break; admins' requests apply at once.
import { useMutation } from "@tanstack/react-query";
import type { ManualEntryInput } from "@shared/schema/timeclock";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";

export function useRecordDay(userRole: string | null | undefined) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (data: ManualEntryInput) => {
      const [year, month, day] = data.date.split("-").map(Number);
      const [startH, startM] = data.startTime.split(":").map(Number);
      const [endH, endM] = data.endTime.split(":").map(Number);
      const clockIn = new Date(year!, month! - 1, day!, startH!, startM!);
      const clockOut = new Date(year!, month! - 1, day!, endH!, endM!);
      return apiRequest("POST", "/api/clock-in-requests", {
        requestedClockInTime: clockIn.toISOString(),
        requestedClockOutTime: clockOut.toISOString(),
        breakMinutes: data.breakMinutes || 0,
        locationType: data.locationType,
        projectId: data.projectId || null,
        notes: data.notes || null,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/clock-in-requests/pending"] });
      toast({
        title: userRole === "admin" ? "Day recorded successfully!" : "Request submitted",
        description: userRole === "admin" ? undefined : "Your record-a-day request has been sent to your manager for approval.",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to record day", description: error.message, variant: "destructive" });
    },
  });
}
