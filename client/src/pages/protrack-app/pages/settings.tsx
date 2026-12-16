import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { ProjectConnection } from "@/pages/inventory-app/components/project-connection";
import { EmailScanCard } from "@/pages/protrack-app/components/email-scan-card";
import { NotificationSettings } from "@/pages/protrack-app/components/notification-settings";
import { PhotoRequirementsSettings } from "@/pages/protrack-app/components/photo-requirements-settings";
import { LabelManager } from "@/pages/protrack-app/components/label-manager";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
import type { Label } from "@shared/schema/protrack";

export default function Settings() {
  const { user } = useAuth();
  
  const { data: labels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  return (
    <div className="min-h-dvh bg-background">

      <main className="container mx-auto px-4 py-4 max-w-2xl">
        <div className="mb-4">
          <h1 className="font-heading text-2xl font-semibold tracking-tight mb-1" data-testid="text-settings-title">
            Package Track settings
          </h1>
          <p className="text-sm text-muted-foreground">
            {user?.role === 'admin' 
              ? "Manage your mailbox, team alerts, processing rules and labels."
              : "Manage your labels"}
          </p>
        </div>

        <div className="space-y-4">
          <ProjectConnection app="protrack" />
          {user?.role === 'admin' && (
            <>
              <section>
                <h2 className="sr-only">Email Integration</h2>
                <EmailScanCard isAdmin={true} />
              </section>

              <section>
                <h2 className="sr-only">Notifications</h2>
                <NotificationSettings />
              </section>

              <section>
                <h2 className="sr-only">Package Processing</h2>
                <PhotoRequirementsSettings />
              </section>

              {/* ProTech OS: users and bot (MCP) access are managed for every module in ProTech OS Admin (D-07, plan §5). */}
              <section>
                <h2 className="font-heading text-base font-semibold mb-2">Users and bot access</h2>
                <div className="bg-card rounded-lg border p-4 text-sm text-muted-foreground" data-testid="text-users-in-protech-os">
                  People, roles and bot tokens are managed in ProTech OS Admin (Users, Roles, Bot tokens). Package Track
                  admins are the people with Package Track manage access.
                </div>
              </section>
            </>
          )}

          <section>
            <h2 className="font-heading text-base font-semibold mb-2">Labels</h2>
            <div className="bg-card rounded-lg border p-4 space-y-4">
              {labels.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {labels.map((label) => (
                    <LabelBadge key={label.id} label={label} />
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No labels created yet.</p>
              )}
              <LabelManager />
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
