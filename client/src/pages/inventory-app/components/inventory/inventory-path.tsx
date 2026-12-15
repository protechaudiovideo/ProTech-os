import type { ReactNode } from "react";
import { ChevronRight, Folder, MoreHorizontal } from "lucide-react";
import { Link } from "wouter";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Part = { name: string; href?: string };

// Each path sticks only inside its folder. The next folder pushes it away
// without a scroll handler or a second copy of the navigation.
export function InventoryPath({ parts, leading, trailing, currentTestId }: {
  parts: Part[];
  leading?: ReactNode;
  trailing?: ReactNode;
  currentTestId?: string;
}) {
  if (!parts.length) return null;
  const parents = parts.slice(0, -1);
  const current = parts[parts.length - 1];
  const root = parents[0];
  const label = parts.map(part => part.name).join(" › ");
  const separator = <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;

  return (
    <nav data-inventory-path="" aria-label={label}
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-10 -mx-4 flex h-10 min-w-0 items-center gap-1 border-b border-line/60 bg-background/95 px-4 text-[13px] backdrop-blur-xl md:hidden">
      {leading ?? <Folder aria-hidden className="mr-1 size-4 shrink-0 text-primary" />}
      {root && <>
        {root.href ? (
          <Link href={root.href} title={root.name} className="max-w-[37%] shrink truncate py-2.5 font-medium text-brand-ink">{root.name}</Link>
        ) : <span className="max-w-[37%] truncate text-muted-foreground">{root.name}</span>}
        {separator}
      </>}
      {parents.length > 1 && <>
        <DropdownMenu>
          <DropdownMenuTrigger className="grid size-10 shrink-0 place-items-center rounded-full text-primary" aria-label="Parent folders">
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[80vw]">
            {parents.slice(1).map((part, index) => part.href ? (
              <DropdownMenuItem key={index} asChild>
                <Link className="min-h-11 [overflow-wrap:anywhere]" href={part.href}>{part.name}</Link>
              </DropdownMenuItem>
            ) : <DropdownMenuItem key={index} disabled>{part.name}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        {separator}
      </>}
      {current.href ? (
        <Link href={current.href} title={current.name} data-testid={currentTestId}
          className="min-w-0 flex-1 truncate py-2.5 font-semibold">{current.name}</Link>
      ) : (
        <h1 aria-current="page" title={current.name} data-testid={currentTestId}
          className="min-w-0 flex-1 truncate font-semibold">{current.name}</h1>
      )}
      {trailing}
    </nav>
  );
}
