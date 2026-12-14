// What the Packages and Returns pages share (D-45): the Active / Processed / Returns switch under the title (it
// replaces the module tab strip and the phone's floating Active/Processed pill), and the "…" menu with the module's
// other places (Received photos, Settings, Activity log for admins) and the page's extra actions.
import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Camera, ClipboardList, MoreHorizontal, Settings as SettingsIcon } from "lucide-react";
import { Segmented } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";

export type PackagesView = "active" | "processed" | "returns";

export interface PackageCounts { deployed: number; processed: number; canceled: number }

export function usePackageCounts() {
  return useQuery<PackageCounts>({ queryKey: ["/api/packages", "counts"], refetchInterval: 30000, refetchOnWindowFocus: true });
}

/** Active / Processed / Returns. Returns is its own page (/protrack/returns); the other two are views of the list. */
export function PackagesSegmented({ value, onChange, className }: { value: PackagesView; onChange?: (v: Exclude<PackagesView, "returns">) => void; className?: string }) {
  const [, navigate] = useLocation();
  const { data: counts } = usePackageCounts();
  return (
    <Segmented<PackagesView>
      aria-label="Which packages"
      value={value}
      className={className}
      testId="segmented-packages"
      onChange={(v) => {
        if (v === "returns") navigate("/returns");
        else if (onChange) onChange(v);
        else navigate(v === "processed" ? "~/protrack?view=processed" : "~/protrack");
      }}
      options={[
        { value: "active", label: "Active", count: counts?.deployed, testId: "segment-active" },
        { value: "processed", label: "Processed", count: counts?.processed, testId: "segment-processed" },
        { value: "returns", label: "Returns", testId: "segment-returns" },
      ]}
    />
  );
}

/** The module menu ("…", named "ProTrack menu"): extra actions first, then Received photos, Settings, Activity log. */
export function ProtrackMenu({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="size-10" aria-label="ProTrack menu" data-testid="button-protrack-menu"><MoreHorizontal className="!size-5" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {children}
        {children && <DropdownMenuSeparator />}
        <DropdownMenuItem asChild>
          <Link href="/photos" data-testid="link-photos"><Camera />Received photos</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings" data-testid="link-settings"><SettingsIcon />Settings</Link>
        </DropdownMenuItem>
        {user?.role === "admin" && (
          <DropdownMenuItem asChild>
            <Link href="/audit-logs" data-testid="link-audit-logs"><ClipboardList />Activity log</Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
