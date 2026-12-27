// ProTech OS: the Slack reminder buttons ("Snooze for 1 Hour", "Day Off", "Clock Out Now") as a page that the
// reminder notification opens (D-16). The action happens only when a button is pressed (a POST), never by
// opening the link (audit A-TCK-18). The confirmation texts are the app's small HTML pages.
import { useState } from "react";
import { useSearch, Link } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { AlarmClock, Loader2, Palmtree, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiRequest, queryClient, clockAction, OfflineClockAction, useClockBusy } from "@/pages/timeclock-app/lib/queryClient";

type Result = { title: string; message: string };

export default function ReminderAction() {
  const params = new URLSearchParams(useSearch());
  const kind = params.get("kind") ?? "clock-in";
  const userId = params.get("userId") ?? "";
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useClockBusy();

  const action = useMutation({
    ...clockAction,
    mutationFn: async ({ name, token }: { name: string; token: string }) => {
      const res = await apiRequest("POST", `/api/reminder-actions/${name}`, { userId, token });
      return res.json() as Promise<Result>;
    },
    onSuccess: setResult,
    onSettled: () => {
      if (kind !== "drive") return;
      void queryClient.invalidateQueries({ queryKey: ["/api/time-entries/active"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/time-entries"] });
    },
    onError: (e: Error) => {
      if (!/^4\d\d:/.test(e.message)) return;
      const text = e.message.replace(/^\d+:\s*/, "");
      try { setError(JSON.parse(text).message); } catch { setError(text); }
    },
  });

  const buttons = kind === "drive"
    ? [{ name: "drive-clock-out", token: params.get("clockOut"), label: "Clock Out Now", icon: LogOut, variant: "destructive" as const }]
    : [
        { name: kind === "clock-out" ? "snooze-clock-out" : "snooze-clock-in", token: params.get("snooze"), label: "Snooze for 1 Hour", icon: AlarmClock, variant: "default" as const },
        { name: "day-off", token: params.get("dayOff"), label: "Day Off", icon: Palmtree, variant: "outline" as const },
      ];
  const heading = kind === "drive" ? "Drive Time Alert" : kind === "clock-out" ? "Clock-Out Reminder" : "Clock-In Reminder";
  const notice = action.error instanceof OfflineClockAction
    ? kind === "drive" ? action.error.message : "Nothing sent while offline. Reconnect before trying again."
    : kind === "drive" ? "Couldn’t confirm clock-out. Check your connection and timesheet." : "Couldn’t confirm this action. Check your connection.";

  return (
    <div className="container max-w-md mx-auto p-6">
      <Card data-testid="card-reminder-action">
        <CardHeader className="text-center">
          <CardTitle>{result ? result.title : error ? "Invalid or expired link" : heading}</CardTitle>
          <CardDescription data-testid="text-reminder-result">
            {result ? result.message : error ? error : action.isError
              ? <span role="alert" className="text-danger">{notice}</span>
              : "Choose an action for this reminder."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {!result && !error && buttons.map((b) => (
            <Button
              key={b.name}
              variant={b.variant}
              disabled={!b.token || busy}
              onClick={() => b.token && action.mutate({ name: b.name, token: b.token })}
              data-testid={`button-reminder-${b.name}`}
            >
              {action.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <b.icon className="h-4 w-4 mr-2" />}
              {b.label}
            </Button>
          ))}
          {!result && !error && buttons.some(b => !b.token) && (
            <p className="text-center text-xs text-muted-foreground">Open the original reminder to use its available actions.</p>
          )}
          <Button asChild variant="ghost" className="w-full">
            <Link href="/" data-testid="button-reminder-home">Back to Clock-In</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
