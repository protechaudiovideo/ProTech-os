import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/pages/inventory-app/components/ui/dialog";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Input } from "@/pages/inventory-app/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/pages/inventory-app/components/ui/form";
import { Loader2 } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";
import { folderIcons } from "./add-folder-modal";

const addLocationSchema = z.object({
  name: z.string().min(1, "Location name is required"),
  type: z.string().default("warehouse"),
  iconColor: z.string().nullable().optional(),
});

type AddLocationFormData = z.infer<typeof addLocationSchema>;

const iconColorOptions = [
  { name: "Default", value: null },
  { name: "Blue", value: "#3b82f6" },
  { name: "Green", value: "#22c55e" },
  { name: "Purple", value: "#a855f7" },
  { name: "Orange", value: "#f97316" },
  { name: "Red", value: "#ef4444" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Indigo", value: "#6366f1" },
];

interface AddLocationModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AddLocationModal({ open, onOpenChange }: AddLocationModalProps) {
  const { toast } = useToast();

  const form = useForm<AddLocationFormData>({
    resolver: zodResolver(addLocationSchema) as unknown as Resolver<AddLocationFormData>, // zod 4 input/output types
    defaultValues: {
      name: "",
      type: "warehouse",
      iconColor: null,
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: AddLocationFormData) => {
      return apiRequest("POST", "/api/locations", {
        name: data.name,
        type: data.type,
        iconColor: data.iconColor,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      form.reset();
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to create location",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: AddLocationFormData) => {
    createMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add New Location</DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder="Location name" data-testid="input-new-location-name" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Icon</FormLabel>
                  <div className="max-h-40 overflow-y-auto rounded-md border p-2">
                    <div className="grid grid-cols-8 gap-1.5" data-testid="new-location-icon-picker">
                      {folderIcons.map((iconItem) => {
                        const IconComponent = iconItem.icon;
                        const isSelected = field.value === iconItem.name;
                        return (
                          <button
                            key={iconItem.name}
                            type="button"
                            onClick={() => field.onChange(iconItem.name)}
                            className={cn(
                              "w-8 h-8 rounded-md flex items-center justify-center transition-colors",
                              isSelected
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted hover:bg-muted/80"
                            )}
                            data-testid={`new-location-icon-${iconItem.name}`}
                          >
                            <IconComponent className="w-4 h-4" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="iconColor"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Icon Color</FormLabel>
                  <div className="flex flex-wrap gap-2">
                    {iconColorOptions.map((colorOption) => (
                      <button
                        key={colorOption.name}
                        type="button"
                        onClick={() => field.onChange(colorOption.value)}
                        className={cn(
                          "w-8 h-8 rounded-md flex items-center justify-center transition-all border",
                          (field.value === colorOption.value || (!field.value && !colorOption.value))
                            ? "ring-2 ring-primary ring-offset-2"
                            : "hover:scale-110"
                        )}
                        style={{
                          backgroundColor: colorOption.value || "hsl(var(--muted))",
                          borderColor: colorOption.value ? colorOption.value : "hsl(var(--border))",
                        }}
                        data-testid={`new-location-color-${colorOption.name.toLowerCase()}`}
                        title={colorOption.name}
                      />
                    ))}
                  </div>
                </FormItem>
              )}
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending} data-testid="button-create-location">
                {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Create"}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
