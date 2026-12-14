// A location (its folders) or a folder (subfolders, sections, groups and items) on the design system (D-45 redesign;
// INV-013 to INV-021, INV-034, INV-041, INV-085). Folders and items are plain rows that open their own screen. The
// header's Select button turns on select mode: item rows get checkbox leads and the bottom action bar (move, batch
// edit, delete, and up/down for one item), folders can be renamed, recoloured, reordered and deleted, and groups and
// sections get the same controls in their headers. Desktop drag and drop is replaced by those up/down controls.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowDownAZ, ArrowDownWideNarrow, ChevronLeft, FileUp, FolderPlus, Layers, ListChecks, MoreHorizontal, Pencil, Plus, Rows3, Search, Trash2, X,
} from "lucide-react";
import { BottomSheet, EmptyState, ListGroup, PageHeader, useFab } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import type { Folder as FolderType, FolderGroup, FolderSection, Item, Location as LocationType } from "@shared/schema/inventory";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { PROJECT_STATUS_LABEL, CATEGORY_LABEL, stockLevel } from "@/pages/inventory-app/lib/stock";
import { FolderRow, ItemRow, ReservedItemRow } from "@/pages/inventory-app/components/inventory/rows";
import { ConfirmDelete, FolderOrganizeRow, OrderButtons, RenameField, invalidateInventory, moveIn, useFolderActions } from "@/pages/inventory-app/components/inventory/organize";
import { SelectBar, SelectBarSpacer } from "@/pages/inventory-app/components/inventory/select-bar";
import { AddFolderModal } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { EditFolderModal } from "@/pages/inventory-app/components/inventory/edit-folder-modal";
import { AddGroupModal } from "@/pages/inventory-app/components/inventory/add-group-modal";
import { EditLocationModal } from "@/pages/inventory-app/components/inventory/edit-location-modal";
import { CSVImportModal } from "@/pages/inventory-app/components/inventory/csv-import-modal";
import { partOf } from "@/pages/inventory-app/pages/home";

type PageData = {
  location: LocationType;
  currentFolder: FolderType | null;
  folders: FolderType[];
  items: Item[];
  folderGroups: FolderGroup[];
  folderSections: FolderSection[];
  breadcrumbs: { id: string; name: string; slug: string | null; type: string }[];
  reservedItems?: Array<ItemWithReservation & { originFolderId: string | null }>;
  folderAvailability?: Record<string, { availableQuantity: number; reservedQuantity: number }>;
};

type Entry =
  | { type: "section"; id: string; section: FolderSection; sortOrder: number }
  | { type: "group"; id: string; name: string; groupId?: string; items: Item[]; sortOrder: number }
  | { type: "item"; id: string; item: Item; sortOrder: number };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export default function LocationPage() {
  const [pathname, navigate] = useLocation();
  const { user } = useAuth();
  const canEdit = !!user && user.role !== "viewer";
  const isAdmin = user?.role === "admin";
  const { toast } = useToast();
  const { openAddItem } = useAddItem();
  const { selectMode, setSelectMode, selectedIds, toggleSelection, clearSelection } = useSelection();
  const organizing = canEdit && selectMode;

  const parts = pathname.split("/").filter(Boolean);
  const locationId = parts[1] || "";
  const folderId = parts.length > 2 ? parts[2] : undefined;

  // Old links (Today, global search, alerts) point at a folder with ?highlight=<item>: that item has its own page now.
  useEffect(() => {
    const highlight = new URLSearchParams(window.location.search).get("highlight");
    if (highlight) navigate(`/item/${highlight}`, { replace: true });
  }, [pathname, navigate]);

  const [folderSearch, setFolderSearch] = useState("");
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [alpha, setAlphaState] = useState(false);
  const [dialog, setDialog] = useState<null | "addFolder" | "editFolder" | "addGroup" | "addSection" | "csv" | "editLocation" | "deleteLocation">(null);
  const [sectionName, setSectionName] = useState("");
  const [deleting, setDeleting] = useState<null | { kind: "folder" | "group" | "section"; id: string; name: string; items?: Item[] }>(null);

  // A–Z or manual order, remembered per folder in this browser (INV-021).
  useEffect(() => {
    let saved: string | null = null;
    try { saved = folderId ? localStorage.getItem(`folder-sort-${folderId}`) : null; } catch { /* storage off */ }
    setAlphaState(saved === "alpha");
  }, [folderId]);
  const setAlpha = (on: boolean) => {
    setAlphaState(on);
    try { if (folderId) localStorage.setItem(`folder-sort-${folderId}`, on ? "alpha" : "manual"); } catch { /* storage off */ }
  };

  // A new place starts fresh: no selection, filters or open dialogs.
  useEffect(() => {
    clearSelection();
    setSelectedTags(new Set());
    setFolderSearch("");
    setDialog(null);
  }, [folderId, locationId, clearSelection]);

  const { data, isLoading } = useQuery<PageData>({
    queryKey: [`/api/locations/${locationId}/page-data`, folderId ? { folderId } : {}],
    enabled: !!locationId,
  });
  const location = data?.location;
  const currentFolder = data?.currentFolder ?? undefined;
  const resolvedFolderId = currentFolder?.id;
  const folders = useMemo(() => [...(data?.folders ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [data?.folders]);
  const items = data?.items ?? [];
  const groups = data?.folderGroups ?? [];
  const sections = data?.folderSections ?? [];
  const reservedItems = data?.reservedItems ?? [];
  const availability = data?.folderAvailability ?? {};
  const isProjects = location?.name.trim().toLowerCase() === "projects";
  const locHref = `/location/${location?.slug || locationId}`;
  const backHref = folderId ? (currentFolder?.parentFolderId ? `/location/${locationId}/${currentFolder.parentFolderId}` : locHref) : "/";
  const backLabel = folderId ? (data?.breadcrumbs?.length && data.breadcrumbs.length > 1 ? data.breadcrumbs[data.breadcrumbs.length - 2]!.name : location?.name ?? "Back") : "Inventory";

  useSwipeBack({ enabled: !!folderId, onBack: () => navigate(backHref) });

  const addItem = () => openAddItem({ locationId: location?.id, folderId: resolvedFolderId });
  useFab(canEdit && !selectMode && location ? { label: "Add item", icon: Plus, onClick: addItem, testId: "fab-add-item" } : null);

  const folderActions = useFolderActions();
  const fail = (title: string) => (e: Error) => toast({ title, description: e.message, variant: "destructive" });
  const reorderContents = useMutation({
    mutationFn: (orderedList: Array<{ type: Entry["type"]; id: string }>) => apiRequest("POST", `/api/folders/${resolvedFolderId}/reorder-contents`, { orderedList }),
    onSuccess: invalidateInventory,
    onError: fail("Couldn’t save the order"),
  });
  const reorderInGroup = useMutation({
    mutationFn: (ordered: Item[]) => Promise.all(ordered.map((it, i) => apiRequest("PATCH", `/api/items/${it.id}`, { sortOrder: i }))),
    onSuccess: invalidateInventory,
    onError: fail("Couldn’t save the order"),
  });
  const createSection = useMutation({
    mutationFn: (name: string) => apiRequest("POST", "/api/folder-sections", { folderId: resolvedFolderId, name, sortOrder: 0 }),
    onSuccess: () => { invalidateInventory(); setDialog(null); setSectionName(""); },
    onError: fail("Couldn’t add the section"),
  });
  const renameSection = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => apiRequest("PATCH", `/api/folder-sections/${id}`, { name }),
    onSuccess: invalidateInventory,
    onError: fail("Rename failed"),
  });
  const renameGroup = useMutation({
    mutationFn: async ({ groupId, items: members, name }: { groupId?: string; items: Item[]; name: string }) => {
      if (groupId) await apiRequest("PATCH", `/api/folder-groups/${groupId}`, { name });
      await Promise.all(members.map((it) => apiRequest("PATCH", `/api/items/${it.id}`, { groupName: name })));
    },
    onSuccess: invalidateInventory,
    onError: fail("Rename failed"),
  });
  const removeEntry = useMutation({
    mutationFn: async (d: NonNullable<typeof deleting>) => {
      if (d.kind === "folder") return apiRequest("DELETE", `/api/folders/${d.id}`);
      if (d.kind === "section") return apiRequest("DELETE", `/api/folder-sections/${d.id}`);
      // A group: its items stay in the folder, ungrouped, then the group goes.
      await Promise.all((d.items ?? []).map((it) => apiRequest("PATCH", `/api/items/${it.id}`, { groupName: null, groupId: null })));
      if (d.id) await apiRequest("DELETE", `/api/folder-groups/${d.id}`);
    },
    onSuccess: () => { invalidateInventory(); setDeleting(null); },
    onError: fail("Delete failed"),
  });
  const deleteLocation = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/locations/${location!.id}`),
    onSuccess: () => { invalidateInventory(); navigate("/"); },
    onError: fail("Delete failed"),
  });

  // Tags present in this folder, the folder search, and the order (INV-021, INV-034, INV-041).
  const allTags = useMemo(() => Array.from(new Set(items.flatMap((i) => i.tags || []))).filter(Boolean).sort(), [items]);
  const shown = useMemo(() => {
    const q = folderSearch.trim().toLowerCase();
    let list = items.filter((i) => (!q || i.name.toLowerCase().includes(q) || i.tags?.some((t) => t.toLowerCase().includes(q))) && (selectedTags.size === 0 || i.tags?.some((t) => selectedTags.has(t))));
    list = alpha ? [...list].sort((a, b) => byName(a.name, b.name)) : [...list].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    return list;
  }, [items, folderSearch, selectedTags, alpha]);
  const filtering = !!folderSearch.trim() || selectedTags.size > 0;

  // One ordered list of sections, groups and ungrouped items. Projects folders group by Staged / Unstaged.
  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = sections.map((s) => ({ type: "section", id: s.id, section: s, sortOrder: s.sortOrder }));
    const grouped = new Map<string, Entry & { type: "group" }>();
    if (isProjects) {
      const staged = shown.filter((i) => i.projectStatus !== "van" && i.projectStatus !== "on_site");
      const unstaged = shown.filter((i) => i.projectStatus === "van" || i.projectStatus === "on_site");
      if (staged.length || !unstaged.length) grouped.set("Staged", { type: "group", id: "staged", name: "Staged", items: staged, sortOrder: 0 });
      if (unstaged.length) grouped.set("Unstaged", { type: "group", id: "unstaged", name: "Unstaged", items: unstaged, sortOrder: 1 });
    } else {
      for (const item of shown) {
        if (!item.groupName) {
          out.push({ type: "item", id: item.id, item, sortOrder: item.sortOrder ?? 0 });
          continue;
        }
        const g = groups.find((x) => x.name === item.groupName);
        const e = grouped.get(item.groupName) ?? { type: "group" as const, id: g?.id ?? `name:${item.groupName}`, name: item.groupName, groupId: g?.id, items: [], sortOrder: g?.sortOrder ?? 0 };
        e.items.push(item);
        grouped.set(item.groupName, e);
      }
    }
    if (!filtering) for (const g of groups) if (!grouped.has(g.name)) grouped.set(g.name, { type: "group", id: g.id, name: g.name, groupId: g.id, items: [], sortOrder: g.sortOrder ?? 0 });
    out.push(...grouped.values());
    out.sort((a, b) => a.sortOrder - b.sortOrder);
    if (!alpha) return out;
    // A–Z keeps sections where they are and sorts what sits between them.
    const nameOf = (e: Entry) => (e.type === "group" ? e.name : e.type === "item" ? e.item.name : "");
    const result: Entry[] = [];
    let batch: Entry[] = [];
    for (const e of out) {
      if (e.type === "section") { result.push(...batch.sort((a, b) => byName(nameOf(a), nameOf(b))), e); batch = []; } else batch.push(e);
    }
    return [...result, ...batch.sort((a, b) => byName(nameOf(a), nameOf(b)))];
  }, [sections, groups, shown, isProjects, alpha, filtering]);

  // Manual order can change only when the whole list is on screen in its own order.
  const canReorder = organizing && !alpha && !filtering && !isProjects;
  const topLevel = entries.filter((e) => e.type !== "group" || e.groupId); // entries the server can order
  const moveEntry = (id: string, by: -1 | 1) => {
    const idx = topLevel.findIndex((e) => e.id === id);
    const next = moveIn(topLevel, idx, by);
    if (next) reorderContents.mutate(next.map((e) => ({ type: e.type, id: e.type === "group" ? e.groupId! : e.id })));
  };
  const entryMover = (id: string) => {
    if (!canReorder) return undefined;
    const idx = topLevel.findIndex((e) => e.id === id);
    if (idx < 0) return undefined;
    return { up: idx > 0 ? () => moveEntry(id, -1) : undefined, down: idx < topLevel.length - 1 ? () => moveEntry(id, 1) : undefined };
  };

  // Up and Down in the action bar move the one picked item, inside its group or among the folder's entries.
  const one = selectedIds.size === 1 ? items.find((i) => selectedIds.has(i.id)) : undefined;
  const barReorder = (() => {
    if (!one || !canReorder) return undefined;
    if (!one.groupName) return entryMover(one.id);
    const group = entries.find((e): e is Entry & { type: "group" } => e.type === "group" && e.name === one.groupName);
    if (!group) return undefined;
    const idx = group.items.findIndex((i) => i.id === one.id);
    const go = (by: -1 | 1) => { const next = moveIn(group.items, idx, by); if (next) reorderInGroup.mutate(next); };
    return { up: idx > 0 ? () => go(-1) : undefined, down: idx < group.items.length - 1 ? () => go(1) : undefined };
  })();

  const folderMeta = (f: FolderType) => {
    const a = availability[f.id];
    return a && a.reservedQuantity > 0 ? `${a.availableQuantity} available, ${a.reservedQuantity} reserved` : undefined;
  };
  const itemMeta = (item: Item) =>
    [partOf(item), item.projectStatus && !isProjects ? PROJECT_STATUS_LABEL[item.projectStatus] : null, item.tags?.length ? item.tags.join(", ") : null].filter(Boolean).join(" · ") || CATEGORY_LABEL[item.category];
  const itemRow = (item: Item) => (
    <ItemRow key={item.id} item={item} meta={itemMeta(item)} href={`/item/${item.id}`} selectMode={selectMode && canEdit} selected={selectedIds.has(item.id)} onToggle={toggleSelection} />
  );

  // Render the entries: runs of ungrouped items share one list; each group is its own titled list; sections head
  // what follows them.
  const blocks: ReactNode[] = [];
  let run: Item[] = [];
  const flush = () => {
    if (run.length) blocks.push(<ListGroup key={`run-${run[0]!.id}`} className="mt-2">{run.map(itemRow)}</ListGroup>);
    run = [];
  };
  for (const e of entries) {
    if (e.type === "item") { run.push(e.item); continue; }
    flush();
    if (e.type === "section") {
      const mv = entryMover(e.id);
      blocks.push(
        <div key={e.id} className="mt-6 flex items-center gap-2 border-b border-line pb-1" data-testid={`section-${e.id}`}>
          {organizing ? (
            <>
              <RenameField value={e.section.name} onSave={(name) => renameSection.mutate({ id: e.id, name })} className="text-title" testId={`button-rename-section-${e.id}`} inputTestId={`input-section-name-${e.id}`} />
              <OrderButtons onUp={mv?.up} onDown={mv?.down} onDelete={() => setDeleting({ kind: "section", id: e.id, name: e.section.name })} label={e.section.name} testId={`section-${e.id}`} />
            </>
          ) : (
            <h2 className="min-w-0 flex-1 truncate text-title text-ink">{e.section.name}</h2>
          )}
        </div>,
      );
    } else {
      const mv = e.groupId ? entryMover(e.id) : undefined;
      blocks.push(
        <ListGroup
          key={e.id}
          testId={`group-${e.name}`}
          title={organizing && e.groupId ? (
            <RenameField value={e.name} onSave={(name) => renameGroup.mutate({ groupId: e.groupId, items: e.items, name })} testId={`button-rename-group-${e.groupId}`} inputTestId={`input-group-name-${e.groupId}`} />
          ) : (
            <span className="flex items-center gap-1.5"><Layers aria-hidden className="size-3.5" />{e.name}<span className="font-normal">· {e.items.length}</span></span>
          )}
          action={organizing && e.groupId ? (
            <OrderButtons onUp={mv?.up} onDown={mv?.down} onDelete={() => setDeleting({ kind: "group", id: e.groupId!, name: e.name, items: e.items })} label={e.name} testId={`group-${e.groupId}`} />
          ) : undefined}
        >
          {e.items.length ? e.items.map(itemRow) : <li className="px-4 py-3 text-small text-ink-muted">No items in this group yet</li>}
        </ListGroup>,
      );
    }
  }
  flush();

  const lowHere = items.filter((i) => !i.lowStockDismissed && stockLevel(i)).length;
  const title = folderId ? currentFolder?.name : location?.name;
  const path = folderId && data?.breadcrumbs ? [location?.name, ...data.breadcrumbs.filter((c) => c.type !== "location" && c.id !== resolvedFolderId).map((c) => c.name)].filter(Boolean).join(" › ") : null;
  const description = folderId
    ? [path, `${items.length} item${items.length === 1 ? "" : "s"}`, groups.length ? `${groups.length} group${groups.length === 1 ? "" : "s"}` : null, lowHere ? `${lowHere} to restock` : null].filter(Boolean).join(" · ")
    : `${folders.length} folder${folders.length === 1 ? "" : "s"}`;

  const menu = canEdit && location && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="size-11 md:size-9" aria-label="More actions" data-testid="button-folder-more"><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={() => setDialog("addFolder")} data-testid="button-add-folder"><FolderPlus />{folderId ? "Add subfolder" : "Add folder"}</DropdownMenuItem>
        {folderId && <>
          <DropdownMenuItem onSelect={() => setDialog("addGroup")} data-testid="menu-add-group"><Layers />Add group</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("addSection")} data-testid="menu-add-section"><Rows3 />Add section</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("csv")} data-testid="menu-import-csv"><FileUp />Import CSV</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("editFolder")} data-testid="menu-edit-folder"><Pencil />Rename or recolour folder</DropdownMenuItem>
        </>}
        {!folderId && isAdmin && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("editLocation")} data-testid="menu-edit-location"><Pencil />Edit location</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("deleteLocation")} className="text-danger focus:text-danger" data-testid="menu-delete-location"><Trash2 />Delete location</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const hasRows = folderId ? items.length > 0 : folders.length > 0;

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="page-inventory-location">
      <Link href={backHref} className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-0.5 text-[15px] font-semibold text-brand no-underline md:min-h-8" data-testid="button-back">
        <ChevronLeft className="size-5" />{backLabel}
      </Link>
      {isLoading || !data ? (
        <div className="space-y-3"><Skeleton className="h-9 w-48" /><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-14 rounded-xl" /></div>
      ) : (
        <>
          <PageHeader
            title={title}
            testId={folderId ? "text-folder-name" : "text-location-name"}
            description={description}
            primaryAction={canEdit && !selectMode ? { label: "Add item", icon: Plus, onClick: addItem, testId: "button-add-item" } : undefined}
            actions={<>
              {canEdit && hasRows && (
                <Button variant={selectMode ? "default" : "outline"} className="min-h-11 md:min-h-9" aria-pressed={selectMode} onClick={() => setSelectMode(!selectMode)} data-testid="button-select-mode">
                  {selectMode ? "Done" : <><ListChecks />Select</>}
                </Button>
              )}
              {menu}
            </>}
          />

          {/* Subfolders (a folder page) or folders (a location page). */}
          {folders.length > 0 && (
            <ListGroup title={folderId ? "Folders" : undefined} testId="list-folders">
              {folders.map((f, i) => organizing ? (
                <FolderOrganizeRow
                  key={f.id}
                  folder={f}
                  meta={folderMeta(f)}
                  onUp={i > 0 ? () => folderActions.reorder.mutate(moveIn(folders, i, -1)!.map((x) => x.id)) : undefined}
                  onDown={i < folders.length - 1 ? () => folderActions.reorder.mutate(moveIn(folders, i, 1)!.map((x) => x.id)) : undefined}
                  onDelete={() => setDeleting({ kind: "folder", id: f.id, name: f.name })}
                />
              ) : (
                <FolderRow key={f.id} folder={f} meta={folderMeta(f)} href={`/location/${locationId}/${f.slug || f.id}`} />
              ))}
            </ListGroup>
          )}

          {folderId && items.length > 0 && (
            <div className="mt-4 space-y-3" data-testid="folder-toolbar">
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                  <Input value={folderSearch} onChange={(e) => setFolderSearch(e.target.value)} placeholder={`Search ${currentFolder?.name ?? "this folder"}`} aria-label="Search this folder" className="h-11 rounded-xl border-control-border bg-surface pl-9 pr-10" data-testid="input-folder-search" />
                  {folderSearch && (
                    <button type="button" onClick={() => setFolderSearch("")} aria-label="Clear folder search" className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-ink-muted hover:text-ink" data-testid="button-clear-folder-search"><X className="size-4" /></button>
                  )}
                </div>
                <Button variant="outline" className="min-h-11 shrink-0" onClick={() => setAlpha(!alpha)} aria-label={alpha ? "Sorted A to Z; switch to manual order" : "Manual order; switch to A to Z"} data-testid="button-sort-toggle">
                  {alpha ? <ArrowDownAZ /> : <ArrowDownWideNarrow />}{alpha ? "A-Z" : "Manual"}
                </Button>
              </div>
              {allTags.length > 0 && (
                <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0" role="group" aria-label="Filter by tag">
                  {allTags.map((tag) => {
                    const on = selectedTags.has(tag);
                    return (
                      <Button key={tag} variant={on ? "secondary" : "outline"} size="sm" className="shrink-0" aria-pressed={on} data-testid={`badge-tag-${tag}`}
                        onClick={() => setSelectedTags((cur) => { const next = new Set(cur); if (next.has(tag)) next.delete(tag); else next.add(tag); return next; })}>
                        {tag}
                      </Button>
                    );
                  })}
                  {selectedTags.size > 0 && <Button variant="ghost" size="sm" className="shrink-0 text-brand" onClick={() => setSelectedTags(new Set())} data-testid="button-clear-tags">Clear</Button>}
                </div>
              )}
            </div>
          )}

          {folderId && (
            <div data-testid="folder-items">
              {selectMode && !canReorder && (alpha || filtering) && <p className="mt-3 text-small text-ink-muted">Switch to manual order and clear the search to change the order.</p>}
              {blocks}
              {filtering && shown.length === 0 && items.length > 0 && (
                <EmptyState className="mt-4" title={folderSearch.trim() ? `Nothing in ${currentFolder?.name} matches “${folderSearch.trim()}”` : "No items have these tags"} onClearFilter={() => { setFolderSearch(""); setSelectedTags(new Set()); }} />
              )}
            </div>
          )}

          {!hasRows && reservedItems.length === 0 && (folderId ? groups.length === 0 : true) && (
            <EmptyState
              className="mt-4 rounded-xl border border-line bg-surface"
              title={folderId ? "No items yet" : "No folders yet"}
              description={folderId ? (canEdit ? "Items you add here show up with their quantity. Scan or type them in with Add item." : "Nothing has been added to this folder yet.") : "Folders hold the items at this location, like Audio or Networking."}
              action={canEdit ? (folderId ? <Button onClick={addItem}>Add item</Button> : <Button onClick={() => setDialog("addFolder")}>Add folder</Button>) : undefined}
              testId="empty-location"
            />
          )}

          {reservedItems.length > 0 && (
            <ListGroup title={`Reserved for projects · ${reservedItems.length}`} testId="list-reserved" className="mt-4">
              {reservedItems.map((item) => <ReservedItemRow key={item.id} item={item} />)}
            </ListGroup>
          )}
          <SelectBarSpacer />
        </>
      )}

      {folderId && <SelectBar items={items} currentFolderId={resolvedFolderId} reorder={barReorder} />}

      {location && <AddFolderModal open={dialog === "addFolder"} onOpenChange={(o) => setDialog(o ? "addFolder" : null)} locationId={location.id} parentFolderId={resolvedFolderId} />}
      {currentFolder && <EditFolderModal open={dialog === "editFolder"} onOpenChange={(o) => setDialog(o ? "editFolder" : null)} folder={currentFolder} />}
      {resolvedFolderId && <AddGroupModal open={dialog === "addGroup"} onOpenChange={(o) => setDialog(o ? "addGroup" : null)} folderId={resolvedFolderId} />}
      {resolvedFolderId && currentFolder && (
        <CSVImportModal open={dialog === "csv"} onOpenChange={(o) => setDialog(o ? "csv" : null)} folderId={resolvedFolderId} folderName={currentFolder.name} onSuccess={invalidateInventory} />
      )}
      {location && (
        <EditLocationModal open={dialog === "editLocation"} onOpenChange={(o) => setDialog(o ? "editLocation" : null)} location={location} onDelete={() => setDialog("deleteLocation")} />
      )}
      <BottomSheet
        open={dialog === "addSection"}
        onOpenChange={(o) => setDialog(o ? "addSection" : null)}
        title="Add section"
        description="A section is a heading that divides the groups and items in this folder."
        footer={<>
          <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
          <Button disabled={!sectionName.trim() || createSection.isPending} onClick={() => createSection.mutate(sectionName.trim())} data-testid="button-create-section">{createSection.isPending ? "Adding…" : "Add section"}</Button>
        </>}
      >
        <Input value={sectionName} onChange={(e) => setSectionName(e.target.value)} placeholder="Section name" aria-label="Section name" className="h-11" data-testid="input-section-name" />
      </BottomSheet>
      <ConfirmDelete
        open={dialog === "deleteLocation"}
        onOpenChange={(o) => setDialog(o ? "deleteLocation" : null)}
        title={`Delete ${location?.name ?? "this location"}?`}
        description="A location can only be deleted once it has no folders. This can’t be undone."
        confirmLabel="Delete location"
        busy={deleteLocation.isPending}
        onConfirm={() => deleteLocation.mutate()}
        testId="button-confirm-delete-location"
      />
      <ConfirmDelete
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.kind ?? ""} “${deleting?.name ?? ""}”?`}
        description={deleting?.kind === "folder" ? "Only an empty folder can be deleted: move its items and subfolders out first." : deleting?.kind === "group" ? "Its items stay in this folder, ungrouped." : "The items under it stay where they are."}
        confirmLabel={`Delete ${deleting?.kind ?? ""}`}
        busy={removeEntry.isPending}
        onConfirm={() => deleting && removeEntry.mutate(deleting)}
        testId="button-confirm-delete"
      />
    </div>
  );
}

export { LocationPage as LocationPageContent };
