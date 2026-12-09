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

const addGroupSchema = z.object({
  name: z.string().min(1, "Group name is required"),
});

type AddGroupFormData = z.infer<typeof addGroupSchema>;

interface AddGroupModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folderId: string;
}

export function AddGroupModal({ open, onOpenChange, folderId }: AddGroupModalProps) {
  const { toast } = useToast();

  const form = useForm<AddGroupFormData>({
    resolver: zodResolver(addGroupSchema),
    defaultValues: {
      name: "",
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: AddGroupFormData) => {
      const payload = {
        name: data.name,
        folderId,
      };
      return apiRequest("POST", "/api/folder-groups", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      form.reset();
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to create group",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: AddGroupFormData) => {
    createMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Group</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Group Name</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="Enter group name"
                      {...field}
                      data-testid="input-group-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                data-testid="button-cancel-group"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createMutation.isPending}
                data-testid="button-submit-group"
              >
                {createMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : null}
                Add Group
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
