import { useCallback, useEffect, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";

// Only remember exceptions to the page default. Filtered results start open
// and never overwrite the person's choices in the full list.
export function useGroupDisclosure(defaultOpen: boolean, filterKey?: string) {
  const [normal, setNormal] = useState(() => new Set<string>());
  const [filtered, setFiltered] = useState(() => new Set<string>());
  useEffect(() => setFiltered(new Set()), [filterKey]);
  const openByDefault = defaultOpen || !!filterKey;
  const exceptions = filterKey ? filtered : normal;
  const setExceptions = filterKey ? setFiltered : setNormal;
  const isOpen = (key: string) => openByDefault !== exceptions.has(key);

  const setOpen = useCallback((keys: string[], open: boolean) => {
    setExceptions(previous => {
      const next = new Set(previous);
      for (const key of keys) {
        if (open === openByDefault) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }, [openByDefault, setExceptions]);

  return { isOpen, setOpen };
}

export function ToggleAllGroups({ keys, groups }: { keys: string[]; groups: ReturnType<typeof useGroupDisclosure> }) {
  if (!keys.length) return null;
  const open = keys.every(groups.isOpen);
  const Icon = open ? ChevronsDownUp : ChevronsUpDown;
  return (
    <button type="button" data-testid="button-toggle-all-groups"
      className="-my-2 inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-1 text-xs font-medium text-primary hover:bg-muted"
      onClick={() => groups.setOpen(keys, !open)}>
      <Icon className="size-4" aria-hidden />
      {open ? "Collapse all" : "Expand all"}
    </button>
  );
}
