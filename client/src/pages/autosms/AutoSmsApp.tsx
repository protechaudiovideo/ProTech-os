// Auto SMS module (the Replit "Auto SMS" app) inside ProTech OS: the app's own pages under /auto-sms. The app's
// sidebar (Operations: Dashboard, Templates · Messaging: Messages, Conversations · System: Settings) becomes the
// section tabs below, and its footer send-state indicator (SMS-058) sits at the end of the tabs. ProTech OS's
// login, header and light/dark switch replace the app's (D-07).
import type { ReactNode } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Route, Switch, Router as WouterRouter, useLocation } from "wouter";
import { ModuleTabs } from "@/components/page-chrome";
import { FileText, LayoutDashboard, MessageSquareText, MessagesSquare, Settings } from "lucide-react";
import type { SmsSettings } from "@shared/schema";
import { StatusBadge } from "@/components/ds";
import { queryClient } from "./lib/queryClient";
import { displayTimezone, setDisplayTimezone } from "./lib/format-date";
import Dashboard from "./dashboard";
import Templates from "./templates";
import Messages from "./messages";
import Conversations from "./conversations";
import SettingsPage from "./settings";
import NotFound from "./not-found";

export const AUTOSMS_BASE = "/auto-sms";

export type SettingsView = SmsSettings & {
  clicksend: { usernameSet: boolean; apiKeySet: boolean; fromNumber: string | null };
  outboundEnabled: boolean;
  webhookConfigured: boolean;
};

const NAV = [
  { title: "Dashboard", url: "/", icon: LayoutDashboard },
  { title: "Templates", url: "/templates", icon: MessageSquareText },
  { title: "Messages", url: "/messages", icon: FileText },
  { title: "Conversations", url: "/conversations", icon: MessagesSquare },
  { title: "Settings", url: "/settings", icon: Settings },
];

function SendState({ settings, error }: { settings: SettingsView | undefined; error: boolean }) {
  if (!settings || error) {
    return (
      <span role="status" className="text-xs text-muted-foreground" data-testid="send-state">
        {error ? "Sending status unavailable" : "Checking sending status…"}
      </span>
    );
  }
  const mode = settings.sendMode === "auto" ? "Auto Send" : settings.sendMode === "manual_approval" ? "Manual" : "Dry Run";
  // Dry runs and the app pause take precedence over the OS delivery switch.
  const status = !settings.globalSendEnabled ? "Paused"
    : settings.sendMode === "dry_run" ? "Log only"
    : !settings.outboundEnabled ? "Held" : "Active";
  return (
    <div role="status" className="flex shrink-0 items-center gap-2" data-testid="send-state">
      <span className="text-xs text-muted-foreground whitespace-nowrap" data-testid="text-send-mode">{mode}</span>
      <StatusBadge tone={status === "Active" ? "ok" : status === "Held" ? "warn" : "neutral"}>{status}</StatusBadge>
    </div>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { data: settings, isError } = useQuery<SettingsView>({ queryKey: ["/api/autosms/settings"] });
  // A-SMS-18: page dates follow the same time zone as the texts.
  if (settings?.defaultTimezone && settings.defaultTimezone !== displayTimezone()) setDisplayTimezone(settings.defaultTimezone);
  return (
    <div className="-m-4 sm:-m-6">
      <ModuleTabs
        className="mb-0 bg-background px-2 sm:px-4"
        label="Auto SMS sections"
        tabs={NAV.map((item) => ({ href: item.url, label: item.title, icon: item.icon, testId: `link-${item.title.toLowerCase()}`, active: item.url === "/" ? location === "/" : location.startsWith(item.url) }))}
        end={<SendState settings={settings} error={isError} />}
      />
      {settings && !isError && !settings.outboundEnabled && (
        <div className="border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-300" data-testid="text-outbound-off">
          Texting is off in ProTech OS. Nothing goes to ClickSend.
          {settings.globalSendEnabled && settings.sendMode !== "dry_run" && " Outgoing texts are held in Message Logs."}
        </div>
      )}
      <div key={settings?.defaultTimezone ?? "tz"}>{children}</div>
    </div>
  );
}

export default function AutoSmsApp() {
  return (
    <div className="autosms-app">
      <QueryClientProvider client={queryClient}>
        <WouterRouter base={AUTOSMS_BASE}>
          <Layout>
            <Switch>
              <Route path="/" component={Dashboard} />
              <Route path="/templates" component={Templates} />
              <Route path="/messages" component={Messages} />
              <Route path="/conversations" component={Conversations} />
              <Route path="/settings" component={SettingsPage} />
              <Route component={NotFound} />
            </Switch>
          </Layout>
        </WouterRouter>
      </QueryClientProvider>
    </div>
  );
}
