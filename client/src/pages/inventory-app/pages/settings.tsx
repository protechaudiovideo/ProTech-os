import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useInventoryExport } from "@/pages/inventory-app/hooks/use-inventory-export";
import { ProjectConnection, useShellUser } from "@/pages/inventory-app/components/project-connection";

export default function SettingsPage() {
  const { user } = useAuth();
  const shell = useShellUser();
  const exportCSV = useInventoryExport();
  const canExport = user?.role === "admin";

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4 lg:p-6">
      <h1 className="font-heading text-2xl font-semibold tracking-tight">Inventory settings</h1>
      <ProjectConnection app="inventory" />
      {canExport && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="font-heading text-base font-semibold">Inventory export</h2>
          <p className="mt-1 mb-3 text-sm text-muted-foreground">The CSV includes all locations and excludes reserved stock.</p>
          <Button onClick={exportCSV} data-testid="button-export-csv">
            <Download aria-hidden className="size-4" /> Export inventory CSV
          </Button>
        </section>
      )}
      <section data-testid="card-protech-users" className="rounded-xl border bg-card p-4">
        <h2 className="font-heading text-base font-semibold">Inventory access</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {canExport ? "You can export inventory." : "Exporting stock requires Inventory manage access."}{" "}
          {shell?.isAdmin ? <>Manage access in <Link className="underline" href="~/admin/users">Users</Link> and <Link className="underline" href="~/admin/tokens">Bot tokens</Link>.</>
            : "An OS administrator manages access."}
        </p>
      </section>
    </div>
  );
}

export { SettingsPage as SettingsPageContent };
