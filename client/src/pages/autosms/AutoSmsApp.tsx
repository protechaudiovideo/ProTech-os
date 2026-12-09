// Auto SMS module (the Replit "Auto SMS" app) inside ProTech OS: the app's own pages under /auto-sms. The app's
// sidebar (Operations: Dashboard, Templates · Messaging: Messages, Conversations · System: Settings) becomes the
// section tabs below, and its footer send-state indicator (SMS-058) sits at the end of the tabs. ProTech OS's
// login, header and light/dark switch replace the app's (D-07).
import type { ReactNode } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Link, Route, Switch, Router as WouterRouter, useLocation } from "wouter";
import { FileText, LayoutDashboard, MessageSquareText, MessagesSquare, Settings } from "lucide-react";
import type { SmsSettings } from "@shared/schema";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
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

function SendState({ settings }: { settings: SettingsView | undefined }) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2 pl-3" data-testid="send-state">
      <div className={`w-2 h-2 rounded-full ${settings?.globalSendEnabled ? "bg-green-500" : "bg-red-500"}`} />
      <span className="text-xs text-muted-foreground whitespace-nowrap" data-testid="text-send-mode">
        {settings?.sendMode === "auto" ? "Auto Send" : settings?.sendMode === "manual_approval" ? "Manual" : "Dry Run"}
      </span>
      {settings?.globalSendEnabled ? (
        <Badge variant="outline" className="text-xs">Active</Badge>
      ) : (
        <Badge variant="secondary" className="text-xs">Paused</Badge>
      )}
    </div>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { data: settings } = useQuery<SettingsView>({ queryKey: ["/api/autosms/settings"] });
  // A-SMS-18: page dates follow the same time zone as the texts.
  if (settings?.defaultTimezone && settings.defaultTimezone !== displayTimezone()) setDisplayTimezone(settings.defaultTimezone);
  const isActive = (url: string) => (url === "/" ? location === "/" : location.startsWith(url));
  return (
    <div className="-m-4 sm:-m-6">
      <nav className="flex items-center gap-1 overflow-x-auto border-b px-2 sm:px-4" aria-label="Auto SMS sections">
        {NAV.map((item) => (
          <Link
            key={item.title}
            href={item.url}
            data-testid={`link-${item.title.toLowerCase()}`}
            className={cn(
              "flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium",
              isActive(item.url) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <item.icon className="w-4 h-4" />
            {item.title}
          </Link>
        ))}
        <SendState settings={settings} />
      </nav>
      {settings && !settings.outboundEnabled && (
        <div className="border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-300" data-testid="text-outbound-off">
          Texting is switched off in ProTech OS: nothing goes to ClickSend. Texts that would be sent are saved as "held" and listed in Message Logs.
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
