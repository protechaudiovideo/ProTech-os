import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export function SkeletonCard() {
  return (
    <Card>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-7 w-7 rounded-md" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-24" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 pl-[38px]">
          <div className="flex gap-1">
            <Skeleton className="h-1 w-4 rounded-full" />
            <Skeleton className="h-1 w-4 rounded-full" />
            <Skeleton className="h-1 w-4 rounded-full" />
            <Skeleton className="h-1 w-4 rounded-full" />
          </div>
          <Skeleton className="h-5 w-16 rounded-md" />
        </div>
      </CardContent>
    </Card>
  );
}

export function SkeletonStats() {
  return (
    <div className="flex gap-1 overflow-hidden">
      {[56, 72, 84, 112, 84].map((w, i) => (
        <Skeleton key={i} className="h-7 shrink-0 rounded-full" style={{ width: w }} />
      ))}
    </div>
  );
}
