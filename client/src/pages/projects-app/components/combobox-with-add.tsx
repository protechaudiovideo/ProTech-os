import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/pages/projects-app/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/pages/projects-app/components/ui/dialog";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Label } from "@/pages/projects-app/components/ui/label";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import type { DropdownOption } from "@shared/schema/projects";

interface ComboboxWithAddProps {
  options: DropdownOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  optionType: string;
  "data-testid"?: string;
}

export function ComboboxWithAdd({
  options,
  value,
  onValueChange,
  placeholder = "Select...",
  optionType,
  "data-testid": testId,
}: ComboboxWithAddProps) {
  const [open, setOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newOptionValue, setNewOptionValue] = useState("");
  const { toast } = useToast();

  const createMutation = useMutation({
    mutationFn: async (newValue: string) => {
      return apiRequest("POST", "/api/dropdown-options", {
        type: optionType,
        value: newValue,
        isActive: true,
      });
    },
    onSuccess: async (_data, newValue) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/dropdown-options"] });
      toast({
        title: "Option added",
        description: `"${newValue}" has been added.`,
      });
      onValueChange(newValue);
      setDialogOpen(false);
      setNewOptionValue("");
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to add option. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleAddNew = () => {
    if (newOptionValue.trim()) {
      createMutation.mutate(newOptionValue.trim());
    }
  };

  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="w-full justify-between font-normal"
            data-testid={testId}
          >
            {selectedOption ? selectedOption.value : placeholder}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[200px] p-0">
          <Command>
            <CommandInput placeholder="Search..." />
            <CommandList>
              <CommandEmpty>No options found.</CommandEmpty>
              <CommandGroup>
                {options.map((opt) => (
                  <CommandItem
                    key={opt.id}
                    value={opt.value}
                    onSelect={() => {
                      onValueChange(opt.value);
                      setOpen(false);
                    }}
                    data-testid={`option-${opt.value.toLowerCase().replace(/\s+/g, "-")}`}
                  >
                    <Check
                      className={cn(
                        "mr-2 h-4 w-4",
                        value === opt.value ? "opacity-100" : "opacity-0"
                      )}
                    />
                    {opt.value}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup>
                <CommandItem
                  onSelect={() => {
                    setOpen(false);
                    setDialogOpen(true);
                  }}
                  data-testid="button-add-new-option"
                >
                  <Plus className="mr-2 h-4 w-4" />
                  Add new option
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-[350px]">
          <DialogHeader>
            <DialogTitle>Add New Option</DialogTitle>
            <DialogDescription>
              Add a new option for {optionType.replace(/_/g, " ")}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="new-option-value">Value</Label>
              <Input
                id="new-option-value"
                value={newOptionValue}
                onChange={(e) => setNewOptionValue(e.target.value)}
                placeholder="Enter new option..."
                data-testid="input-new-option-value"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddNew();
                  }
                }}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDialogOpen(false)}
              data-testid="button-cancel-add-option"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleAddNew}
              disabled={!newOptionValue.trim() || createMutation.isPending}
              data-testid="button-confirm-add-option"
            >
              Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
