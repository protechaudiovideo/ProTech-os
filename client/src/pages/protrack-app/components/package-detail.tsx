// A package (TRK-024..TRK-049, TRK-122) on the design system (D-45). Phones: a full screen with a back button,
// modelled on the job screen: the status (tap to change), the name (rename), carrier and number, one primary action
// that follows the package's state (Mark received → Add photo → Process; Mark active for a processed one; Restore for
// a canceled one) with a square "…" for everything else, then bands: Tracking (facts and the event timeline), P.O.
// and labels (with notes), Delivery location (ship-to, storage, processed by), Photos, Activity. Desktop: the same
// content in a large dialog, the bands as cards in two columns.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Ban, Camera, CheckCheck, ChevronLeft, Copy, ExternalLink, ImagePlus, MoreHorizontal, PackageCheck, Pencil, RotateCcw, Trash2, Undo2, X,
} from "lucide-react";
import { BandStack, IconButton, SectionBand, StatusBadge, Timeline, useIsPhone, type TimelineStep } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BottomSheet } from "@/components/ds";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { getCarrierLabel, getCarrierTrackingUrl } from "@/pages/protrack-app/components/carrier-icon";
import { PackageLabelSelector } from "@/pages/protrack-app/components/label-manager";
import { PhotoGrid, usePackagePhotoCapture } from "@/pages/protrack-app/components/camera-capture";
import { ChoiceList, ChoiceRow, ConfirmSheet, ProcessSheet, StatusSheet } from "@/pages/protrack-app/components/sheets";
import {
  DELIVERY_LOCATION_PRESETS, STORAGE_LOCATIONS, amazonPhrase, etaLabel, locationLabel, packageTitle, shortWhen, statusLook,
} from "@/pages/protrack-app/lib/package-status";
import { formatDateEST, formatRelativeEST } from "@/pages/protrack-app/lib/date-utils";
import type { AppSettings, Label, Package, PackageStatus, TrackingEvent } from "@shared/schema/protrack";

interface PackageDetailProps {
  /** The package to show (null: closed). */
  packageId: string | null;
  /** What the list already knows, shown at once while the package loads. */
  initial?: Package | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** One labelled fact in a band: label on the left, the value and its small actions on the right. */
function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line py-1.5 last:border-b-0" data-testid={testId}>
      <span className="shrink-0 text-small text-ink-muted">{label}</span>
      <span className="flex min-w-0 items-center justify-end gap-1 text-right text-[15px] text-ink">{children}</span>
    </div>
  );
}

/** A value edited in place in a band: Save and Cancel under a 44px input (Enter saves, Escape cancels). */
function EditRow({ label, value, onSave, onCancel, pending, inputTestId, saveTestId, placeholder, mono, multiline }: {
  label: string; value: string; onSave: (v: string) => void; onCancel: () => void; pending?: boolean;
  inputTestId: string; saveTestId: string; placeholder?: string; mono?: boolean; multiline?: boolean;
}) {
  const [v, setV] = useState(value);
  const common = {
    value: v,
    placeholder,
    autoFocus: true,
    "aria-label": label,
    "data-testid": inputTestId,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCancel(); }
      if (e.key === "Enter" && !multiline) onSave(v.trim());
    },
  };
  return (
    <div className="space-y-2 py-2">
      <span className="block text-small font-medium text-ink">{label}</span>
      {multiline
        ? <Textarea {...common} onChange={(e) => setV(e.target.value)} className="min-h-24 text-base" />
        : <Input {...common} onChange={(e) => setV(e.target.value)} className={cn("h-11 text-base", mono && "font-mono")} />}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button onClick={() => onSave(v.trim())} disabled={pending} data-testid={saveTestId}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}

export function PackageDetail({ packageId, initial, open, onOpenChange }: PackageDetailProps) {
  const phone = useIsPhone();
  // Keep the last package on screen while the panel closes.
  const [shownId, setShownId] = useState(packageId);
  useEffect(() => { if (packageId) setShownId(packageId); }, [packageId]);
  const id = packageId ?? shownId;

  const shown = open && !!id;
  // The page underneath does not scroll while the package covers it.
  useEffect(() => {
    if (!shown) return;
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { html.style.overflow = before; };
  }, [shown]);

  // Not modal on purpose: the label picker and date popovers (a different Radix popover build) must stay tappable
  // above it. Outside taps never close it; the back button, Close, Escape and (desktop) the backdrop do.
  return (
    <DialogPrimitive.Root open={shown} onOpenChange={onOpenChange} modal={false}>
      <DialogPrimitive.Portal>
        {shown && <div aria-hidden className="fixed inset-0 z-50 bg-black/40 animate-in fade-in-0 max-md:hidden" onClick={() => onOpenChange(false)} data-testid="package-detail-backdrop" />}
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onInteractOutside={(e) => e.preventDefault()}
          // The shell's phone rule caps every [role=dialog] below the screen height; this one is the whole screen.
          style={{ maxHeight: "none", overflow: "hidden" }}
          className={cn(
            "fixed z-50 flex flex-col overflow-hidden bg-canvas text-ink outline-none",
            "max-md:inset-0 max-md:data-[state=open]:animate-in max-md:data-[state=open]:slide-in-from-right-8 max-md:data-[state=open]:fade-in-0",
            "md:left-1/2 md:top-1/2 md:h-[min(880px,calc(100dvh-4rem))] md:w-[min(1000px,calc(100vw-4rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border md:border-line md:shadow-sheet",
          )}
          data-testid="package-detail"
        >
          {id && <DetailBody key={id} id={id} initial={initial?.id === id ? initial : null} phone={phone} onClose={() => onOpenChange(false)} />}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function DetailBody({ id, initial, phone, onClose }: { id: string; initial: Package | null; phone: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const { data: fetched, isError } = useQuery<Package>({ queryKey: ["/api/packages", id], staleTime: 0, refetchOnMount: "always" });
  const pkg = fetched ?? initial ?? null;
  const { data: events = [], isLoading: eventsLoading } = useQuery<TrackingEvent[]>({ queryKey: ["/api/packages", id, "events"], staleTime: 0, refetchOnMount: "always" });
  const { data: labels = [], refetch: refetchLabels } = useQuery<Label[]>({ queryKey: ["/api/packages", id, "labels"], staleTime: 0, refetchOnMount: "always" });
  const { data: settings } = useQuery<AppSettings>({ queryKey: ["/api/settings"] });
  const { data: processor } = useQuery<{ firstName: string | null; lastName: string | null; email: string }>({
    queryKey: ["/api/users", pkg?.processedBy ?? ""],
    enabled: !!pkg?.processedBy,
  });
  const { data: activity = [] } = useQuery<Array<{ id: string; action: string; details: string | null; userName: string; createdAt: string }>>({
    queryKey: ["/api/admin/audit-logs", "package", pkg?.trackingNumber ?? ""],
    queryFn: async () => (await apiRequest("GET", `/api/admin/audit-logs?limit=10&search=${encodeURIComponent(pkg!.trackingNumber)}`)).json(),
    enabled: isAdmin && !!pkg?.trackingNumber,
  });

  const [editing, setEditing] = useState<null | "name" | "tracking" | "po" | "notes">(null);
  const [sheet, setSheet] = useState<null | "status" | "process" | "ship" | "storage" | "delete" | "cancel">(null);
  const [copied, setCopied] = useState(false);
  const [etaOpen, setEtaOpen] = useState(false);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
  };
  const fail = (what: string) => (error: Error) => {
    if (/^401/.test(error.message)) { window.location.href = "/login"; return; }
    toast({ title: `Couldn't ${what}`, description: "Check the connection and try again.", variant: "destructive" });
  };
  const patch = useMutation({
    mutationFn: async (fields: Record<string, unknown>) => { await apiRequest("PATCH", `/api/packages/${id}`, fields); },
    onSuccess: () => { invalidate(); setEditing(null); },
    onError: fail("save the change"),
  });
  const setStatus = useMutation({
    mutationFn: async (status: PackageStatus) => { await apiRequest("PATCH", `/api/packages/${id}/status`, { status }); },
    onSuccess: (_d, status) => {
      invalidate();
      if (status === "canceled") { toast({ title: "Order canceled", description: "It is on the Canceled filter and email syncs leave it alone." }); onClose(); }
    },
    onError: fail("change the status"),
  });
  const toggleReturn = useMutation({
    mutationFn: async (isReturn: boolean) => { await apiRequest("POST", `/api/packages/${id}/return`, { isReturn }); },
    onSuccess: (_d, isReturn) => { invalidate(); toast({ title: isReturn ? "Moved to Returns" : "Back in Packages" }); onClose(); },
    onError: fail("move the package"),
  });
  const remove = useMutation({
    mutationFn: async () => { await apiRequest("DELETE", `/api/packages/${id}`); },
    onSuccess: () => { invalidate(); setSheet(null); toast({ title: "Package deleted" }); onClose(); },
    onError: fail("delete the package"),
  });

  const photos = pkg?.photos ?? [];
  const capture = usePackagePhotoCapture({ packageId: id, packageStatus: pkg?.status, onProcess: () => setSheet("process") });

  const steps = useMemo<TimelineStep[]>(() => {
    if (!pkg) return [];
    const sorted = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    const settled = pkg.status === "processed" || pkg.status === "canceled";
    const out: TimelineStep[] = sorted.map((e, i) => ({
      id: e.id,
      label: e.description || statusLook(e.status as PackageStatus).label,
      detail: e.location || undefined,
      when: shortWhen(e.timestamp),
      state: i === sorted.length - 1 && !settled ? "now" : "done",
    }));
    if (["pending", "in_transit", "out_for_delivery", "exception", "unknown"].includes(pkg.status)) {
      out.push({ id: "todo-delivered", label: "Delivered", when: etaLabel(pkg.estimatedDelivery) ?? undefined, state: "todo" });
    }
    if (pkg.status !== "processed" && pkg.status !== "canceled") out.push({ id: "todo-processed", label: "Processed into storage", state: "todo" });
    return out;
  }, [events, pkg]);

  if (!pkg) {
    return (
      <>
        <TopBar phone={phone} onClose={onClose} title="Package" />
        <div className="flex flex-1 items-center justify-center p-8 text-small text-ink-muted">{isError ? "This package could not be found. It may have been deleted." : "Loading…"}</div>
      </>
    );
  }

  const carrier = getCarrierLabel(pkg.carrier);
  const title = packageTitle(pkg, carrier);
  const look = statusLook(pkg.status);
  const trackingUrl = getCarrierTrackingUrl(pkg.carrier, pkg.trackingNumber, pkg.amazonTrackingUrl);
  const photoRequired = settings?.photoRequiredForProcessing ?? true;
  const notHereYet = ["pending", "in_transit", "out_for_delivery", "exception", "unknown"].includes(pkg.status);
  const here = pkg.status === "delivered" || pkg.status === "picked_up";

  // The one thing to do now.
  type Action = { key: string; label: string; icon: typeof Camera; run: () => void; testId: string; pending?: boolean };
  const takePhoto: Action = { key: "photo", label: "Add photo", icon: Camera, run: capture.openCamera, testId: "button-detail-add-photo", pending: capture.busy };
  const process: Action = { key: "process", label: "Process", icon: CheckCheck, run: () => setSheet("process"), testId: "button-detail-process" };
  const received: Action = { key: "received", label: "Mark received", icon: PackageCheck, run: () => setStatus.mutate("delivered"), testId: "button-detail-mark-received", pending: setStatus.isPending };
  const markActive: Action = { key: "active", label: "Mark active", icon: RotateCcw, run: () => setStatus.mutate("delivered"), testId: "button-detail-mark-active", pending: setStatus.isPending };
  const restore: Action = { key: "restore", label: "Restore package", icon: RotateCcw, run: () => setStatus.mutate("pending"), testId: "button-uncancel-package", pending: setStatus.isPending };
  const primary: Action = pkg.status === "canceled" ? restore
    : pkg.status === "processed" ? markActive
    : notHereYet ? received
    : here && photoRequired && photos.length === 0 ? takePhoto
    : process;

  const copy = () => {
    navigator.clipboard?.writeText(pkg.trackingNumber).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const processorName = processor ? ([processor.firstName, processor.lastName].filter(Boolean).join(" ") || processor.email) : pkg.processedBy ? "…" : null;
  const lastSeen = pkg.carrier === "amazon" ? amazonPhrase(pkg.status) : pkg.currentLocation;

  return (
    <>
      <TopBar phone={phone} onClose={onClose} title={title} />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(24px+env(safe-area-inset-bottom))] md:p-6" data-testid="package-detail-scroll">
        {/* Header: status, name, carrier and number, the one primary action and "…". */}
        <header className="bg-surface p-4 md:mb-4 md:rounded-xl md:border md:border-line md:p-5 md:shadow-card">
          <div className="mb-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSheet("status")}
              className="-m-1 inline-flex min-h-8 items-center gap-1 rounded-lg p-1 hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand"
              aria-label={`Status: ${look.label}. Change status`}
              data-testid="select-status"
            >
              <StatusBadge tone={look.tone} testId="badge-detail-status">{look.label}</StatusBadge>
              <span className="text-small font-medium text-brand">Change</span>
            </button>
          </div>
          {editing === "name" ? (
            <EditRow label="Package name" value={pkg.name ?? ""} placeholder="Item name only, e.g. Sonos Amp (2)" pending={patch.isPending}
              onSave={(v) => patch.mutate({ name: v || null })} onCancel={() => setEditing(null)} inputTestId="input-package-name" saveTestId="button-save-name" />
          ) : (
            <div className="flex items-start gap-1">
              <h1 className="min-w-0 flex-1 break-words text-[24px] font-semibold leading-[30px] tracking-[-0.02em] text-ink" data-testid="text-detail-name">{title}</h1>
              <IconButton icon={Pencil} aria-label="Rename package" onClick={() => setEditing("name")} testId="button-edit-name" className="mt-0.5" />
            </div>
          )}
          <p className="mt-0.5 truncate text-[15px] text-ink-muted">
            {carrier} · <span className="font-mono tabular-nums">{pkg.trackingNumber || "No number"}</span>{pkg.poNumber ? ` · ${pkg.poNumber}` : ""}
          </p>
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)_44px] gap-2 md:max-w-md">
            <Button onClick={primary.run} disabled={primary.pending} className="min-h-11 w-full" data-testid={primary.testId}>
              <primary.icon />{primary.pending && primary.key !== "photo" ? "Saving…" : primary.label}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" className="size-11 min-h-11 p-0" aria-label="More actions" data-testid="button-detail-more"><MoreHorizontal className="!size-5" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-56">
                {primary.key !== "photo" && <DropdownMenuItem onSelect={capture.openCamera} data-testid="menu-detail-add-photo"><Camera />Take photo</DropdownMenuItem>}
                {primary.key !== "process" && pkg.status !== "processed" && pkg.status !== "canceled" && (
                  <DropdownMenuItem onSelect={() => setSheet("process")} data-testid="menu-detail-process"><CheckCheck />Process…</DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setSheet("status")} data-testid="menu-detail-status"><PackageCheck />Change status…</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setEditing("name")} data-testid="menu-detail-rename"><Pencil />Rename</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => toggleReturn.mutate(!pkg.isReturn)} data-testid="button-toggle-return">
                  <Undo2 />{pkg.isReturn ? "Not a return: back to Packages" : "This is a return"}
                </DropdownMenuItem>
                {pkg.status !== "canceled" && pkg.status !== "processed" && (
                  <DropdownMenuItem onSelect={() => setSheet("cancel")} data-testid="button-cancel-package"><Ban />Cancel order</DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setSheet("delete")} className="text-danger focus:text-danger" data-testid="button-detail-delete"><Trash2 />Delete package</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <BandStack bleed={false} className="mt-2 md:mt-0">
          <SectionBand title="Tracking" status={pkg.carrier === "amazon" ? "Amazon order" : carrier} testId="band-tracking">
            {editing === "tracking" ? (
              <EditRow label="Tracking number" value={pkg.trackingNumber} mono pending={patch.isPending}
                onSave={(v) => v && patch.mutate({ trackingNumber: v })} onCancel={() => setEditing(null)} inputTestId="input-tracking-number" saveTestId="button-save-tracking" />
            ) : (
              <Fact label="Number">
                <span className="truncate font-mono tabular-nums" data-testid="text-detail-tracking">{pkg.trackingNumber || "None"}</span>
                <IconButton icon={copied ? CheckCheck : Copy} aria-label={copied ? "Copied" : "Copy tracking number"} onClick={copy} testId="button-copy-tracking" />
                <IconButton icon={Pencil} aria-label="Edit tracking number" onClick={() => setEditing("tracking")} testId="button-edit-tracking" />
              </Fact>
            )}
            {notHereYet ? (
              <Fact label="Expected">
                <Popover open={etaOpen} onOpenChange={setEtaOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className="inline-flex min-h-8 items-center gap-1 rounded-lg px-1 text-[15px] text-ink hover:bg-surface-sunk" data-testid="button-edit-delivery">
                      {etaLabel(pkg.estimatedDelivery) ?? "Not set"}<Pencil className="size-3.5 text-ink-muted" aria-hidden />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="end">
                    <Calendar
                      mode="single"
                      selected={pkg.estimatedDelivery ? new Date(pkg.estimatedDelivery) : undefined}
                      onSelect={(date) => { if (date) { patch.mutate({ estimatedDelivery: date.toISOString() }); setEtaOpen(false); } }}
                      disabled={(date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
                      initialFocus
                    />
                    {pkg.estimatedDelivery && (
                      <div className="border-t border-line p-2">
                        <Button variant="destructive" size="sm" className="w-full" onClick={() => { patch.mutate({ estimatedDelivery: null }); setEtaOpen(false); }} data-testid="button-clear-delivery">Clear date</Button>
                      </div>
                    )}
                  </PopoverContent>
                </Popover>
              </Fact>
            ) : pkg.actualDelivery ? (
              <Fact label="Delivered"><span data-testid="text-detail-delivered">{formatDateEST(pkg.actualDelivery, "MMM d, h:mm a")}</span></Fact>
            ) : null}
            {lastSeen && <Fact label={pkg.carrier === "amazon" ? "Amazon says" : "Last seen"}><span className="truncate">{lastSeen}</span></Fact>}
            <Fact label="Updated"><span>{pkg.lastUpdated ? formatRelativeEST(pkg.lastUpdated) : "Unknown"}</span></Fact>
            {trackingUrl && (
              <div className="pt-1">
                <Button variant="ghost" size="sm" asChild className="-ml-2 text-brand">
                  <a href={trackingUrl} target="_blank" rel="noopener noreferrer" onClick={() => navigator.clipboard?.writeText(pkg.trackingNumber).catch(() => {})} data-testid="link-detail-tracking">
                    <ExternalLink />{pkg.carrier === "amazon" ? "Open on Amazon" : `Track on ${carrier}`}
                  </a>
                </Button>
              </div>
            )}
            <div className="mt-3">
              {eventsLoading ? <p className="text-small text-ink-muted">Loading the journey…</p> : <Timeline steps={steps} testId="timeline-tracking" />}
            </div>
          </SectionBand>

          <SectionBand title="P.O. and labels" testId="band-po">
            {editing === "po" ? (
              <EditRow label="P.O. (client or company)" value={pkg.poNumber ?? ""} placeholder="e.g. Smith residence" pending={patch.isPending}
                onSave={(v) => patch.mutate({ poNumber: v || null })} onCancel={() => setEditing(null)} inputTestId="input-po-number" saveTestId="button-save-po" />
            ) : (
              <Fact label="P.O.">
                <span className={cn("truncate", !pkg.poNumber && "text-ink-muted")} data-testid="text-detail-po">{pkg.poNumber || "Not set"}</span>
                <IconButton icon={Pencil} aria-label="Edit P.O." onClick={() => setEditing("po")} testId="button-edit-po" />
              </Fact>
            )}
            <div className="border-b border-line py-3">
              <span className="mb-2 block text-small text-ink-muted">Labels</span>
              <PackageLabelSelector
                packageId={pkg.id}
                packageLabels={labels}
                packageCarrier={pkg.carrier}
                packageName={pkg.name ?? undefined}
                nameManuallyEdited={!!pkg.nameManuallyEdited}
                onLabelsChange={() => { refetchLabels(); queryClient.invalidateQueries({ queryKey: ["/api/packages"] }); }}
              />
            </div>
            {editing === "notes" ? (
              <EditRow label="Notes" value={pkg.description ?? ""} multiline placeholder="Anything the team should know about this box" pending={patch.isPending}
                onSave={(v) => patch.mutate({ description: v || null })} onCancel={() => setEditing(null)} inputTestId="input-notes" saveTestId="button-save-notes" />
            ) : (
              <button type="button" onClick={() => setEditing("notes")} className="flex min-h-11 w-full items-start justify-between gap-3 py-3 text-left" data-testid="button-edit-notes">
                <span className="min-w-0">
                  <span className="block text-small text-ink-muted">Notes</span>
                  <span className={cn("block whitespace-pre-wrap break-words text-[15px]", pkg.description ? "text-ink" : "text-ink-muted")} data-testid="text-notes">{pkg.description || "Add a note"}</span>
                </span>
                <Pencil className="mt-1 size-4 shrink-0 text-ink-muted" aria-hidden />
              </button>
            )}
          </SectionBand>

          <SectionBand title="Delivery location" testId="band-location">
            <Fact label="Ship to">
              <span className={cn("truncate", !pkg.deliveryLocation && "text-ink-muted")}>{pkg.deliveryLocation || "Not set"}</span>
              <Button variant="ghost" size="sm" className="text-brand" onClick={() => setSheet("ship")} data-testid="select-delivery-location-detail">Change</Button>
            </Fact>
            {pkg.processedLocation && (
              <Fact label="Stored in">
                <span className="truncate" data-testid="text-storage-location">{locationLabel(pkg.processedLocation)}</span>
                <Button variant="ghost" size="sm" className="text-brand" onClick={() => setSheet("storage")} data-testid="select-storage-location">Move</Button>
              </Fact>
            )}
            {pkg.processedBy && <Fact label="Processed by"><span data-testid="text-processed-by">{processorName}</span></Fact>}
          </SectionBand>

          <SectionBand
            title="Photos"
            status={<><span data-testid={`badge-photo-count-${pkg.id}`}>{photos.length}</span> {photos.length === 1 ? "photo" : "photos"}</>}
            testId="band-photos"
          >
            {photos.length > 0
              ? <PhotoGrid packageId={pkg.id} photos={photos} />
              : <p className="text-small text-ink-muted">{photoRequired ? "No photos yet. Processing needs at least one photo of the box." : "No photos yet."}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={capture.openCamera} disabled={capture.busy} data-testid="button-camera-capture"><Camera />{capture.busy ? "Uploading…" : "Take photo"}</Button>
              <Button variant="secondary" onClick={capture.openLibrary} disabled={capture.busy} data-testid="button-gallery-upload"><ImagePlus />Add from library</Button>
            </div>
          </SectionBand>

          <SectionBand title="Activity" testId="band-activity">
            <Fact label="Source"><span className="truncate">{pkg.fromEmail ? "From an email" : "Added by hand"}</span></Fact>
            {pkg.fromEmail && pkg.emailSubject && <p className="border-b border-line py-2 text-small text-ink-muted">“{pkg.emailSubject}”</p>}
            <Fact label="Added"><span>{pkg.createdAt ? shortWhen(pkg.createdAt) : "Unknown"}</span></Fact>
            {isAdmin && activity.length > 0 && (
              <div className="mt-3">
                <Timeline
                  testId="timeline-activity"
                  steps={[...activity].reverse().map((a) => ({
                    id: a.id,
                    label: (a.details?.split("|")[2] || a.action.replace(/_/g, " ")).replace(/^\w/, (c) => c.toUpperCase()),
                    detail: a.userName,
                    when: shortWhen(a.createdAt),
                    state: "done" as const,
                  }))}
                />
              </div>
            )}
          </SectionBand>
        </BandStack>
      </div>

      {capture.elements}
      <StatusSheet
        open={sheet === "status"}
        onOpenChange={(o) => setSheet(o ? "status" : null)}
        current={pkg.status}
        onPick={(s) => (s === "processed" ? window.setTimeout(() => setSheet("process"), 150) : setStatus.mutate(s))}
      />
      <ProcessSheet open={sheet === "process"} onOpenChange={(o) => setSheet(o ? "process" : null)} packageIds={[pkg.id]} title={title} />
      <PlaceSheet
        open={sheet === "ship"}
        onOpenChange={(o) => setSheet(o ? "ship" : null)}
        title="Ship to"
        description="Where the box is being delivered. ProTech's ship-to at Staples is exactly “Staples”."
        options={DELIVERY_LOCATION_PRESETS.map((l) => ({ value: l, label: l }))}
        current={pkg.deliveryLocation}
        clearable
        testPrefix="ship"
        onPick={(v) => { patch.mutate({ deliveryLocation: v }); setSheet(null); }}
      />
      <PlaceSheet
        open={sheet === "storage"}
        onOpenChange={(o) => setSheet(o ? "storage" : null)}
        title="Move to"
        description="Where the processed package is stored now."
        options={STORAGE_LOCATIONS}
        current={pkg.processedLocation}
        testPrefix="storage"
        onPick={(v) => { if (v) patch.mutate({ processedLocation: v }, { onSuccess: () => toast({ title: "Storage location changed" }) }); setSheet(null); }}
      />
      <ConfirmSheet
        open={sheet === "cancel"}
        onOpenChange={(o) => setSheet(o ? "cancel" : null)}
        title={`Cancel “${title}”?`}
        description="It leaves the Active list and email syncs leave it alone. Find it again under Filter → Canceled, and restore it there."
        confirmLabel="Cancel order"
        onConfirm={() => { setSheet(null); setStatus.mutate("canceled"); }}
        testId="button-cancel-package"
      />
      <ConfirmSheet
        open={sheet === "delete"}
        onOpenChange={(o) => setSheet(o ? "delete" : null)}
        title={`Delete “${title}”?`}
        description="Its photos, labels and tracking history are deleted too. This can't be undone."
        confirmLabel="Delete package"
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        testId="button-detail-delete"
      />
    </>
  );
}

function TopBar({ phone, onClose, title }: { phone: boolean; onClose: () => void; title: string }) {
  return (
    <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)] md:min-h-12 md:px-4">
      {phone ? (
        <Button variant="ghost" onClick={onClose} className="min-h-11 gap-0.5 px-2 text-brand" data-testid="button-detail-back"><ChevronLeft className="!size-6" />Packages</Button>
      ) : (
        <span className="truncate text-small font-medium text-ink-muted">Package</span>
      )}
      <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
      {!phone && (
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" data-testid="button-detail-back"><X /></Button>
      )}
    </div>
  );
}

/** Choose a place from presets, type another, or (ship-to) clear it. */
function PlaceSheet({ open, onOpenChange, title, description, options, current, clearable, onPick, testPrefix }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description: string;
  options: Array<{ value: string; label: string }>; current: string | null | undefined; clearable?: boolean;
  onPick: (value: string | null) => void; testPrefix: string;
}) {
  const known = options.some((o) => o.value === current);
  const [other, setOther] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => { if (open) { setOther(!!current && !known); setText(current && !known ? current : ""); } }, [open, current, known]);
  const slug = (v: string) => v.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      testId={`sheet-${testPrefix}`}
      footer={other ? (
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => { const t = text.trim(); if (t && !t.startsWith("__")) onPick(t); }} disabled={!text.trim()} data-testid={testPrefix === "ship" ? "button-save-delivery-location" : `button-save-${testPrefix}`}>Save</Button>
        </>
      ) : undefined}
    >
      <ChoiceList label={title}>
        {options.map((o) => (
          <ChoiceRow key={o.value} selected={!other && current === o.value} onClick={() => onPick(o.value)} testId={`option-${testPrefix}-${slug(o.value)}`}>{o.label}</ChoiceRow>
        ))}
        <ChoiceRow selected={other} onClick={() => setOther(true)} testId={`option-${testPrefix}-other`}>Somewhere else…</ChoiceRow>
        {clearable && current && <ChoiceRow selected={false} onClick={() => onPick(null)} testId={`option-${testPrefix}-clear`}>Clear</ChoiceRow>}
      </ChoiceList>
      {other && (
        <div className="mt-3">
          <label htmlFor={`pt-${testPrefix}-other`} className="mb-1 block text-small font-medium text-ink">{title}</label>
          <Input id={`pt-${testPrefix}-other`} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Garcia's House" className="h-11 text-base" autoFocus
            data-testid={testPrefix === "ship" ? "input-delivery-location-custom" : `input-${testPrefix}-other`} />
        </div>
      )}
    </BottomSheet>
  );
}
