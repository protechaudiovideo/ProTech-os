import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import type { Item } from "@shared/schema/projects";
import { cn } from "@/pages/projects-app/lib/utils";
import { Button } from "@/pages/projects-app/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/pages/projects-app/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/pages/projects-app/components/ui/popover";

interface LocationComboboxProps {
  projectId: string;
  value: string;
  onValueChange: (value: string) => void;
  "data-testid"?: string;
}

const sortNames = (values: Iterable<string>) =>
  Array.from(values).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

/**
 * Room picker for an item's Location. Lists rooms already used on this
 * project first, then every room imported from D-Tools. Typing a name that
 * is not in the list offers to use it as a new room.
 */
export function LocationCombobox({ projectId, value, onValueChange, "data-testid": testId }: LocationComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const { data: importedLocations = [] } = useQuery<string[]>({
    queryKey: ["/api/item-locations"],
  });
  const { data: projectItems = [] } = useQuery<Item[]>({
    queryKey: ["/api/projects", projectId, "items"],
    enabled: !!projectId,
  });

  const { projectRooms, otherRooms } = useMemo(() => {
    const project = new Map<string, string>();
    for (const item of projectItems) {
      const name = item.location?.trim();
      if (name) project.set(name.toLowerCase(), name);
    }
    const other = new Map<string, string>();
    for (const name of importedLocations) {
      const key = name.toLowerCase();
      if (!project.has(key)) other.set(key, name);
    }
    return { projectRooms: sortNames(project.values()), otherRooms: sortNames(other.values()) };
  }, [projectItems, importedLocations]);

  const typed = search.trim();
  const typedExists = typed !== "" &&
    [...projectRooms, ...otherRooms].some(name => name.toLowerCase() === typed.toLowerCase());

  const choose = (next: string) => {
    onValueChange(next);
    setOpen(false);
    setSearch("");
  };

  const renderOption = (name: string) => (
    <CommandItem
      key={name}
      value={name}
      onSelect={() => choose(name)}
      data-testid={`option-location-${name.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <Check className={cn("mr-2 h-4 w-4", value === name ? "opacity-100" : "opacity-0")} />
      {name}
    </CommandItem>
  );

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch(""); }}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
          data-testid={testId}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value || "Select or type a room"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] min-w-[240px] p-0" align="start">
        <Command>
          <CommandInput
            placeholder="Search or type a new room..."
            value={search}
            onValueChange={setSearch}
            onKeyDown={(event) => {
              // Enter with no highlighted match adds the typed room directly.
              if (event.key === "Enter" && typed && !typedExists) {
                event.preventDefault();
                choose(typed);
              }
            }}
            data-testid="input-location-search"
          />
          <CommandList>
            {typed && !typedExists && (
              <CommandGroup>
                <CommandItem
                  value={`__add__ ${typed}`}
                  onSelect={() => choose(typed)}
                  data-testid="button-add-location"
                >
                  <Plus className="mr-2 h-4 w-4" />
                  Add "{typed}"
                </CommandItem>
              </CommandGroup>
            )}
            <CommandEmpty>No rooms found.</CommandEmpty>
            {projectRooms.length > 0 && (
              <CommandGroup heading="This project">
                {projectRooms.map(renderOption)}
              </CommandGroup>
            )}
            {otherRooms.length > 0 && (
              <CommandGroup heading="Other D-Tools rooms">
                {otherRooms.map(renderOption)}
              </CommandGroup>
            )}
            {value && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    value="__clear__"
                    onSelect={() => choose("")}
                    className="text-muted-foreground"
                    data-testid="button-clear-location"
                  >
                    Clear location
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
