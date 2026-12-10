import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/pages/protrack-app/components/ui/button";
import { ThemeToggle } from "@/pages/protrack-app/components/theme-toggle";
import { EmailScanCard } from "@/pages/protrack-app/components/email-scan-card";
import { AmazonConnectionCard } from "@/pages/protrack-app/components/amazon-connection-card";
import { NotificationSettings } from "@/pages/protrack-app/components/notification-settings";
import { PhotoRequirementsSettings } from "@/pages/protrack-app/components/photo-requirements-settings";
import { LabelManager } from "@/pages/protrack-app/components/label-manager";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
import { Package, ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import type { Label } from "@shared/schema/protrack";

export default function Settings() {
  const { user } = useAuth();
  
  const { data: labels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-14 z-10 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="h-9 w-9 rounded-md flex items-center justify-center" style={{ backgroundColor: '#63C9FF' }}>
              <Package className="h-5 w-5 text-white" />
            </div>
            <span className="font-heading font-bold text-xl hidden sm:inline">ProTrack</span>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link href="/">
              <Button variant="outline" className="gap-2" data-testid="button-back-home">
                <ArrowLeft className="h-4 w-4" />
                Back
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 max-w-2xl">
        <div className="mb-6">
          <h1 className="font-heading text-2xl sm:text-3xl font-bold mb-1" data-testid="text-settings-title">
            Settings
          </h1>
          <p className="text-muted-foreground">
            {user?.role === 'admin' 
              ? "Manage your email integration, labels, and notifications"
              : "Manage your labels"}
          </p>
        </div>

        <div className="space-y-6">
          {user?.role === 'admin' && (
            <>
              <section>
                <h2 className="font-heading text-lg font-semibold mb-3">Email Integration</h2>
                <EmailScanCard isAdmin={true} />
              </section>

              <section>
                <h2 className="font-heading text-lg font-semibold mb-3">Amazon Orders</h2>
                <AmazonConnectionCard isAdmin={true} />
              </section>

              <section>
                <h2 className="font-heading text-lg font-semibold mb-3">Notifications</h2>
                <NotificationSettings />
              </section>

              <section>
                <h2 className="font-heading text-lg font-semibold mb-3">Package Processing</h2>
                <PhotoRequirementsSettings />
              </section>

              {/* ProTech OS: users and bot (MCP) access are managed for every module in ProTech OS Admin (D-07, plan §5). */}
              <section>
                <h2 className="font-heading text-lg font-semibold mb-3">Users and bot access</h2>
                <div className="bg-card rounded-lg border p-4 text-sm text-muted-foreground" data-testid="text-users-in-protech-os">
                  People, roles and bot tokens are managed in ProTech OS Admin (Users, Roles, Bot tokens). ProTrack
                  admins are the people with ProTrack manage access.
                </div>
              </section>
            </>
          )}

          <section>
            <h2 className="font-heading text-lg font-semibold mb-3">Labels</h2>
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
