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
import {
  Loader2,
  Folder,
  Box,
  Wrench,
  Cable,
  Cpu,
  HardDrive,
  Monitor,
  Speaker,
  Mic,
  Camera,
  Lightbulb,
  Zap,
  Settings,
  Package,
  Archive,
  Boxes,
  CircuitBoard,
  Plug,
  Radio,
  Tv,
  Headphones,
  Truck,
  Briefcase,
  Warehouse,
  Building,
  Home,
  MapPin,
  Navigation,
  Compass,
  Flag,
  Star,
  Heart,
  Shield,
  Lock,
  Key,
  Hammer,
  Scissors,
  Paintbrush,
  Palette,
  Music,
  Video,
  Film,
  Image,
  Smartphone,
  Tablet,
  Laptop,
  Server,
  Database,
  Cloud,
  Wifi,
  Bluetooth,
  Battery,
  Power,
  Sun,
  Moon,
  Thermometer,
  Gauge,
  Clock,
  Calendar,
  Bell,
  Gift,
  ShoppingCart,
  CreditCard,
  DollarSign,
  Percent,
  Tag,
  Bookmark,
  FileText,
  Clipboard,
  FolderOpen,
  Layers,
  Grid,
  List,
  LayoutGrid,
} from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { cn } from "@/pages/inventory-app/lib/utils";

export const folderIcons = [
  { name: "folder", icon: Folder },
  { name: "folder-open", icon: FolderOpen },
  { name: "van", icon: Truck },
  { name: "packout", icon: Briefcase },
  { name: "box", icon: Box },
  { name: "package", icon: Package },
  { name: "archive", icon: Archive },
  { name: "boxes", icon: Boxes },
  { name: "layers", icon: Layers },
  { name: "grid", icon: Grid },
  { name: "list", icon: List },
  { name: "layout-grid", icon: LayoutGrid },
  { name: "wrench", icon: Wrench },
  { name: "hammer", icon: Hammer },
  { name: "settings", icon: Settings },
  { name: "cable", icon: Cable },
  { name: "plug", icon: Plug },
  { name: "cpu", icon: Cpu },
  { name: "circuit-board", icon: CircuitBoard },
  { name: "hard-drive", icon: HardDrive },
  { name: "server", icon: Server },
  { name: "database", icon: Database },
  { name: "cloud", icon: Cloud },
  { name: "monitor", icon: Monitor },
  { name: "tv", icon: Tv },
  { name: "laptop", icon: Laptop },
  { name: "tablet", icon: Tablet },
  { name: "smartphone", icon: Smartphone },
  { name: "speaker", icon: Speaker },
  { name: "headphones", icon: Headphones },
  { name: "mic", icon: Mic },
  { name: "camera", icon: Camera },
  { name: "video", icon: Video },
  { name: "film", icon: Film },
  { name: "image", icon: Image },
  { name: "radio", icon: Radio },
  { name: "music", icon: Music },
  { name: "wifi", icon: Wifi },
  { name: "bluetooth", icon: Bluetooth },
  { name: "battery", icon: Battery },
  { name: "power", icon: Power },
  { name: "lightbulb", icon: Lightbulb },
  { name: "zap", icon: Zap },
  { name: "sun", icon: Sun },
  { name: "moon", icon: Moon },
  { name: "thermometer", icon: Thermometer },
  { name: "gauge", icon: Gauge },
  { name: "truck", icon: Truck },
  { name: "briefcase", icon: Briefcase },
  { name: "warehouse", icon: Warehouse },
  { name: "building", icon: Building },
  { name: "home", icon: Home },
  { name: "map-pin", icon: MapPin },
  { name: "navigation", icon: Navigation },
  { name: "compass", icon: Compass },
  { name: "flag", icon: Flag },
  { name: "star", icon: Star },
  { name: "heart", icon: Heart },
  { name: "shield", icon: Shield },
  { name: "lock", icon: Lock },
  { name: "key", icon: Key },
  { name: "scissors", icon: Scissors },
  { name: "paintbrush", icon: Paintbrush },
  { name: "palette", icon: Palette },
  { name: "clock", icon: Clock },
  { name: "calendar", icon: Calendar },
  { name: "bell", icon: Bell },
  { name: "gift", icon: Gift },
  { name: "shopping-cart", icon: ShoppingCart },
  { name: "credit-card", icon: CreditCard },
  { name: "dollar-sign", icon: DollarSign },
  { name: "percent", icon: Percent },
  { name: "tag", icon: Tag },
  { name: "bookmark", icon: Bookmark },
  { name: "file-text", icon: FileText },
  { name: "clipboard", icon: Clipboard },
];

export const getFolderIcon = (iconName: string | null | undefined) => {
  if (!iconName) return Folder;
  const found = folderIcons.find((i) => i.name === iconName);
  return found?.icon || Folder;
};

const addFolderSchema = z.object({
  name: z.string().min(1, "Folder name is required"),
  icon: z.string().optional(),
  iconColor: z.string().nullable().optional(),
});

type AddFolderFormData = z.infer<typeof addFolderSchema>;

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

  const selectedIcon = form.watch("icon") || "folder";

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
                    <Input {...field} placeholder="Enter folder name" className="h-10" data-testid="input-folder-name" autoFocus />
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
                        <div className="grid grid-cols-8 gap-1.5" data-testid="icon-picker">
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
                                data-testid={`icon-option-${iconItem.name}`}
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
                            data-testid={`folder-icon-color-${colorOption.name.toLowerCase()}`}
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
