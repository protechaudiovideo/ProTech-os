import { useEffect } from "react";
import { useForm } from "react-hook-form";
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
import { Loader2, Trash2 } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Location } from "@shared/schema/inventory";
import { folderIcons, getFolderIcon } from "./add-folder-modal";

const editLocationSchema = z.object({
  name: z.string().min(1, "Location name is required"),
  type: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type EditLocationFormData = z.infer<typeof editLocationSchema>;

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

interface EditLocationModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  location: Location;
  onDelete?: () => void;
}

export function EditLocationModal({ open, onOpenChange, location, onDelete }: EditLocationModalProps) {
  const { toast } = useToast();

  const form = useForm<EditLocationFormData>({
    resolver: zodResolver(editLocationSchema),
    defaultValues: {
      name: location.name,
      type: location.type ?? "warehouse",
      iconColor: location.iconColor ?? null,
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        name: location.name,
        type: location.type ?? "warehouse",
        iconColor: location.iconColor ?? null,
      });
    }
  }, [open, location, form]);

  const updateMutation = useMutation({
    mutationFn: async (data: EditLocationFormData) => {
      return apiRequest("PATCH", `/api/locations/${location.id}`, {
        name: data.name,
        type: data.type,
        iconColor: data.iconColor,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to update location",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: EditLocationFormData) => {
    updateMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Location</DialogTitle>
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
                    <Input {...field} data-testid="input-edit-location-name" />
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
                    <div className="grid grid-cols-8 gap-1.5" data-testid="edit-location-icon-picker">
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
                            data-testid={`edit-location-icon-${iconItem.name}`}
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
                        data-testid={`edit-location-color-${colorOption.name.toLowerCase()}`}
                        title={colorOption.name}
                      />
                    ))}
                  </div>
                </FormItem>
              )}
            />

            <div className="flex items-center justify-between pt-2">
              {onDelete && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onDelete}
                  className="text-destructive hover:text-destructive"
                  data-testid="button-delete-location"
                >
                  <Trash2 className="w-4 h-4 mr-2" />
                  Delete
                </Button>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={updateMutation.isPending} data-testid="button-save-location">
                  {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
                </Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
