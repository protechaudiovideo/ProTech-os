import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/pages/inventory-app/components/ui/card";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Users, Shield, Download } from "lucide-react";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";

// Cut list A1/A2/A3/A9 (Ben, Dec 14 2026) removed the Slack, SMS (ClickSend), Product Catalog, Lock Timeout
// and user-editor cards: alerts are ProTech OS notifications, editing follows the Inventory role, and people
// are managed in ProTech OS.
export default function SettingsPage() {
  const { user } = useAuth();
  const { toast } = useToast();

  const isAdmin = user?.role === "admin";

  const handleExportCSV = async () => {
    try {
      const response = await inventoryFetch("/api/items/export", {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Export failed");
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `inventory-export-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast({ title: "Export failed", variant: "destructive" });
    }
  };

  if (!isAdmin) {
    return (
      <>
        <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
          <div className="p-4 lg:p-6 space-y-4">
            <h1 className="font-heading text-2xl font-semibold tracking-tight">Settings</h1>
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <Shield className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">Admin Access Required</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Only administrators can access settings
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex-1 overflow-y-auto pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 max-w-4xl mx-auto space-y-6">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Settings</h1>

          {/* Data Export */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Download className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Data Export</CardTitle>
                  <CardDescription>
                    Export your entire inventory as CSV
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <Button 
                onClick={handleExportCSV}
                data-testid="button-export-csv"
              >
                <Download className="w-4 h-4 mr-2" />
                Download Full Inventory CSV
              </Button>
            </CardContent>
          </Card>

          {/* ProTech OS: people, roles and bot tokens are managed in ProTech OS, not in the app (D-07, plan §5). */}
          <Card data-testid="card-protech-users">
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-primary/10 flex items-center justify-center">
                  <Users className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg">Users and bot access</CardTitle>
                  <CardDescription>
                    People and their Inventory access are managed in ProTech OS under <a className="underline" href="/admin/users">Admin → Users</a>; bot tokens under <a className="underline" href="/admin/tokens">Admin → Bot tokens</a>.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
          </Card>

        </div>
      </div>
    </>
  );
}

export { SettingsPage as SettingsPageContent };
