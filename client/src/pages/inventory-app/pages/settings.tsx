import { BandStack, EmptyState, PageHeader, SectionBand } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Shield, Download } from "lucide-react";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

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
      <div className="mx-auto w-full max-w-3xl" data-testid="page-inventory-settings">
        <PageHeader title="Settings" />
        <EmptyState className="rounded-xl border border-line bg-surface" icon={Shield} title="Only Inventory managers change settings" description="Ask someone with Inventory manage access to export the stock list." />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl" data-testid="page-inventory-settings">
      <PageHeader title="Settings" description="Exports and who has access. People and their Inventory access are managed in ProTech OS." />
      <BandStack single>
        <SectionBand title="Export" testId="card-export">
          <p className="mb-3 text-body text-ink-muted">Every item (reserved project stock left out) as a CSV: name, category, quantity, wire length, status, barcode, tags, folder and location.</p>
          <Button onClick={handleExportCSV} className="min-h-11 max-md:w-full" data-testid="button-export-csv"><Download />Download inventory CSV</Button>
        </SectionBand>
        {/* ProTech OS: people, roles and bot tokens are managed in ProTech OS, not in the app (D-07, plan §5). */}
        <SectionBand title="Users and bot access" testId="card-protech-users">
          <p className="text-body text-ink-muted">
            People and their Inventory access are managed in ProTech OS under <a className="font-semibold text-brand" href="/admin/users">Admin → Users</a>; bot tokens under <a className="font-semibold text-brand" href="/admin/tokens">Admin → Bot tokens</a>.
          </p>
        </SectionBand>
      </BandStack>
    </div>
  );
}

export { SettingsPage as SettingsPageContent };
