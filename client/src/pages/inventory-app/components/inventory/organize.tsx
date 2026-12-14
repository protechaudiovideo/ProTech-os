// Organizing folders, groups and sections in select mode (INV-015, INV-018, INV-019, INV-020, INV-030). A plain tap
// on a folder row opens it; with Select on, each folder row instead offers rename (tap the name), recolor and icon
// (tap the icon), reorder (up and down) and delete (with a confirm that names the folder). Groups and sections get the
// same controls in their headers. Composed in the module: the ds ListRow is a single tap target by design, so these
// editing rows are their own <li>s styled like it.
import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";
import { BottomSheet, IconButton } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { Folder } from "@shared/schema/inventory";
import { apiRequest, queryClient } from "@/pages/inventory-app/lib/queryClient";
import { FOLDER_COLORS } from "@/pages/inventory-app/lib/stock";
import { folderIcons } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { FolderLead } from "@/pages/inventory-app/components/inventory/rows";

export function invalidateInventory() {
  queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/") });
}

function useFail(title: string) {
  const { toast } = useToast();
  return (error: Error) => toast({ title, description: error.message, variant: "destructive" });
}

/** Icon and colour choices for a folder or a location (the colours are the presets the app has always offered). */
export function IconColorPicker({ icon, color, onIcon, onColor }: { icon?: string | null; color?: string | null; onIcon: (name: string) => void; onColor: (value: string | null) => void }) {
  return (
    <div className="space-y-3">
      <p className="text-small font-semibold text-ink">Icon</p>
      <div className="grid max-h-40 grid-cols-6 gap-1.5 overflow-y-auto">
        {folderIcons.map(({ name, icon: I }) => (
          <button
            key={name}
            type="button"
            onClick={() => onIcon(name)}
            aria-label={name}
            aria-pressed={icon === name}
            className={cn("flex size-9 items-center justify-center rounded-lg", icon === name ? "bg-brand text-on-brand" : "bg-surface-sunk text-ink hover:bg-line")}
            data-testid={`picker-icon-${name}`}
          >
            <I className="size-4" />
          </button>
        ))}
      </div>
      <p className="border-t border-line pt-3 text-small font-semibold text-ink">Colour</p>
      <div className="flex flex-wrap gap-2">
        {FOLDER_COLORS.map((c) => {
          const on = (color ?? null) === c.value;
          return (
            <button
              key={c.name}
              type="button"
              title={c.name}
              aria-label={c.name}
              aria-pressed={on}
              onClick={() => onColor(c.value)}
              className={cn("size-8 rounded-full border border-line", on && "ring-2 ring-brand ring-offset-2 ring-offset-surface", !c.value && "bg-surface-sunk")}
              style={c.value ? { backgroundColor: c.value } : undefined}
              data-testid={`picker-color-${c.name.toLowerCase()}`}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Rename in place: a name that turns into an input. Enter or leaving saves; Escape cancels. */
export function RenameField({ value, onSave, testId, inputTestId, className }: { value: string; onSave: (name: string) => void; testId?: string; inputTestId?: string; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const save = () => {
    const name = draft.trim();
    if (name && name !== value) onSave(name);
    setEditing(false);
  };
  if (editing) {
    return (
      <Input
        value={draft}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(false);
        }}
        aria-label="Name"
        className="h-10 min-w-0 flex-1"
        data-testid={inputTestId}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => { setDraft(value); setEditing(true); }}
      className={cn("flex min-h-10 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 text-left text-[15px] font-semibold text-ink hover:bg-surface-sunk", className)}
      aria-label={`Rename ${value}`}
      data-testid={testId}
    >
      <span className="truncate">{value}</span>
      <Pencil aria-hidden className="size-3.5 shrink-0 text-ink-muted" />
    </button>
  );
}

/** Up, down and delete for one entry of a reorderable list. */
export function OrderButtons({ onUp, onDown, onDelete, label, testId }: { onUp?: () => void; onDown?: () => void; onDelete?: () => void; label: string; testId: string }) {
  return (
    <span className="flex shrink-0 items-center">
      <IconButton icon={ArrowUp} aria-label={`Move ${label} up`} onClick={onUp} disabled={!onUp} testId={`button-${testId}-up`} />
      <IconButton icon={ArrowDown} aria-label={`Move ${label} down`} onClick={onDown} disabled={!onDown} testId={`button-${testId}-down`} />
      {onDelete && <IconButton icon={Trash2} tone="danger" aria-label={`Delete ${label}`} onClick={onDelete} testId={`button-delete-${testId}`} />}
    </span>
  );
}

/** Folder changes: rename, icon, colour, order and delete, each audited on the server. */
export function useFolderActions() {
  const fail = useFail("That didn’t save");
  const update = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name?: string; icon?: string; iconColor?: string | null } }) => apiRequest("PATCH", `/api/folders/${id}`, data),
    onSuccess: invalidateInventory,
    onError: fail,
  });
  const reorder = useMutation({
    mutationFn: (folderIds: string[]) => apiRequest("POST", "/api/folders/reorder", { folderIds }),
    onSuccess: invalidateInventory,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/folders/${id}`),
    onSuccess: invalidateInventory,
    onError: useFail("Couldn’t delete the folder"),
  });
  return { update, reorder, remove };
}

/** Move one id up or down in an ordered list; undefined at the ends. */
export function moveIn<T>(list: T[], index: number, by: -1 | 1): T[] | undefined {
  const to = index + by;
  if (index < 0 || to < 0 || to >= list.length) return undefined;
  const next = [...list];
  const [x] = next.splice(index, 1);
  next.splice(to, 0, x!);
  return next;
}

/** A folder row in select mode: icon and colour, rename, up/down and delete. */
export function FolderOrganizeRow({ folder, meta, onUp, onDown, onDelete }: { folder: Folder; meta?: ReactNode; onUp?: () => void; onDown?: () => void; onDelete: () => void }) {
  const { update } = useFolderActions();
  const [picker, setPicker] = useState(false);
  return (
    <li className="flex min-h-11 items-center gap-2 px-3 py-2" data-testid={`row-folder-${folder.id}`}>
      <Popover open={picker} onOpenChange={setPicker}>
        <PopoverTrigger asChild>
          <button type="button" className="rounded-xl focus-visible:outline-2 focus-visible:outline-brand" aria-label={`Icon and colour of ${folder.name}`} data-testid={`button-folder-card-icon-${folder.id}`}>
            <FolderLead icon={folder.icon} color={folder.iconColor} />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-3">
          <IconColorPicker
            icon={folder.icon}
            color={folder.iconColor}
            onIcon={(icon) => update.mutate({ id: folder.id, data: { icon } })}
            onColor={(iconColor) => update.mutate({ id: folder.id, data: { iconColor } })}
          />
        </PopoverContent>
      </Popover>
      <div className="min-w-0 flex-1">
        <RenameField
          value={folder.name}
          onSave={(name) => update.mutate({ id: folder.id, data: { name } })}
          testId={`text-folder-card-name-${folder.id}`}
          inputTestId={`input-folder-card-name-${folder.id}`}
        />
        {meta && <p className="truncate px-1 text-small text-ink-muted">{meta}</p>}
      </div>
      <OrderButtons onUp={onUp} onDown={onDown} onDelete={onDelete} label={folder.name} testId={`folder-${folder.id}`} />
    </li>
  );
}

/** "Delete X?" on a bottom sheet (a centred dialog on desktop), naming what is lost. */
export function ConfirmDelete({ open, onOpenChange, title, description, confirmLabel, onConfirm, busy, testId }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; confirmLabel: string; onConfirm: () => void; busy?: boolean; testId?: string;
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={<>
        <Button variant="outline" onClick={() => onOpenChange(false)}>Keep it</Button>
        <Button variant="destructive" disabled={busy} onClick={onConfirm} data-testid={testId}>{busy ? "Deleting…" : confirmLabel}</Button>
      </>}
    />
  );
}
