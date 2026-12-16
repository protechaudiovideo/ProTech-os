import { projectsFetch } from "@/pages/projects-app/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Shield, ArrowLeft, History, UserPlus, UserMinus, UserCheck, UserX, Trash2 } from "lucide-react";
import { Link } from "wouter";
import { format } from "date-fns";

interface AuditLog {
  id: string;
  actorId: string;
  actorName: string;
  targetUserId: string;
  targetUserName: string;
  action: string;
  details: string | null;
  createdAt: string;
}

const actionConfig: Record<string, { label: string; icon: typeof Shield; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  promote: { label: "Promoted", icon: UserPlus, variant: "default" },
  demote: { label: "Demoted", icon: UserMinus, variant: "secondary" },
  enable: { label: "Enabled", icon: UserCheck, variant: "outline" },
  disable: { label: "Disabled", icon: UserX, variant: "destructive" },
  delete: { label: "Deleted", icon: Trash2, variant: "destructive" },
};

export default function AdminAudit() {
  const { user: currentUser } = useAuth();

  const { data: logs = [], isLoading, error } = useQuery<AuditLog[]>({
    queryKey: ["/api/admin/audit"],
    queryFn: async () => {
      const response = await projectsFetch("/api/admin/audit?limit=100", {
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error("Failed to fetch audit logs");
      }
      return response.json();
    },
  });

  if (currentUser?.role !== "admin") {
    return (
      <div className="container mx-auto p-6 max-w-7xl">
        <Card>
          <CardContent className="py-12 text-center">
            <Shield className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h2 className="text-xl font-semibold mb-2">Access Denied</h2>
            <p className="text-muted-foreground">You need administrator privileges to access this page.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const formatDate = (dateString: string) => {
    try {
      return format(new Date(dateString), "MMM d, yyyy 'at' h:mm a");
    } catch {
      return "Invalid date";
    }
  };

  const getActionDisplay = (action: string) => {
    const config = actionConfig[action] || { label: action, icon: History, variant: "secondary" as const };
    const Icon = config.icon;
    return (
      <Badge variant={config.variant} className="gap-1">
        <Icon className="h-3 w-3" />
        {config.label}
      </Badge>
    );
  };

  return (
    <div className="container mx-auto p-4 md:p-6 max-w-7xl">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link href="/settings">
              <Button variant="ghost" size="icon" data-testid="button-back-settings">
                <ArrowLeft className="h-4 w-4" />
              </Button>
            </Link>
            <div>
              <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-page-title">Audit Log</h1>
              <p className="text-muted-foreground text-sm mt-1">Review administrative actions and changes</p>
            </div>
          </div>
          <Badge variant="outline" className="self-start sm:self-center gap-1">
            <History className="h-3 w-3" />
            {logs.length} {logs.length === 1 ? "entry" : "entries"}
          </Badge>
        </div>

        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="text-lg">Activity History</CardTitle>
            <CardDescription>All administrative actions are logged for security and auditing</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : error ? (
              <div className="py-8 text-center text-muted-foreground">
                Failed to load audit logs. Please try again.
              </div>
            ) : logs.length === 0 ? (
              <div className="py-8 text-center text-muted-foreground">
                <History className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>No administrative actions have been recorded yet.</p>
              </div>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <ul className="divide-y lg:hidden">
                  {logs.map((log) => (
                    <li key={log.id} className="space-y-1 p-3 text-sm [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        {getActionDisplay(log.action)}
                        <time className="text-xs text-muted-foreground" dateTime={log.createdAt}>{formatDate(log.createdAt)}</time>
                      </div>
                      <p><span className="text-muted-foreground">By </span>{log.actorName}</p>
                      <p><span className="text-muted-foreground">User </span>{log.targetUserName}</p>
                      {log.details && <details><summary className="cursor-pointer py-2 font-medium text-primary">Details</summary>{log.details}</details>}
                    </li>
                  ))}
                </ul>
                <div className="hidden lg:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Action</TableHead>
                      <TableHead>Actor</TableHead>
                      <TableHead>Target User</TableHead>
                      <TableHead className="hidden md:table-cell">Details</TableHead>
                      <TableHead className="hidden lg:table-cell">Date</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.map((log) => (
                      <TableRow key={log.id} data-testid={`row-audit-${log.id}`}>
                        <TableCell data-testid={`cell-action-${log.id}`}>
                          {getActionDisplay(log.action)}
                        </TableCell>
                        <TableCell>
                          <span className="font-medium" data-testid={`text-actor-${log.id}`}>
                            {log.actorName}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span data-testid={`text-target-${log.id}`}>
                            {log.targetUserName}
                          </span>
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-sm text-muted-foreground max-w-xs whitespace-normal [overflow-wrap:anywhere]">
                          {log.details || "-"}
                        </TableCell>
                        <TableCell className="hidden lg:table-cell text-sm text-muted-foreground whitespace-nowrap">
                          {formatDate(log.createdAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
