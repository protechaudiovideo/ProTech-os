import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/protrack-app/components/ui/card";
import { Badge } from "@/pages/protrack-app/components/ui/badge";
import { SiAmazon } from "@/pages/protrack-app/components/brand-icons";
import { CheckCircle, Mail, Package, RefreshCw, Info } from "lucide-react";

interface AmazonConnectionCardProps {
  isAdmin: boolean;
}

interface EmailStatus {
  connected: boolean;
  email?: string;
}

export function AmazonConnectionCard({ isAdmin }: AmazonConnectionCardProps) {
  const { data: emailStatus, isLoading } = useQuery<EmailStatus>({
    queryKey: ["/api/email/status"],
  });

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <SiAmazon className="h-4 w-4 text-[#FF9900]" />
            Amazon Orders
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="h-16 flex items-center justify-center">
            <RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            <SiAmazon className="h-4 w-4 text-[#FF9900]" />
            Amazon Orders
          </CardTitle>
          {emailStatus?.connected && (
            <Badge variant="secondary" className="text-xs">
              <CheckCircle className="h-3 w-3 mr-1" />
              Active
            </Badge>
          )}
        </div>
        <CardDescription className="text-xs">
          Order tracking from Amazon emails
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {emailStatus?.connected ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2 text-sm text-muted-foreground">
              <Mail className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <div>
                <p>Amazon orders are tracked via email notifications.</p>
              </div>
            </div>
            
            <div className="bg-muted/50 rounded-md p-3 space-y-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <Info className="h-3 w-3" />
                How it works
              </div>
              <ul className="space-y-1 pl-5 list-disc">
                <li>Order confirmations create new entries</li>
                <li>Shipping notifications update status</li>
                <li>Delivery confirmations mark as delivered</li>
              </ul>
            </div>
            
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Package className="h-3 w-3" />
              <span>Scan emails to detect new Amazon orders</span>
            </div>
          </div>
        ) : (
          <div className="text-sm text-muted-foreground">
            <p>Connect your Gmail account to automatically track Amazon orders from email notifications.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
