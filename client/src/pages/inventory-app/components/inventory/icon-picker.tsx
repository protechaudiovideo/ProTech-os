import { forwardRef, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Archive, Battery, Bell, Bluetooth, Bookmark, Box, Boxes, Briefcase, Building, Cable, Calendar,
  Camera, Check, CircuitBoard, Clipboard, Clock, Cloud, Compass, Cpu, CreditCard, Database,
  DollarSign, FileText, Film, Flag, Folder, FolderOpen, Gauge, Gift, Grid, Hammer, HardDrive,
  Headphones, Heart, Home, Image, Key, Laptop, Layers, LayoutGrid, Lightbulb, List, Lock, MapPin,
  Mic, Monitor, Moon, Music, Navigation, Package, Paintbrush, Palette, Percent, Plug, Power, Radio,
  Scissors, Server, Settings, Shield, ShoppingCart, Smartphone, Speaker, Star, Sun, Tablet, Tag,
  Thermometer, Truck, Tv, Video, Warehouse, Wifi, Wrench, Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const folderIcons = [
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

// One Tab stop per picker. Arrows only move focus: on an existing folder or
// location, pressing the button is an immediate save.
function usePickerFocus(selected: number, columns: number) {
  const [cursor, setCursor] = useState<number>();
  return (index: number) => ({
    tabIndex: (cursor ?? Math.max(0, selected)) === index ? 0 : -1,
    onFocus: () => setCursor(index),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      const buttons = event.currentTarget.parentElement!.querySelectorAll("button");
      const targets: Record<string, number> = {
        ArrowLeft: index - 1, ArrowRight: index + 1,
        ArrowUp: index - columns, ArrowDown: index + columns,
        Home: 0, End: buttons.length - 1,
      };
      if (!(event.key in targets)) return;
      event.preventDefault();
      buttons[targets[event.key]]?.focus();
    },
  });
}

type PickerProps = {
  value?: string | null;
  testPrefix?: string;
  inline?: boolean;
};

interface IconPickerProps extends PickerProps {
  kind: "folder" | "location";
  onPick: (name: string) => void;
  testId?: string;
}

export const IconPicker = forwardRef<HTMLDivElement, IconPickerProps>(function IconPicker(
  { value, onPick, kind, testId, testPrefix, inline, ...props }, ref,
) {
  const selected = folderIcons.findIndex(icon => icon.name === value);
  const focusProps = usePickerFocus(selected, 8);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The default Warehouse icon starts on row seven. Scroll just this grid.
    const scroller = grid.current?.parentElement;
    const buttons = grid.current?.querySelectorAll("button");
    const choice = buttons?.[selected];
    if (!scroller || !choice || !buttons?.[8]) return;
    const offset = choice.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (offset < 0 || offset + choice.clientHeight > scroller.clientHeight) {
      // Keep whole rows visible even when the narrow grid shrinks its buttons.
      const rowHeight = buttons[8].offsetTop - buttons[0].offsetTop;
      if (rowHeight > 0) {
        const rowsAbove = Math.floor(scroller.clientHeight / (2 * rowHeight));
        scroller.scrollTop = Math.max(0, Math.floor(selected / 8) - rowsAbove) * rowHeight;
      }
    }
  }, [selected]);

  return (
    <div ref={ref} {...props} className={cn("overflow-y-auto", inline ? "max-h-[6.75rem]" : [
      "rounded-md border px-2 py-1.5", kind === "folder" ? "max-h-48" : "max-h-40",
    ])}>
      <div ref={grid} role="group" aria-label={kind === "folder" ? "Folder icon" : "Location icon"} data-testid={testId}
        className="grid grid-cols-8 justify-items-center gap-1.5 max-[360px]:gap-x-1">
        {folderIcons.map(({ name, icon: Icon }, index) => {
          const title = name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");
          return (
            <Button key={name} type="button" variant={index === selected ? "default" : "outline"} size="icon"
              data-tap="inline" className="h-auto w-8 max-w-full aspect-square p-0"
              style={{ outlineOffset: -2 }} aria-label={title} title={title} aria-pressed={index === selected}
              data-testid={testPrefix && testPrefix + name} onClick={() => onPick(name)} {...focusProps(index)}>
              <Icon aria-hidden="true" />
            </Button>
          );
        })}
      </div>
    </div>
  );
});

interface IconColorProps extends PickerProps {
  onPick: (color: string | null) => void;
}

export const IconColors = forwardRef<HTMLDivElement, IconColorProps>(
  function IconColors({ value, onPick, testPrefix, inline, ...props }, ref) {
    const selected = iconColorOptions.findIndex(option => option.value === (value || null));
    const focusProps = usePickerFocus(selected, 9);
    return (
      <div ref={ref} role="group" aria-label="Icon color" {...props}
        className="grid grid-cols-9 justify-items-center gap-1.5 max-[360px]:gap-x-0.5">
        {iconColorOptions.map(({ name, value: color }, index) => (
          <Button key={name} type="button" variant="outline" size="icon" data-tap="inline"
            className={cn("h-auto max-w-full aspect-square p-0 border", inline ? "w-6" : "w-8")}
            style={{ backgroundColor: color || "hsl(var(--muted))", borderColor: color || "hsl(var(--border))" }}
            title={name} aria-label={name} aria-pressed={index === selected}
            data-testid={testPrefix && testPrefix + name.toLowerCase()} onClick={() => onPick(color)} {...focusProps(index)}>
            {index === selected && <Check className="rounded-full bg-background text-foreground p-0.5" aria-hidden="true" />}
          </Button>
        ))}
      </div>
    );
  }
);

export function InlineIconPicker({ kind, value, onPick, testPrefix, color, onColor }: IconPickerProps & {
  color?: string | null;
  onColor: IconColorProps["onPick"];
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Choose Icon</p>
      <IconPicker inline kind={kind} value={value} onPick={onPick} testPrefix={testPrefix} />
      <div className="border-t pt-3">
        <p className="text-sm font-medium mb-2">Color</p>
        <IconColors inline value={color} onPick={onColor} />
      </div>
    </div>
  );
}
