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

export { getFolderIcon } from "./icon-picker";

const addFolderSchema = z.object({
  name: z.string().min(1, "Folder name is required"),
  icon: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type AddFolderFormData = z.infer<typeof addFolderSchema>;

interface AddFolderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  parentFolderId?: string | null;
}

export function AddFolderModal({ open, onOpenChange, locationId, parentFolderId }: AddFolderModalProps) {
  const { toast } = useToast();

  const form = useForm<AddFolderFormData>({
    resolver: zodResolver(addFolderSchema),
    defaultValues: {
      name: "",
      icon: "folder",
      iconColor: null,
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: AddFolderFormData) => {
      const payload = {
        name: data.name,
        icon: data.icon || null,
        iconColor: data.iconColor || null,
        locationId,
        parentFolderId: parentFolderId || null,
      };
      return apiRequest("POST", "/api/folders", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
      form.reset();
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to create folder",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: AddFolderFormData) => {
    createMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{parentFolderId ? "Add Subfolder" : "Add Folder"}</DialogTitle>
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
                    <Input {...field} placeholder="Enter folder name" density="prominent" data-testid="input-folder-name" autoFocus />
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
                      <IconPicker kind="folder" testId="icon-picker" testPrefix="icon-option-"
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
                      <IconColors testPrefix="folder-icon-color-"
                        value={field.value} onPick={field.onChange} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel-folder">
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending} data-testid="button-save-folder">
                {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                Create Folder
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
