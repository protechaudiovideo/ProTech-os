import {
  AudioLines, Boxes, Cable, Camera, Clock, ClipboardList, DraftingCompass, FileText, FolderKanban, FolderOpen, GraduationCap, Inbox, Landmark, LifeBuoy, MessageSquare, Package, PenLine,
  Server, ShoppingCart, Speaker, Ticket, Users, Square, type LucideProps,
} from 'lucide-react';

const ICONS = { AudioLines, Boxes, Cable, Camera, Clock, ClipboardList, DraftingCompass, FileText, FolderKanban, FolderOpen, GraduationCap, Inbox, Landmark, LifeBuoy, MessageSquare, Package, PenLine, Server, ShoppingCart, Speaker, Ticket, Users };

export function ModuleIcon({ name, ...props }: { name: string } & LucideProps) {
  const Icon = ICONS[name as keyof typeof ICONS] ?? Square;
  return <Icon {...props} />;
}
