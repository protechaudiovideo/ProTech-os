// Auto SMS Message Logs (protech-auto-sms `client/src/pages/messages.tsx`), unchanged except for ProTech OS's extra
// statuses: Held (texting is off in ProTech OS or the ClickSend keys are not set) and Missed (A-SMS-13).
import { LoadError } from '@/components/load-error';
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useState } from "react";
import {
  Search,
  Send,
  ArrowDownLeft,
  FileText,
  CheckCircle2,
  XCircle,
  Clock,
  PauseCircle,
  AlertTriangle,
} from "lucide-react";
import { smsOutcome } from "@shared/autosms/delivery";
import { formatPhone } from "@shared/autosms/format";
import type { SmsMessage as Message } from "@shared/schema";
import { formatDateEST } from "./lib/format-date";

const statusIcon: Record<string, any> = {
  queued: Clock,
  sent: CheckCircle2,
  delivered: CheckCircle2,
  failed: XCircle,
  unknown: AlertTriangle,
  dry_run: FileText,
  sending: Clock,
  held: PauseCircle,
  missed: AlertTriangle,
};

const statusColor: Record<string, string> = {
  queued: "text-muted-foreground",
  sent: "text-green-600 dark:text-green-400",
  delivered: "text-green-600 dark:text-green-400",
  failed: "text-red-600 dark:text-red-400",
  unknown: "text-amber-700 dark:text-amber-300",
  dry_run: "text-blue-600 dark:text-blue-400",
  sending: "text-muted-foreground",
  held: "text-amber-600 dark:text-amber-400",
  missed: "text-amber-600 dark:text-amber-400",
};

export default function Messages() {
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [directionFilter, setDirectionFilter] = useState("all");

  const { data: messages = [], isLoading, error, refetch } = useQuery<Message[]>({
    queryKey: ["/api/autosms/messages"],
  });

  const filteredMessages = messages
    .filter((m) => {
      if (statusFilter !== "all" && smsOutcome(m) !== statusFilter) return false;
      if (directionFilter !== "all" && m.direction !== directionFilter) return false;
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        return m.phone.includes(term) || formatPhone(m.phone).toLowerCase().includes(term) || m.body.toLowerCase().includes(term);
      }
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return (
    <div className="p-4 space-y-4 sm:p-6 sm:space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-messages-title">Message Logs</h1>
        <p className="text-sm text-muted-foreground mt-1">All outbound and inbound SMS messages</p>
      </div>

      <div className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem] sm:gap-3">
        <div className="relative col-span-2 min-w-0 sm:col-span-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            aria-label="Search messages"
            placeholder="Search by phone or content…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-9"
            data-testid="input-search-messages"
          />
        </div>
        <Select value={directionFilter} onValueChange={setDirectionFilter}>
          <SelectTrigger className="w-full min-w-0" aria-label="Message direction" data-testid="select-direction-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All directions</SelectItem>
            <SelectItem value="outbound">Outbound</SelectItem>
            <SelectItem value="inbound">Inbound</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-full min-w-0" aria-label="Message status" data-testid="select-status-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <div className="px-2 pt-2 text-xs text-ink-muted">Delivery</div>
            <SelectItem value="queued">Queued</SelectItem>
            <SelectItem value="sent">Sent</SelectItem>
            <SelectItem value="delivered">Delivered</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
            <SelectItem value="unknown">Check delivery</SelectItem>
            <div className="mt-1 border-t px-2 pt-2 text-xs text-ink-muted">Held or simulated</div>
            <SelectItem value="dry_run">Dry Run</SelectItem>
            <SelectItem value="held">Held</SelectItem>
            <SelectItem value="missed">Missed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {error ? <LoadError label="messages" error={error} retry={() => void refetch()} /> : isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : filteredMessages.length === 0 ? (
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          <div className="px-4 py-3 p-12 text-center">
            <FileText className="w-12 h-12 mx-auto text-muted-foreground/50 mb-3" />
            <p className="text-muted-foreground font-medium">No messages found</p>
            <p className="text-xs text-muted-foreground mt-1">Messages will appear here when SMS are sent or received</p>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredMessages.map((msg) => {
            const status = smsOutcome(msg);
            const StatusIcon = statusIcon[status] || Clock;
            return (
              <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 hover-elevate" key={msg.id}>
                <div className="px-4 py-3">
                  <div className="flex items-start gap-3">
                    <div className={`p-2 rounded-md ${msg.direction === "outbound" ? "bg-primary/10" : "bg-muted"}`}>
                      {msg.direction === "outbound" ? (
                        <Send className="w-4 h-4 text-primary" />
                      ) : (
                        <ArrowDownLeft className="w-4 h-4 text-muted-foreground" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm">{formatPhone(msg.phone)}</span>
                        <Badge variant={msg.direction === "outbound" ? "outline" : "secondary"}>
                          {msg.direction}
                        </Badge>
                        <span className={`flex items-center gap-1 text-[13px] font-medium ${statusColor[status]}`}>
                          <StatusIcon className="w-3 h-3" />
                          {status === "unknown" ? "Check delivery" : status.replace(/_/g, " ")}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{msg.body}</p>
                      <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                        <span>{formatDateEST(msg.createdAt, "PPp")}</span>
                        {msg.providerMessageId && (
                          <span className="font-mono truncate max-w-[200px]">ID: {msg.providerMessageId}</span>
                        )}
                        {msg.errorDetails && (
                          <span className="text-red-500">{msg.errorDetails}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
