import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/pages/projects-app/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/pages/projects-app/components/ui/form";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Textarea } from "@/pages/projects-app/components/ui/textarea";
import { Button } from "@/pages/projects-app/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/pages/projects-app/components/ui/radio-group";
import { Label } from "@/pages/projects-app/components/ui/label";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { Loader2, FileText, Sparkles } from "lucide-react";

const createProjectSchema = z.object({
  name: z.string().min(1, "Project name is required").max(255),
  clientName: z.string().max(255).optional(),
  siteAddress: z.string().optional(),
  notes: z.string().optional(),
  projectDate: z.string().optional(),
});

type CreateProjectForm = z.infer<typeof createProjectSchema>;

interface CreateProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateProjectDialog({ open, onOpenChange }: CreateProjectDialogProps) {
  const { toast } = useToast();
  const [createType, setCreateType] = useState<"blank" | "template">("blank");

  const form = useForm<CreateProjectForm>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: {
      name: "",
      clientName: "",
      siteAddress: "",
      notes: "",
      projectDate: "",
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: CreateProjectForm & { fromTemplate: boolean }) => {
      return apiRequest("POST", "/api/projects", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project created",
        description: "Your new project has been created successfully.",
      });
      form.reset();
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Error",
        description: "Failed to create project. Please try again.",
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: CreateProjectForm) => {
    createMutation.mutate({
      ...data,
      fromTemplate: createType === "template",
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Create New Project</DialogTitle>
          <DialogDescription>
            Start a new project from scratch or use the master template.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="space-y-3">
              <Label>Project Type</Label>
              <RadioGroup
                value={createType}
                onValueChange={(v) => setCreateType(v as "blank" | "template")}
                className="grid grid-cols-2 gap-3"
              >
                <Label
                  htmlFor="blank"
                  className={`flex flex-col items-center justify-center gap-2 rounded-md border-2 p-4 cursor-pointer transition-colors ${
                    createType === "blank" ? "border-primary bg-primary/5" : "border-border"
                  }`}
                >
                  <RadioGroupItem value="blank" id="blank" className="sr-only" />
                  <Sparkles className="h-6 w-6" />
                  <span className="text-sm font-medium">Blank Project</span>
                  <span className="text-xs text-muted-foreground text-center">
                    Start fresh with no items
                  </span>
                </Label>
                <Label
                  htmlFor="template"
                  className={`flex flex-col items-center justify-center gap-2 rounded-md border-2 p-4 cursor-pointer transition-colors ${
                    createType === "template" ? "border-primary bg-primary/5" : "border-border"
                  }`}
                >
                  <RadioGroupItem value="template" id="template" className="sr-only" />
                  <FileText className="h-6 w-6" />
                  <span className="text-sm font-medium">From Template</span>
                  <span className="text-xs text-muted-foreground text-center">
                    Use master checklist template
                  </span>
                </Label>
              </RadioGroup>
            </div>

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Project Name *</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., Smith Residence AV Install" 
                      {...field} 
                      data-testid="input-project-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="clientName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Client Name</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., John Smith" 
                      {...field} 
                      data-testid="input-client-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="siteAddress"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Site Address</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., 123 Main St, City, State" 
                      {...field} 
                      data-testid="input-site-address"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="projectDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Project Date</FormLabel>
                  <FormControl>
                    <Input 
                      type="date" 
                      {...field} 
                      data-testid="input-project-date"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes</FormLabel>
                  <FormControl>
                    <Textarea 
                      placeholder="Add any project notes..." 
                      className="resize-none" 
                      rows={3}
                      {...field} 
                      data-testid="input-project-notes"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button 
                type="button" 
                variant="outline" 
                onClick={() => onOpenChange(false)}
                data-testid="button-cancel-create"
              >
                Cancel
              </Button>
              <Button 
                type="submit" 
                disabled={createMutation.isPending}
                data-testid="button-create-project-submit"
              >
                {createMutation.isPending && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Create Project
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
