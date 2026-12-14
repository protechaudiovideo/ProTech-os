// Inventory's frame inside the ProTech OS shell (D-45 redesign). The module's own floating bars are retired: on phones
// the shell's bottom tab bar is the way around and each page registers its "Add item" as the + button (useFab); on
// desktop the same action is the page header's primary button. Select mode is a "Select" button in each page header,
// with the bulk actions in a bottom action bar (components/inventory/select-bar.tsx). What stays here: the module's
// section tabs, the global Add item form, and the swipe-back gesture.
import type { ReactNode } from "react";
import { useEffect } from "react";
import { useLocation } from "wouter";
import { FileText, Package, Settings, TrendingDown } from "lucide-react";
import { ModuleTabs } from "@/components/page-chrome";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { AddItemModal } from "@/pages/inventory-app/components/inventory/add-item-modal";

export function MainLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { selectMode, setSelectMode } = useSelection();
  const { isAddItemOpen, closeAddItem } = useAddItem();
  const [location] = useLocation();

  const rootPages = ["/", "/low-stock", "/logs", "/settings"];
  useSwipeBack({ onSwipeAtRoot: () => undefined, isAtRoot: rootPages.includes(location), edgeWidth: 50, minSwipeDistance: 60 });

  // Select mode belongs to the page it was turned on in.
  useEffect(() => {
    if (selectMode) setSelectMode(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  const browsing = location === "/" || location.startsWith("/location") || location.startsWith("/item");
  return (
    <div className="flex min-h-0 flex-col" data-testid="inventory-frame">
      <ModuleTabs
        bleed
        label="Inventory sections"
        tabs={[
          { href: "/", label: "Items", icon: Package, testId: "nav-inventory", active: browsing },
          { href: "/low-stock", label: "Low stock", icon: TrendingDown, testId: "nav-low-stock" },
          { href: "/logs", label: "Activity", icon: FileText, testId: "nav-logs" },
        ]}
        more={user?.role === "admin" ? [{ href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" }] : []}
        moreAriaLabel="More Inventory pages"
      />
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <AddItemModal open={isAddItemOpen} onOpenChange={(open) => !open && closeAddItem()} />
    </div>
  );
}
