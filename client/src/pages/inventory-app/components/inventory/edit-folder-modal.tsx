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
import { Loader2 } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";
import type { Folder as FolderType } from "@shared/schema/inventory";
import { folderIcons } from "./add-folder-modal";

const editFolderSchema = z.object({
  name: z.string().min(1, "Folder name is required"),
  icon: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type EditFolderFormData = z.infer<typeof editFolderSchema>;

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

interface EditFolderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folder: FolderType;
}

export function EditFolderModal({ open, onOpenChange, folder }: EditFolderModalProps) {
  const { toast } = useToast();

  const form = useForm<EditFolderFormData>({
    resolver: zodResolver(editFolderSchema),
    defaultValues: {
      name: folder.name,
      icon: folder.icon ?? "folder",
      iconColor: folder.iconColor ?? null,
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        name: folder.name,
        icon: folder.icon ?? "folder",
        iconColor: folder.iconColor ?? null,
      });
    }
  }, [open, folder, form]);

  const updateMutation = useMutation({
    mutationFn: async (data: EditFolderFormData) => {
      const payload: { name: string; icon?: string | null; iconColor?: string | null } = { name: data.name };
      const originalIcon = folder.icon ?? "folder";
      if (data.icon !== originalIcon) {
        payload.icon = data.icon || null;
      }
      if (data.iconColor !== folder.iconColor) {
        payload.iconColor = data.iconColor || null;
      }
      return apiRequest("PATCH", `/api/folders/${folder.id}`, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ 
        predicate: (query) => {
          const key = query.queryKey[0];
          return typeof key === "string" && key.startsWith("/api/folders");
        }
      });
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to update folder",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: EditFolderFormData) => {
    updateMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Folder</DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Folder Name</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder="Enter folder name" className="h-10" data-testid="input-edit-folder-name" autoFocus />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="flex gap-4 flex-wrap">
              <FormField
                control={form.control}
                name="icon"
                render={({ field }) => (
                  <FormItem className="flex-1 min-w-[200px]">
                    <FormLabel>Icon</FormLabel>
                    <FormControl>
                      <div className="max-h-48 overflow-y-auto rounded-md border p-2">
                        <div className="grid grid-cols-8 gap-1.5" data-testid="edit-icon-picker">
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
                                data-testid={`edit-icon-option-${iconItem.name}`}
                              >
                                <IconComponent className="w-4 h-4" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="iconColor"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Icon Color</FormLabel>
                    <FormControl>
                      <div className="flex flex-wrap gap-1.5">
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
                            data-testid={`edit-folder-icon-color-${colorOption.name.toLowerCase()}`}
                            title={colorOption.name}
                          />
                        ))}
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel-edit-folder">
                Cancel
              </Button>
              <Button type="submit" disabled={updateMutation.isPending} data-testid="button-save-edit-folder">
                {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                Save Changes
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
