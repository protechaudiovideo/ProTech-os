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
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Loader2 } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { IconPicker, IconColors } from "./icon-picker";
import type { Folder as FolderType } from "@shared/schema/inventory";

const editFolderSchema = z.object({
  name: z.string().min(1, "Folder name is required"),
  icon: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type EditFolderFormData = z.infer<typeof editFolderSchema>;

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
                    <Input {...field} placeholder="Enter folder name" density="prominent" data-testid="input-edit-folder-name" autoFocus />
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
                      <IconPicker kind="folder" testId="edit-icon-picker" testPrefix="edit-icon-option-"
                        value={field.value} onPick={field.onChange} />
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
                      <IconColors testPrefix="edit-folder-icon-color-"
                        value={field.value} onPick={field.onChange} />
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
