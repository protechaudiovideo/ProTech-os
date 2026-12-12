import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/pages/inventory-app/components/ui/card";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Skeleton } from "@/pages/inventory-app/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/inventory-app/components/ui/select";
import { Smartphone, ArrowLeft, Check, X, AlertTriangle } from "lucide-react";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { Link } from "wouter";
import type { SmsLog } from "@shared/schema/inventory";
import { format } from "date-fns";

export default function SmsLogsPage() {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const isAdmin = user?.role === "admin";

  const { data: logs, isLoading } = useQuery<SmsLog[]>({
    queryKey: ["/api/sms/logs", statusFilter !== "all" ? `?status=${statusFilter}` : ""],
    queryFn: async () => {
      const url = statusFilter !== "all"
        ? `/api/sms/logs?status=${statusFilter}`
        : "/api/sms/logs";
      const resp = await inventoryFetch(url, { credentials: "include" });
      if (!resp.ok) throw new Error("Failed to load logs");
      return resp.json();
    },
    enabled: isAdmin,
  });

  if (!isAdmin) {
    return (
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6">
          <p className="text-muted-foreground">Admin access required</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
      <div className="p-4 lg:p-6 max-w-4xl mx-auto space-y-6">
        <div className="flex items-center gap-3">
          <Link href="/settings">
            <Button variant="ghost" size="icon" data-testid="button-back-settings">
              <ArrowLeft className="w-5 h-5" />
            </Button>
          </Link>
          <div>
            <h1 className="font-heading text-2xl font-semibold tracking-tight">Inbound SMS Logs</h1>
            <p className="text-sm text-muted-foreground">View processed and rejected SMS messages</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-48" data-testid="select-sms-log-filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Messages</SelectItem>
              <SelectItem value="accepted">Accepted</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
          <Badge variant="outline" data-testid="badge-log-count">
            {logs?.length || 0} entries
          </Badge>
        </div>

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        ) : logs && logs.length > 0 ? (
          <div className="space-y-3">
            {logs.map((log) => (
              <Card key={log.id} data-testid={`sms-log-${log.id}`}>
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="mt-1">
                        {log.status === "accepted" ? (
                          <div className="w-8 h-8 rounded-full bg-green-100 dark:bg-green-950/30 flex items-center justify-center">
                            <Check className="w-4 h-4 text-green-600" />
                          </div>
                        ) : log.status === "failed" ? (
                          <div className="w-8 h-8 rounded-full bg-yellow-100 dark:bg-yellow-950/30 flex items-center justify-center">
                            <AlertTriangle className="w-4 h-4 text-yellow-600" />
                          </div>
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-red-100 dark:bg-red-950/30 flex items-center justify-center">
                            <X className="w-4 h-4 text-red-600" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-mono text-sm">{log.senderPhone}</span>
                          <Badge
                            variant={log.status === "accepted" ? "default" : log.status === "failed" ? "secondary" : "destructive"}
                            className="text-xs"
                          >
                            {log.status}
                          </Badge>
                        </div>
                        {log.messageBody ? (
                          <p className="text-sm text-foreground mb-1">"{log.messageBody}"</p>
                        ) : (
                          <p className="text-sm text-muted-foreground italic mb-1">Message body not stored</p>
                        )}
                        {log.rejectionReason && log.status !== "accepted" && (
                          <p className="text-xs text-muted-foreground">
                            Reason: {log.rejectionReason.replace(/_/g, " ")}
                          </p>
                        )}
                        {log.result && (log.result as any).itemName && (
                          <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                            <p>Item: {(log.result as any).itemName}</p>
                            <p>Action: {(log.result as any).action}</p>
                            {(log.result as any).action !== "status" ? (
                              <p>Quantity: {(log.result as any).beforeQuantity} → {(log.result as any).afterQuantity}</p>
                            ) : (
                              <p>Status: {(log.result as any).beforeStatus} → {(log.result as any).afterStatus}</p>
                            )}
                          </div>
                        )}
                        <p className="text-xs text-muted-foreground mt-2">
                          {log.createdAt ? format(new Date(log.createdAt), "MMM d, yyyy h:mm:ss a") : ""}
                        </p>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <Card>
            <CardContent className="p-8 text-center">
              <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                <Smartphone className="w-8 h-8 text-muted-foreground" />
              </div>
              <h3 className="font-medium text-lg">No SMS Logs</h3>
              <p className="text-sm text-muted-foreground mt-1">
                Inbound SMS messages will appear here once processed
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
