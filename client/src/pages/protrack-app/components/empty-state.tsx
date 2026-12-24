import { Package, PartyPopper, Inbox } from "lucide-react";

interface EmptyStateProps {
  type: "no-packages" | "all-delivered" | "no-results";
}

export function EmptyState({ type }: EmptyStateProps) {
  if (type === "all-delivered") {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
        <div className="h-40 w-40 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mb-6">
          <PartyPopper className="h-20 w-20 text-green-600 dark:text-green-400" />
        </div>
        <h3 className="font-heading text-xl font-semibold mb-2">All Packages Delivered!</h3>
        <p className="text-muted-foreground max-w-sm">
          All your tracked packages have been delivered. Add a new package to start tracking.
        </p>
      </div>
    );
  }

  if (type === "no-results") {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
        <div className="h-32 w-32 rounded-full bg-muted flex items-center justify-center mb-6">
          <Inbox className="h-16 w-16 text-muted-foreground" />
        </div>
        <h3 className="font-heading text-xl font-semibold mb-2">No Results Found</h3>
        <p className="text-muted-foreground max-w-sm">
          No packages match your current filters. Try adjusting your search criteria.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="h-40 w-40 rounded-full bg-muted flex items-center justify-center mb-6">
        <Package className="h-20 w-20 text-muted-foreground" />
      </div>
      <h3 className="font-heading text-xl font-semibold mb-2">No Packages Yet</h3>
      <p className="text-muted-foreground max-w-sm mb-6">
        Start tracking your first package by entering a tracking number or connecting your email.
      </p>
    </div>
  );
}
