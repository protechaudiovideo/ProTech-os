// One item (D-45 redesign; INV-022 to INV-033, INV-045, INV-051). The quantity is the screen's main field action:
// big and clear, with large steppers either side and tap-to-type, saved once after a 1.5 s pause (INV-026). Status
// sundries change with one tap on their status (INV-027) or a pick from the list; wire takes the length left. Under it,
// section bands: stock of the same item at every location, the details, the photo, and the history from the audit
// log. Edit opens the full form; Duplicate, Move and Delete sit behind "…". Dismissing a low item happens here.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Camera, ChevronLeft, Copy, FolderInput, ImageIcon, Lock, Minus, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { BandStack, EmptyState, Figure, ListRow, PageHeader, SectionBand, StatusBadge, Timeline, type TimelineStep } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import type { AuditLog, ConsumableStatus, Folder, FolderGroup, FolderSection, Location } from "@shared/schema/inventory";
import type { ItemWithReservation } from "@shared/inventory/reserved-items";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { apiRequest, inventoryFetch, inventoryUrl } from "@/pages/inventory-app/lib/queryClient";
import {
  CATEGORY_LABEL, CONDITION_LABEL, PROJECT_STATUS_LABEL, STATUS_LABEL, STATUS_ORDER, STATUS_TONE, STOCK_BADGE, amountText, shortWhen, stockLevel, tracksQuantity, wireFeet,
} from "@/pages/inventory-app/lib/stock";
import { ConfirmDelete, invalidateInventory } from "@/pages/inventory-app/components/inventory/organize";
import { EditItemModal } from "@/pages/inventory-app/components/inventory/edit-item-modal";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import type { ItemWithContext } from "@/pages/inventory-app/pages/home";

type Item = ItemWithReservation;
type Log = AuditLog & { userName: string };

const money = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" }));

/** The big amount with its steppers: units for devices, equipment and counted sundries. */
function QuantityControl({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const { toast } = useToast();
  const [pending, setPending] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<number | null>(null);

  const save = (quantity: number) =>
    apiRequest("PATCH", `/api/items/${item.id}`, { quantity })
      .then(invalidateInventory)
      .catch((e: Error) => { setPending(null); toast({ title: "Quantity not saved", description: e.message, variant: "destructive" }); });

  // A change still waiting when the page closes is saved straight away rather than lost.
  useEffect(() => () => {
    if (timer.current && latest.current !== null) { clearTimeout(timer.current); void save(latest.current); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (pending !== null && item.quantity === pending) setPending(null); }, [item.quantity, pending]);

  const shown = pending ?? item.quantity ?? 0;
  const step = (by: number) => {
    const next = Math.max(0, shown + by);
    setPending(next);
    latest.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; latest.current = null; void save(next); }, 1500);
  };
  const submit = () => {
    const qty = parseInt(draft, 10);
    setTyping(false);
    if (Number.isNaN(qty) || qty < 0) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; latest.current = null; }
    setPending(qty);
    void save(qty);
  };
  const stepper = "size-14 shrink-0 rounded-full p-0 [&_svg]:!size-6";
  return (
    <div className="mx-auto flex max-w-sm items-center justify-between gap-3">
      {canEdit ? <Button variant="secondary" className={stepper} aria-label="One less" onClick={() => step(-1)} data-testid={`button-qty-minus-${item.id}`}><Minus /></Button> : <span className="size-14" />}
      {typing ? (
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={submit}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setTyping(false); }}
          aria-label="Quantity"
          className="h-16 w-32 rounded-xl text-center font-mono text-[40px] font-semibold tabular-nums md:text-[40px]"
          data-testid={`input-qty-${item.id}`}
        />
      ) : (
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => { setDraft(String(shown)); setTyping(true); }}
          aria-label={canEdit ? `Quantity ${shown}. Tap to type a number` : `Quantity ${shown}`}
          className="min-h-16 min-w-24 rounded-xl px-3 font-mono text-[48px] font-semibold leading-none tabular-nums text-ink hover:bg-surface-sunk disabled:hover:bg-transparent"
          data-testid={`text-qty-${item.id}`}
        >
          {shown}
        </button>
      )}
      {canEdit ? <Button variant="secondary" className={stepper} aria-label="One more" onClick={() => step(1)} data-testid={`button-qty-plus-${item.id}`}><Plus /></Button> : <span className="size-14" />}
    </div>
  );
}

/** Wire: the length left, typed in. */
function LengthControl({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const { toast } = useToast();
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const save = useMutation({
    mutationFn: (wireLengthFt: string) => apiRequest("PATCH", `/api/items/${item.id}`, { wireLengthFt }),
    onSuccess: invalidateInventory,
    onError: (e: Error) => toast({ title: "Length not saved", description: e.message, variant: "destructive" }),
  });
  const submit = () => {
    const ft = Math.round(parseFloat(draft));
    setTyping(false);
    if (!Number.isNaN(ft) && ft >= 0) save.mutate(String(ft));
  };
  return typing ? (
    <div className="flex items-center justify-center gap-2">
      <Input type="number" inputMode="numeric" min={0} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={submit}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setTyping(false); }}
        aria-label="Length left in feet" className="h-16 w-36 rounded-xl text-center font-mono text-[40px] font-semibold tabular-nums md:text-[40px]" data-testid={`input-length-${item.id}`} />
      <span className="text-title text-ink-muted">ft</span>
    </div>
  ) : (
    <button type="button" disabled={!canEdit} onClick={() => { setDraft(String(wireFeet(item.wireLengthFt))); setTyping(true); }}
      className="mx-auto block min-h-16 rounded-xl px-4 font-mono text-[48px] font-semibold leading-none tabular-nums text-ink hover:bg-surface-sunk disabled:hover:bg-transparent"
      aria-label={`${wireFeet(item.wireLengthFt)} feet left${canEdit ? ". Tap to type the length" : ""}`} data-testid={`text-length-${item.id}`}>
      {save.isPending ? "…" : `${wireFeet(item.wireLengthFt)} ft`}
    </button>
  );
}

/** Status sundries: one tap moves to the next status (INV-027), or pick one. */
function StatusControl({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const { toast } = useToast();
  const set = useMutation({
    mutationFn: (consumableStatus: ConsumableStatus) => apiRequest("PATCH", `/api/items/${item.id}`, { consumableStatus }),
    onSuccess: invalidateInventory,
    onError: (e: Error) => toast({ title: "Status not saved", description: e.message, variant: "destructive" }),
  });
  const current = item.consumableStatus ?? "good";
  const next = STATUS_ORDER[(STATUS_ORDER.indexOf(current) + 1) % STATUS_ORDER.length]!;
  return (
    <div className="space-y-3">
      <button
        type="button"
        disabled={!canEdit || set.isPending}
        onClick={() => set.mutate(next)}
        aria-label={canEdit ? `Status ${STATUS_LABEL[current]}. Tap for ${STATUS_LABEL[next]}` : `Status ${STATUS_LABEL[current]}`}
        className="mx-auto flex min-h-14 items-center justify-center rounded-xl px-4 hover:bg-surface-sunk disabled:hover:bg-transparent"
        data-testid={`button-status-${item.id}`}
      >
        <StatusBadge tone={STATUS_TONE[current]} className="px-3 py-1 text-[20px] leading-7">{STATUS_LABEL[current]}</StatusBadge>
      </button>
      {canEdit && (
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Set status">
          {STATUS_ORDER.map((s) => (
            <Button key={s} variant={s === current ? "default" : "outline"} className="min-h-11" aria-pressed={s === current} disabled={set.isPending} onClick={() => set.mutate(s)} data-testid={`status-option-${s}`}>
              {STATUS_LABEL[s]}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function describe(log: Log): string {
  const before = (log.beforeValues ?? {}) as Record<string, unknown>;
  const after = (log.afterValues ?? {}) as Record<string, unknown>;
  switch (log.action) {
    case "created": return "Added";
    case "deleted": return "Deleted";
    case "moved": return `Moved${log.locationPath ? ` to ${log.locationPath}` : ""}`;
    case "split": return "Split into a new item";
    case "uploaded_image": return "Photo added";
    case "deleted_image": return "Photo removed";
    case "batch_updated":
    case "updated": {
      if ("quantity" in after) return `Quantity ${before.quantity ?? "?"} → ${after.quantity ?? 0}`;
      if ("consumableStatus" in after) return `Status ${STATUS_LABEL[before.consumableStatus as ConsumableStatus] ?? "—"} → ${STATUS_LABEL[after.consumableStatus as ConsumableStatus] ?? "—"}`;
      if ("wireLengthFt" in after) return `Length ${wireFeet(before.wireLengthFt as string)} → ${wireFeet(after.wireLengthFt as string)} ft`;
      if ("lowStockDismissed" in after) return after.lowStockDismissed ? "Dismissed from low stock" : "Back on the low stock list";
      const keys = Object.keys(after).filter((k) => !["updatedAt", "sortOrder"].includes(k));
      return keys.length ? `Changed ${keys.map((k) => k.replace(/([A-Z])/g, " $1").toLowerCase()).join(", ")}` : "Updated";
    }
    default: return log.action.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  }
}

export default function ItemPage() {
  const [, params] = useRoute("/item/:itemId");
  const id = params?.itemId ?? "";
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const canEdit = !!user && user.role !== "viewer";
  const { toast } = useToast();
  const [dialog, setDialog] = useState<null | "edit" | "move" | "delete">(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const { data: item, isLoading, error } = useQuery<Item>({ queryKey: [`/api/items/${id}`], enabled: !!id });
  const { data: folder } = useQuery<Folder>({ queryKey: [`/api/folders/${item?.folderId}`], enabled: !!item?.folderId });
  const { data: crumbs = [] } = useQuery<Array<{ id: string; name: string; type: string }>>({ queryKey: [`/api/folders/${item?.folderId}/breadcrumbs`], enabled: !!item?.folderId });
  const { data: locations = [] } = useQuery<Location[]>({ queryKey: ["/api/locations"] });
  const { data: sameName = [] } = useQuery<ItemWithContext[]>({ queryKey: ["/api/items/search", { q: item?.name }], enabled: !!item?.name });
  const { data: logs = [] } = useQuery<Log[]>({ queryKey: ["/api/audit-logs", { entityType: "item" }], enabled: !!id });

  const location = locations.find((l) => l.id === folder?.locationId);
  const folderHref = location && folder ? `/location/${location.slug || location.id}/${folder.slug || folder.id}` : "/";
  const path = [location?.name, ...crumbs.filter((c) => c.type !== "location").map((c) => c.name)].filter(Boolean).join(" › ");

  const elsewhere = useMemo(() => {
    if (!item) return [];
    const key = item.name.trim().toLowerCase();
    return sameName.filter((i) => i.name.trim().toLowerCase() === key).sort((a, b) => (a.id === item.id ? -1 : b.id === item.id ? 1 : a.locationName.localeCompare(b.locationName)));
  }, [sameName, item]);
  const history = useMemo<TimelineStep[]>(() =>
    logs.filter((l) => l.entityId === id).sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map((l) => ({ id: l.id, label: describe(l), detail: l.userName, when: shortWhen(l.createdAt), state: "done" as const })),
  [logs, id]);

  const patch = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiRequest("PATCH", `/api/items/${id}`, data),
    onSuccess: invalidateInventory,
    onError: (e: Error) => toast({ title: "That didn’t save", description: e.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/items/${id}`),
    onSuccess: () => { invalidateInventory(); navigate(folderHref); toast({ title: `Deleted ${item?.name}` }); },
    onError: (e: Error) => toast({ title: "Delete failed", description: e.message, variant: "destructive" }),
  });
  // Duplicate (INV-028): a copy without the Projects identity, placed right after the original in its folder.
  const duplicate = useMutation({
    mutationFn: async () => {
      if (!item || !location) throw new Error("The item is still loading");
      const copy = await (await apiRequest("POST", "/api/items", {
        folderId: item.folderId, name: item.name, category: item.category, quantity: item.quantity, wireLengthFt: item.wireLengthFt, wireNotes: item.wireNotes,
        consumableStatus: item.consumableStatus, condition: item.condition, cost: item.cost, salePrice: item.salePrice, tags: item.tags, groupName: item.groupName, variantLabel: item.variantLabel,
      })).json() as Item;
      const page = await (await inventoryFetch(`/api/locations/${location.id}/page-data?folderId=${item.folderId}`, { credentials: "include" })).json() as { items: Item[]; folderGroups: FolderGroup[]; folderSections: FolderSection[] };
      const list = [
        ...page.folderSections.map((s) => ({ type: "section" as const, id: s.id, sortOrder: s.sortOrder })),
        ...page.folderGroups.map((g) => ({ type: "group" as const, id: g.id, sortOrder: g.sortOrder ?? 0 })),
        ...page.items.filter((i) => !i.groupName && i.id !== copy.id).map((i) => ({ type: "item" as const, id: i.id, sortOrder: i.sortOrder ?? 0 })),
      ].sort((a, b) => a.sortOrder - b.sortOrder);
      const at = list.findIndex((e) => e.type === "item" && e.id === item.id);
      if (at >= 0) {
        list.splice(at + 1, 0, { type: "item", id: copy.id, sortOrder: 0 });
        await apiRequest("POST", `/api/folders/${item.folderId}/reorder-contents`, { orderedList: list.map(({ type, id }) => ({ type, id })) });
      }
      return copy;
    },
    onSuccess: (copy) => { invalidateInventory(); toast({ title: "Duplicated", description: "You’re looking at the copy now." }); navigate(`/item/${copy.id}`); },
    onError: (e: Error) => toast({ title: "Duplicate failed", description: e.message, variant: "destructive" }),
  });
  const photo = useMutation({
    mutationFn: async (file: File | null) => {
      if (!file) return apiRequest("DELETE", `/api/items/${id}/image`);
      const body = new FormData();
      body.append("image", file);
      const r = await inventoryFetch(`/api/items/${id}/image`, { method: "POST", body, credentials: "include" });
      if (!r.ok) throw new Error((await r.text()) || r.statusText);
      return r;
    },
    onSuccess: invalidateInventory,
    onError: (e: Error) => toast({ title: "Photo not saved", description: e.message, variant: "destructive" }),
  });

  if (isLoading) return <div className="mx-auto max-w-5xl space-y-3"><Skeleton className="h-9 w-56" /><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-32 rounded-xl" /></div>;
  if (!item || error) {
    return <EmptyState className="mx-auto mt-8 max-w-md" title="This item isn’t here any more" description="It may have been deleted or moved into a project." action={<Button asChild><Link href="/">Back to Inventory</Link></Button>} testId="item-missing" />;
  }

  const level = stockLevel(item);
  const onList = !!level && !item.lowStockDismissed;
  const qty = tracksQuantity(item);
  const totalHere = elsewhere.filter((i) => !i.isReserved).reduce((n, i) => n + (tracksQuantity(i) ? i.quantity ?? 0 : 0), 0);
  const facts: Array<[string, ReactNode]> = [
    ["Category", CATEGORY_LABEL[item.category] + (item.category === "consumable" ? ` · counted by ${item.sundryTrackingMode === "quantity" ? "quantity" : "status"}` : "")],
    ["Part or model", item.variantLabel],
    ["Barcode", item.barcode ? <Figure>{item.barcode}</Figure> : null],
    ["Group", item.groupName],
    ["Condition", item.condition ? CONDITION_LABEL[item.condition] : null],
    ["Project status", item.projectStatus ? PROJECT_STATUS_LABEL[item.projectStatus] : null],
    ["Low-stock line", item.category === "wire" ? (item.lowStockLengthFt ? `${wireFeet(item.lowStockLengthFt)} ft` : null) : item.lowStockThreshold != null ? `${item.lowStockThreshold} or fewer` : null],
    ["Wire notes", item.wireNotes],
    ["Tags", item.tags?.length ? item.tags.join(", ") : null],
    // Money: for people who can edit stock (the edit form shows the same fields); viewers only look at counts.
    ...(canEdit ? ([["Cost", money(item.cost) ? <Figure>{money(item.cost)}</Figure> : null], ["Sale price", money(item.salePrice) ? <Figure>{money(item.salePrice)}</Figure> : null]] as Array<[string, ReactNode]>) : []),
    ["Last changed", shortWhen(item.updatedAt)],
  ];

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="page-inventory-item">
      <Link href={folderHref} className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-0.5 text-[15px] font-semibold text-brand no-underline md:min-h-8" data-testid="button-back">
        <ChevronLeft className="size-5" />{folder?.name ?? "Inventory"}
      </Link>
      <PageHeader
        title={item.name}
        testId="text-item-name"
        description={path || " "}
        className="mb-4"
        actions={canEdit ? <>
          <Button variant="secondary" className="min-h-11 md:min-h-9" onClick={() => setDialog("edit")} data-testid="button-edit-item"><Pencil />Edit</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="size-11 md:size-9" aria-label="More actions" data-testid="button-item-menu"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem onSelect={() => duplicate.mutate()} disabled={duplicate.isPending} data-testid="menu-duplicate"><Copy />Duplicate</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog("move")} data-testid="menu-move"><FolderInput />Move</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setDialog("delete")} className="text-danger focus:text-danger" data-testid="menu-delete"><Trash2 />Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </> : undefined}
      />

      {/* The amount: the reason this screen exists in the field. */}
      <section className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-card max-md:-mx-4 max-md:rounded-none max-md:border-x-0 md:p-5" aria-label="Amount on hand" data-testid="card-amount">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-small font-semibold text-ink-muted">{qty ? "On hand" : item.category === "wire" ? "Length left" : "Status"}</p>
          {level ? <StatusBadge tone={STOCK_BADGE[level].tone} testId="badge-item-stock">{level === "out" ? "Out of stock" : "Low stock"}</StatusBadge>
            : item.isOrdered ? <StatusBadge tone="info">Ordered</StatusBadge> : null}
        </div>
        {item.isReserved ? (
          <div className="flex items-center gap-3">
            <Lock aria-hidden className="size-5 text-brand-ink" />
            <p className="min-w-0 text-body text-ink">
              {item.reservedQuantity ?? item.quantity ?? 0} reserved for{" "}
              {item.reservedLink ? <Link href={item.reservedLink} className="font-semibold text-brand">{item.reservedProjectName || "a project"}</Link> : <strong>{item.reservedProjectName || "a project"}</strong>}
              . Not available to use.
            </p>
          </div>
        ) : qty ? (
          <QuantityControl item={item} canEdit={canEdit} />
        ) : item.category === "wire" ? (
          <LengthControl item={item} canEdit={canEdit} />
        ) : (
          <StatusControl item={item} canEdit={canEdit} />
        )}
        {onList && (
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
            <p className="min-w-0 text-small text-ink-muted">On the low stock list.</p>
            {canEdit && <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => patch.mutate({ lowStockDismissed: true })} disabled={patch.isPending} data-testid={`button-dismiss-${item.id}`}>Dismiss</Button>}
          </div>
        )}
        {level && item.lowStockDismissed && (
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
            <p className="min-w-0 text-small text-ink-muted">Hidden from the low stock list.</p>
            {canEdit && <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => patch.mutate({ lowStockDismissed: false })} disabled={patch.isPending} data-testid={`button-undismiss-${item.id}`}>Show again</Button>}
          </div>
        )}
      </section>

      <BandStack>
        <SectionBand title="Stock by location" status={elsewhere.length > 1 && qty ? `${totalHere} in all` : undefined} testId="band-stock">
          {elsewhere.length === 0 ? (
            <p className="text-body text-ink-muted">{path || "This folder"}: <Figure>{amountText(item)}</Figure></p>
          ) : (
            <ul className="-mx-4 divide-y divide-line md:-mx-5">
              {elsewhere.map((i) => {
                const lvl = stockLevel(i);
                return (
                  <ListRow
                    key={i.id}
                    title={i.isReserved ? `Reserved for ${i.reservedProjectName || "a project"}` : `${i.locationName} · ${i.folderName}`}
                    meta={i.id === item.id ? "This one" : i.isReserved ? "Not available" : partOf(i)}
                    end={<span className="flex items-center gap-2"><Figure muted={i.isReserved}>{amountText(i)}</Figure>{lvl && !i.isReserved && <StatusBadge tone={STOCK_BADGE[lvl].tone}>{STOCK_BADGE[lvl].label}</StatusBadge>}</span>}
                    href={i.id === item.id ? undefined : i.isReserved ? i.reservedLink ?? undefined : `/item/${i.id}`}
                    selected={i.id === item.id}
                    testId={`row-stock-${i.id}`}
                  />
                );
              })}
            </ul>
          )}
        </SectionBand>

        <SectionBand title="Details" testId="band-details">
          <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-body">
            {facts.filter(([, v]) => v != null && v !== "").map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-ink-muted">{k}</dt>
                <dd className="min-w-0 break-words text-right text-ink" data-testid={`detail-${k.toLowerCase().replace(/[^a-z]+/g, "-")}`}>{v}</dd>
              </div>
            ))}
          </dl>
        </SectionBand>

        <SectionBand title="Photo" testId="band-photo" action={canEdit && item.imageUrl ? (
          <Button variant="ghost" size="sm" className="text-danger" disabled={photo.isPending} onClick={() => photo.mutate(null)} data-testid="button-remove-photo">Remove</Button>
        ) : undefined}>
          {item.imageUrl ? (
            <img src={inventoryUrl(item.imageUrl)} alt={item.name} className="max-h-80 w-full rounded-xl border border-line bg-surface-sunk object-contain" data-testid="img-item-photo" />
          ) : (
            <p className="text-body text-ink-muted">No photo yet.{canEdit ? " A photo helps people find the right part on the shelf." : ""}</p>
          )}
          {canEdit && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <input ref={cameraInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp" capture="environment" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) photo.mutate(f); e.target.value = ""; }} data-testid="input-photo-camera" />
              <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) photo.mutate(f); e.target.value = ""; }} data-testid="input-photo-file" />
              <Button variant="secondary" className="min-h-11" disabled={photo.isPending} onClick={() => cameraInput.current?.click()} data-testid="button-take-photo"><Camera />{photo.isPending ? "Saving…" : "Take photo"}</Button>
              <Button variant="outline" className="min-h-11" disabled={photo.isPending} onClick={() => fileInput.current?.click()} data-testid="button-choose-photo"><ImageIcon />Choose photo</Button>
            </div>
          )}
        </SectionBand>

        <SectionBand title="History" status={history.length ? `${history.length} change${history.length === 1 ? "" : "s"}` : undefined} testId="band-history">
          {history.length ? <Timeline steps={history} testId="timeline-history" /> : <p className="text-body text-ink-muted">No changes recorded yet.</p>}
        </SectionBand>
      </BandStack>

      <EditItemModal open={dialog === "edit"} onOpenChange={(o) => { setDialog(o ? "edit" : null); if (!o) invalidateInventory(); }} item={item} />
      <MoveItemsModal open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} itemIds={[item.id]} currentFolderId={item.folderId} onSuccess={() => { invalidateInventory(); setDialog(null); }} />
      <ConfirmDelete
        open={dialog === "delete"}
        onOpenChange={(o) => setDialog(o ? "delete" : null)}
        title={`Delete ${item.name}?`}
        description="It leaves the folder and every list. The activity log keeps a record. This can’t be undone."
        confirmLabel="Delete item"
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
        testId="button-confirm-delete"
      />
    </div>
  );
}

function partOf(i: { variantLabel: string | null; barcode: string | null }) {
  return i.variantLabel || i.barcode || undefined;
}

