// ProTrack → Received photos (TRK-047/049) on the design system (D-45): boxes photographed before their package was
// in ProTrack, to link to a package later. All (unlinked and photos already on packages) / Unlinked; a tap enlarges a
// photo; each unlinked photo links to an active package or is deleted; Select deletes many. The phone's + button
// takes a photo (/protrack/photos?mode=camera opens the camera at once); Upload picks one from the library.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import { Camera, ChevronLeft, ImagePlus, Link as LinkIcon, Loader2, MoreVertical, Search, Trash2, X } from "lucide-react";
import { BottomSheet, EmptyState, PageHeader, Segmented, useFab, useIsPhone } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { photoSrc } from "@/pages/protrack-app/lib/utils";
import { useReceivedPhotoCapture } from "@/pages/protrack-app/hooks/use-received-photo";
import { getCarrierLabel } from "@/pages/protrack-app/components/carrier-icon";
import { ChoiceList, ChoiceRow, ConfirmSheet } from "@/pages/protrack-app/components/sheets";
import { packageTitle, shortWhen } from "@/pages/protrack-app/lib/package-status";
import type { Package as PackageType, UnassignedPhoto } from "@shared/schema/protrack";

interface GalleryPhoto {
  key: string;
  photoUrl: string;
  unassignedPhoto?: UnassignedPhoto;
  linkedPackage?: PackageType;
}

export default function UnassignedPhotos() {
  const { toast } = useToast();
  const phone = useIsPhone();
  const searchString = useSearch();
  const [tab, setTab] = useState<"all" | "unlinked">(() => (new URLSearchParams(searchString).get("view") === "unlinked" ? "unlinked" : "all"));
  const [enlarged, setEnlarged] = useState<GalleryPhoto | null>(null);
  const [assigning, setAssigning] = useState<UnassignedPhoto | null>(null);
  const [deleting, setDeleting] = useState<UnassignedPhoto | null>(null);
  const [packageId, setPackageId] = useState("");
  const [find, setFind] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  const capture = useReceivedPhotoCapture({ testId: "input-photo-file", galleryTestId: "input-gallery-file" });
  useFab(selectMode ? null : { label: "Take photo", icon: Camera, onClick: capture.openCamera, testId: "button-capture-photo" });

  // /photos?mode=camera opens the camera straight away (links from elsewhere).
  useEffect(() => {
    if (new URLSearchParams(searchString).get("mode") !== "camera") return;
    const t = window.setTimeout(() => capture.openCamera(), 100);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchString]);

  const { data: photos = [], isLoading: photosLoading } = useQuery<UnassignedPhoto[]>({ queryKey: ["/api/unassigned-photos"] });
  const { data: packages = [], isLoading: packagesLoading } = useQuery<PackageType[]>({ queryKey: ["/api/packages"] });
  const activePackages = packages.filter((p) => !p.isArchived && p.status !== "processed" && p.status !== "canceled");

  const unlinked = useMemo<GalleryPhoto[]>(() => photos.map((p) => ({ key: `unlinked-${p.id}`, photoUrl: p.photoUrl, unassignedPhoto: p })), [photos]);
  const linked = useMemo<GalleryPhoto[]>(
    () => packages.flatMap((pkg) => (pkg.photos ?? []).map((photoUrl, i) => ({ key: `linked-${pkg.id}-${i}-${photoUrl}`, photoUrl, linkedPackage: pkg }))),
    [packages],
  );
  const all = useMemo(() => [...unlinked, ...linked], [unlinked, linked]);
  const current = tab === "all" ? all : unlinked;
  const selectedPhotos = current.filter((p) => selectedKeys.has(p.key));

  const endSelect = () => { setSelectMode(false); setSelectedKeys(new Set()); };

  const assign = useMutation({
    mutationFn: async ({ photoId, packageId }: { photoId: string; packageId: string }) =>
      (await apiRequest("POST", `/api/unassigned-photos/${photoId}/assign`, { packageId })).json(),
    onSuccess: (_d, { photoId }) => {
      queryClient.setQueryData<UnassignedPhoto[]>(["/api/unassigned-photos"], (cur = []) => cur.filter((p) => p.id !== photoId));
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setAssigning(null);
      setPackageId("");
      toast({ title: "Photo linked", description: "It is on the package now." });
    },
    onError: () => toast({ title: "Couldn't link the photo", description: "Try again.", variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: async (photoId: string) => { await apiRequest("DELETE", `/api/unassigned-photos/${photoId}`); },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      setDeleting(null);
      toast({ title: "Photo deleted" });
    },
    onError: () => toast({ title: "Couldn't delete the photo", description: "Try again.", variant: "destructive" }),
  });
  const bulkDelete = useMutation({
    mutationFn: async (list: GalleryPhoto[]) => {
      let deleted = 0;
      let failed = 0;
      for (const photo of list) {
        try {
          if (photo.unassignedPhoto) await apiRequest("DELETE", `/api/unassigned-photos/${photo.unassignedPhoto.id}`);
          else if (photo.linkedPackage) await apiRequest("DELETE", `/api/packages/${photo.linkedPackage.id}/photos`, { photoUrl: photo.photoUrl });
          deleted += 1;
        } catch {
          failed += 1;
        }
      }
      return { deleted, failed };
    },
    onSuccess: ({ deleted, failed }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setBulkOpen(false);
      endSelect();
      toast({
        title: failed === 0 ? (deleted === 1 ? "Photo deleted" : `${deleted} photos deleted`) : "Some photos could not be deleted",
        description: failed === 0 ? undefined : `${deleted} deleted, ${failed} failed.`,
        variant: failed > 0 ? "destructive" : "default",
      });
    },
  });

  const toggle = (key: string) => setSelectedKeys((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const choices = useMemo(() => {
    const q = find.trim().toLowerCase();
    return activePackages.filter((p) => !q || [p.name, p.trackingNumber, p.poNumber].some((v) => v?.toLowerCase().includes(q))).slice(0, 50);
  }, [activePackages, find]);

  const actions = selectMode ? (
    <Button variant="outline" className="min-h-10" onClick={endSelect} data-testid="button-cancel-photo-selection">Done</Button>
  ) : (
    <>
      <Button variant="outline" className="min-h-10" disabled={current.length === 0} onClick={() => setSelectMode(true)} data-testid="button-start-photo-delete">Select</Button>
      <Button variant={phone ? "secondary" : "default"} className="min-h-10" onClick={capture.openLibrary} disabled={capture.isUploading} data-testid="button-gallery-upload">
        {capture.isUploading ? <Loader2 className="animate-spin" /> : <ImagePlus />}Upload
      </Button>
      {!phone && (
        <Button variant="secondary" className="min-h-10" onClick={capture.openCamera} disabled={capture.isUploading} data-testid="button-capture-photo-desktop"><Camera />Take photo</Button>
      )}
    </>
  );

  return (
    <div className="mx-auto max-w-5xl" data-testid="page-received-photos">
      <Link href="/" className="-ml-2 mb-1 inline-flex min-h-10 items-center gap-0.5 rounded-lg px-2 text-[15px] font-medium text-brand hover:bg-brand-soft" data-testid="button-back">
        <ChevronLeft className="size-5" aria-hidden />Packages
      </Link>
      <PageHeader
        title="Received photos"
        description={selectMode ? `${selectedPhotos.length} selected` : "Boxes photographed before their package was in ProTrack. Link each one to its package."}
        actions={actions}
        className="mb-4"
        testId="text-photos-title"
      />
      <Segmented
        aria-label="Which photos"
        value={tab}
        onChange={(v) => { setTab(v); endSelect(); }}
        className="md:min-w-[320px]"
        options={[
          { value: "all", label: "All photos", count: all.length, testId: "tab-all-photos" },
          { value: "unlinked", label: "Unlinked", count: unlinked.length, testId: "tab-unlinked-photos" },
        ]}
      />
      {capture.elements}

      <div className="mt-4">
        {photosLoading || packagesLoading ? (
          <div className="flex justify-center py-12"><Loader2 className="size-8 animate-spin text-ink-muted" /></div>
        ) : current.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface">
            <EmptyState
              icon={Camera}
              title={tab === "all" ? "No photos yet" : "No unlinked photos"}
              description="Photograph a box with Take photo before its package is in ProTrack; it waits here until you link it."
              action={<Button onClick={capture.openCamera}><Camera />Take photo</Button>}
              testId="empty-photos"
            />
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {current.map((photo) => {
              const u = photo.unassignedPhoto;
              const pkg = photo.linkedPackage;
              const on = selectedKeys.has(photo.key);
              return (
                <li key={photo.key} className={cn("overflow-hidden rounded-xl border border-line bg-surface shadow-card", on && "ring-2 ring-danger ring-offset-2 ring-offset-canvas")} data-testid={`card-photo-${photo.key}`}>
                  <div className="relative aspect-square bg-surface-sunk">
                    <button type="button" className="block size-full" onClick={() => (selectMode ? toggle(photo.key) : setEnlarged(photo))} aria-label={selectMode ? `${on ? "Deselect" : "Select"} photo` : "Enlarge photo"} aria-pressed={selectMode ? on : undefined} data-testid={selectMode ? `button-select-photo-${photo.key}` : undefined}>
                      <img src={photoSrc(photo.photoUrl)} alt={pkg ? `Photo on ${pkg.name || pkg.trackingNumber}` : "Unlinked box photo"} className="size-full object-cover" data-testid={`img-photo-${photo.key}`} />
                      {selectMode && (
                        <span aria-hidden className={cn("absolute left-2 top-2 flex size-7 items-center justify-center rounded-full border-2", on ? "border-danger bg-danger text-white" : "border-white bg-black/40 text-transparent")}>✓</span>
                      )}
                    </button>
                    {!selectMode && u && (
                      <div className="absolute right-1.5 top-1.5">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button" className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white" aria-label="Photo actions" data-testid={`button-photo-menu-${u.id}`}>
                              <MoreVertical className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setAssigning(u)} data-testid={`menu-assign-${u.id}`}><LinkIcon />Link to a package</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setDeleting(u)} className="text-danger focus:text-danger" data-testid={`menu-delete-${u.id}`}><Trash2 />Delete photo</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 px-3 py-2">
                    {pkg ? (
                      <>
                        <p className="truncate text-small font-semibold text-ink">{packageTitle(pkg, getCarrierLabel(pkg.carrier))}</p>
                        <p className="text-[12px] leading-4 text-ink-muted">On a package</p>
                      </>
                    ) : (
                      <>
                        <p className="truncate text-small font-semibold text-ink">Not linked yet</p>
                        <p className="text-[12px] leading-4 text-ink-muted">{u?.createdAt ? shortWhen(u.createdAt) : ""}</p>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {selectMode && <div aria-hidden className="h-24" />}
      </div>

      {selectMode && (
        <div
          className="fixed inset-x-0 z-30 border-t border-line bg-surface/95 backdrop-blur md:inset-x-auto md:bottom-6 md:left-1/2 md:-translate-x-1/2 md:rounded-2xl md:border md:shadow-sheet"
          style={{ bottom: phone ? "var(--shell-bottom-inset)" : undefined }}
          role="toolbar"
          aria-label={`${selectedPhotos.length} selected`}
          data-testid="photo-action-bar"
        >
          <div className="mx-auto flex max-w-lg items-center gap-2 px-4 py-2">
            <Button variant="outline" className="min-h-11 flex-1" disabled={current.length === 0 || bulkDelete.isPending} onClick={() => { setSelectedKeys(new Set(current.map((p) => p.key))); setBulkOpen(true); }} data-testid="button-delete-all-photos">Delete all</Button>
            <Button variant="destructive" className="min-h-11 flex-1" disabled={selectedPhotos.length === 0} onClick={() => setBulkOpen(true)} data-testid="button-delete-selected-photos"><Trash2 />Delete ({selectedPhotos.length})</Button>
          </div>
        </div>
      )}

      <BottomSheet
        open={!!assigning}
        onOpenChange={(o) => { if (!o) { setAssigning(null); setPackageId(""); setFind(""); } }}
        title="Link to a package"
        description="The photo moves onto the package and leaves Received photos."
        testId="sheet-assign"
        footer={
          <>
            <Button variant="outline" onClick={() => setAssigning(null)}>Cancel</Button>
            <Button onClick={() => assigning && packageId && assign.mutate({ photoId: assigning.id, packageId })} disabled={!packageId || assign.isPending} data-testid="button-confirm-assign">
              {assign.isPending ? "Linking…" : "Link photo"}
            </Button>
          </>
        }
      >
        {assigning && <img src={photoSrc(assigning.photoUrl)} alt="The photo to link" className="mb-3 aspect-video w-full rounded-xl object-cover" />}
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" aria-hidden />
          <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a package" className="h-11 bg-surface pl-9 text-base" aria-label="Find a package" data-testid="input-find-package" />
        </div>
        {choices.length === 0 ? (
          <p className="py-4 text-center text-small text-ink-muted">No active package matches.</p>
        ) : (
          <ChoiceList label="Package">
            {choices.map((p) => (
              <ChoiceRow key={p.id} selected={packageId === p.id} onClick={() => setPackageId(p.id)} testId={`option-package-${p.id}`}>
                <span className="block truncate">{packageTitle(p, getCarrierLabel(p.carrier))}</span>
                <span className="block truncate text-small font-normal text-ink-muted">{getCarrierLabel(p.carrier)} · <span className="font-mono">{p.trackingNumber}</span>{p.poNumber ? ` · ${p.poNumber}` : ""}</span>
              </ChoiceRow>
            ))}
          </ChoiceList>
        )}
      </BottomSheet>

      <ConfirmSheet
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this photo?"
        description="It is deleted for good; no package has it."
        confirmLabel="Delete photo"
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        testId="button-delete-photo"
      />
      <ConfirmSheet
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        title={`Delete ${selectedPhotos.length} ${selectedPhotos.length === 1 ? "photo" : "photos"}?`}
        description="Unlinked photos are deleted for good; photos on packages are removed from their package."
        confirmLabel="Delete photos"
        pending={bulkDelete.isPending}
        onConfirm={() => bulkDelete.mutate(selectedPhotos)}
        testId="button-bulk-delete-photos"
      />

      <Dialog open={!!enlarged} onOpenChange={(o) => !o && setEnlarged(null)}>
        <DialogContent className="max-h-[90dvh] max-w-[90vw] gap-0 overflow-hidden border-0 bg-black p-0 [&>button:last-child]:hidden">
          <DialogTitle className="sr-only">Photo</DialogTitle>
          <DialogDescription className="sr-only">The photo, large.</DialogDescription>
          {enlarged && (
            <div className="relative flex size-full items-center justify-center">
              <Button size="icon" variant="ghost" className="absolute right-3 top-3 z-10 size-10 text-white hover:bg-white/20" onClick={() => setEnlarged(null)} aria-label="Close" data-testid="button-close-enlarged"><X className="!size-6" /></Button>
              <img src={photoSrc(enlarged.photoUrl)} alt="Enlarged photo" className="max-h-[85dvh] max-w-full object-contain" data-testid="img-enlarged-photo" />
              {enlarged.unassignedPhoto && (
                <div className="absolute inset-x-0 bottom-4 flex justify-center gap-3">
                  <Button variant="secondary" onClick={() => { const p = enlarged.unassignedPhoto!; setEnlarged(null); setAssigning(p); }} data-testid="button-enlarged-assign"><LinkIcon />Link to a package</Button>
                  <Button variant="destructive" className="bg-danger-soft" onClick={() => { const p = enlarged.unassignedPhoto!; setEnlarged(null); setDeleting(p); }} data-testid="button-enlarged-delete"><Trash2 />Delete</Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
