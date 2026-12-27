import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { PageHeader } from '@/components/page-chrome';
import { PageTools } from '@/shell/PageTools';
// Auto SMS Message Logs (protech-auto-sms `client/src/pages/messages.tsx`), unchanged except for ProTech OS's extra
// statuses: Held (texting is off in ProTech OS or the ClickSend keys are not set) and Missed (A-SMS-13).
import { LoadError } from '@/components/load-error';
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useState } from "react";
import {
  Send,
  ArrowDownLeft,
  FileText,
  CheckCircle2,
  XCircle,
  Clock,
  PauseCircle,
  AlertTriangle,
} from "lucide-react";
import { deliveryLabel, recordedOutcome } from "@shared/autosms/delivery";
import { formatPhone } from "@shared/autosms/format";
import type { SmsMessage as Message } from "@shared/schema";
import { formatDateEST } from "./lib/format-date";

const statusIcon: Record<string, any> = {
  queued: Clock,
  sent: Send,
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
  sent: "text-brand",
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

  const filtering = !!searchTerm || statusFilter !== "all" || directionFilter !== "all";
  const filteredMessages = messages
    .filter((m) => {
      if (statusFilter !== "all" && recordedOutcome(m) !== statusFilter) return false;
      if (directionFilter !== "all" && m.direction !== directionFilter) return false;
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        return m.phone.includes(term) || formatPhone(m.phone).toLowerCase().includes(term) || m.body.toLowerCase().includes(term);
      }
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return (
    <LayoutStack space="section" className="p-4 sm:p-6">
      <PageHeader title="Message Logs" testId="text-messages-title" />
      {(messages.length > 0 || filtering) && <>
        <PageTools search={
          <SearchField inToolbar className="flex-1" label="Search messages" data-testid="input-search-messages"
            value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
        } />
        <div className="grid grid-cols-2 items-center gap-2 sm:max-w-sm">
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
              <SelectItem value="queued">{deliveryLabel.queued}</SelectItem>
              <SelectItem value="sent">{deliveryLabel.sent}</SelectItem>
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
      </>}

      {error ? <LoadError label="messages" error={error} retry={() => void refetch()} /> : isLoading ? (
        <LayoutStack>
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </LayoutStack>
      ) : filteredMessages.length === 0 ? (
        <EmptyState
          title="No messages found" titleAs="h2" density="compact"
          icon={filtering ? undefined : FileText}
          description={filtering ? "Try a different search, direction or status." : "Messages appear here when a text is sent or received."}
          onClearFilter={filtering ? () => {
            setSearchTerm("");
            setDirectionFilter("all");
            setStatusFilter("all");
          } : undefined}
        />
      ) : (
        <LayoutStack space="related">
          {filteredMessages.map((msg) => {
            const status = recordedOutcome(msg);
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
                      <LayoutRow>
                        <span className="font-medium text-sm">{formatPhone(msg.phone)}</span>
                        <Badge variant={msg.direction === "outbound" ? "outline" : "secondary"}>
                          {msg.direction}
                        </Badge>
                        <span className={`flex items-center gap-1 text-[13px] font-medium ${statusColor[status]}`}>
                          <StatusIcon className="w-3 h-3" />
                          {msg.direction === "inbound" ? "Received" : deliveryLabel[status]}
                        </span>
                      </LayoutRow>
                      <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{msg.body}</p>
                      <LayoutRow space="group" className="mt-1 text-xs text-muted-foreground">
                        <span>{formatDateEST(msg.createdAt, "PPp")}</span>
                        {msg.providerMessageId && (
                          <span className="font-mono truncate max-w-[200px]">ID: {msg.providerMessageId}</span>
                        )}
                        {msg.errorDetails && (
                          <span className="text-red-500">{msg.errorDetails}</span>
                        )}
                      </LayoutRow>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </LayoutStack>
      )}
    </LayoutStack>
  );
}
