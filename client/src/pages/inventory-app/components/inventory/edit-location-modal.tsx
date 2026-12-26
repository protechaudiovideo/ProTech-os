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
import { Loader2, Trash2 } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { IconPicker, IconColors } from "./icon-picker";
import type { Location } from "@shared/schema/inventory";

const editLocationSchema = z.object({
  name: z.string().min(1, "Location name is required"),
  type: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type EditLocationFormData = z.infer<typeof editLocationSchema>;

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
                  <FormControl>
                    <IconPicker kind="location" testId="edit-location-icon-picker" testPrefix="edit-location-icon-"
                      value={field.value} onPick={field.onChange} />
                  </FormControl>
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
                    <IconColors testPrefix="edit-location-color-"
                      value={field.value} onPick={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />

            <div className="flex items-center justify-between pt-2">
              {onDelete && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onDelete}
                  tone="destructive" className="hover:text-destructive"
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
                <Button type="submit" disabled={updateMutation.isPending} data-testid="button-save-location"
                  aria-label={updateMutation.isPending ? "Saving location" : undefined}>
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
