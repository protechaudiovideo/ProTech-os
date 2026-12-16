import { useAuth } from "@/pages/inventory-app/lib/auth";
import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export function useInventoryExport() {
  const { user } = useAuth();
  const { toast } = useToast();
  return async () => {
    if (user?.role !== "admin") return;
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
}
