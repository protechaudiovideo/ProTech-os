import { LayoutRow } from '@/components/ui/layout-stack';
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import { Loader2, Package } from "lucide-react";
import type { Carrier, Label } from "@shared/schema/protrack";

const addPackageSchema = z.object({
  trackingNumber: z.string().min(5, "Tracking number must be at least 5 characters"),
  carrier: z.enum(["fedex", "ups", "usps", "amazon", "other"] as const),
  name: z.string().min(1, "Package name is required"),
  poNumber: z.string().min(1, "P.O. is required"),
  labelId: z.string().optional(),
});

type AddPackageFormData = z.infer<typeof addPackageSchema>;

interface AddPackageFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const carriers: { value: Carrier; label: string }[] = [
  { value: "fedex", label: "FedEx" },
  { value: "ups", label: "UPS" },
  { value: "usps", label: "USPS" },
  { value: "amazon", label: "Amazon" },
  { value: "other", label: "Other" },
];

export function AddPackageForm({ open, onOpenChange }: AddPackageFormProps) {
  const { toast } = useToast();

  const { data: labels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const form = useForm<AddPackageFormData>({
    resolver: zodResolver(addPackageSchema),
    defaultValues: {
      trackingNumber: "",
      carrier: "fedex",
      name: "",
      poNumber: "",
      labelId: "",
    },
  });

  const mutation = useMutation({
    mutationFn: async (data: AddPackageFormData) => {
      const { labelId, ...packageData } = data;
      const response = await apiRequest("POST", "/api/packages", packageData);
      const newPackage = await response.json();
      
      if (labelId) {
        // Use the correct route format with labelId in the path
        await apiRequest("POST", `/api/packages/${newPackage.id}/labels/${labelId}`);
      }
      
      return newPackage;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      form.reset();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: error.message || "Failed to add package. Please try again.",
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: AddPackageFormData) => {
    mutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm grid-rows-[auto_minmax(0,1fr)] overflow-hidden" onOpenAutoFocus={e => { if (window.matchMedia("(pointer: coarse)").matches) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-heading">
            <Package className="h-4 w-4" />
            Add Package
          </DialogTitle>
          <DialogDescription>
            All fields except Label are required.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="min-h-0 flex flex-col gap-2">
            <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-1">
            <FormField
              control={form.control}
              name="trackingNumber"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Tracking Number</FormLabel>
                  <FormControl>
                    <Input 
                      required placeholder="Enter tracking number"
                      {...field}
                      data-testid="input-tracking-number"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="carrier"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Carrier</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger data-testid="select-carrier">
                        <SelectValue placeholder="Select a carrier" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {carriers.map((carrier) => (
                        <SelectItem 
                          key={carrier.value} 
                          value={carrier.value}
                          data-testid={`option-carrier-${carrier.value}`}
                        >
                          {carrier.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Package Name</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., New Laptop" 
                      {...field}
                      data-testid="input-package-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="poNumber"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>P.O.</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., PO-12345" 
                      {...field}
                      data-testid="input-po-number"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="labelId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Label (optional)</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger data-testid="select-label">
                        <SelectValue placeholder="Select a label" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                                            {labels.map((label) => (
                        <SelectItem 
                          key={label.id} 
                          value={label.id}
                          data-testid={`option-label-${label.id}`}
                        >
                          <LayoutRow wrap={false}>
                            <div 
                              className="w-3 h-3 rounded-full" 
                              style={{ backgroundColor: label.color }}
                            />
                            {label.name}
                          </LayoutRow>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            </div>
            <div className="flex shrink-0 gap-3 border-t pt-3">
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={() => onOpenChange(false)}
                data-testid="button-cancel"
              >
                Cancel
              </Button>
              <Button 
                type="submit" 
                className="flex-1" 
                disabled={mutation.isPending}
                data-testid="button-submit-package"
              >
                {mutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Adding...
                  </>
                ) : (
                  "Track Package"
                )}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
