import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle, Loader2, Search } from "lucide-react";
import type { Package, UnassignedPhoto } from "@shared/schema/protrack";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OverlayLayersProvider, useOverlayLayers } from "@/components/ui/overlay-layers";
import { useToast } from "@/hooks/use-toast";
import { useTemporaryArchive } from "../contexts/temporary-archive";
import { useUpload } from "../hooks/use-upload";
import { packageTitle } from "../lib/package-title";
import { apiRequest, queryClient } from "../lib/queryClient";
import { getCarrierLabel } from "./carrier-icon";
import { PackagePhoto } from "./package-photo";
import { getStatusLabel } from "./status-badge";

// Save the photo first. Closing the picker or losing the connection while
// linking leaves a recoverable record under Photos → Unlinked.
export function usePhotoMatchUpload() {
  const [photo, setPhoto] = useState<UnassignedPhoto | null>(null);
  const { uploadFile } = useUpload();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: async (file: File) => {
      const uploaded = await uploadFile(file);
      if (!uploaded) throw new Error("Upload failed");
      const response = await apiRequest("POST", "/api/unassigned-photos", {
        photoUrl: uploaded.objectPath, notes: null,
      });
      return await response.json() as UnassignedPhoto;
    },
    onSuccess: saved => {
      void queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      setPhoto(saved);
    },
  });

  async function uploadPhoto(file: File) {
    try {
      await save.mutateAsync(file);
    } catch {
      toast({ title: "Couldn’t save the photo", description: "Please try again.", variant: "destructive" });
    }
  }

  return { photo, setPhoto, uploadPhoto, isUploading: save.isPending };
}

function rank(pkg: Package) {
  if (pkg.status === "processed" || pkg.status === "picked_up" || pkg.isArchived) return 2;
  return pkg.status === "delivered" ? 0 : 1;
}

export function PhotoMatchDialog({ photo, onClose }: { photo: UnassignedPhoto | null; onClose: () => void }) {
  if (!photo) return null;
  return <PhotoPicker key={photo.id} photo={photo} onClose={onClose} />;
}

function PhotoPicker({ photo, onClose }: { photo: UnassignedPhoto; onClose: () => void }) {
  const layers = useOverlayLayers();
  const { toast } = useToast();
  const { hidden } = useTemporaryArchive();
  const listRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useQuery<Package[]>({
    queryKey: ["/api/packages"], staleTime: 0,
  });
  const choices = useMemo(() => (data ?? [])
    .filter(pkg => !pkg.isReturn && pkg.status !== "canceled" && !hidden.has(pkg.id))
    .sort((a, b) => rank(a) - rank(b))
    .map(pkg => {
      const title = packageTitle(pkg);
      const info = [getCarrierLabel(pkg.carrier), pkg.trackingNumber, pkg.poNumber].filter(Boolean).join(" · ");
      return { pkg, title, info, keywords: [title, info, pkg.amazonOrderRef].join(" ").toLowerCase() };
    }), [data, hidden]);
  const words = search.trim().toLowerCase().split(/\s+/);
  const results = choices.filter(item => words.every(word => item.keywords.includes(word)));
  const selected = results.find(item => item.pkg.id === selectedId);
  const link = useMutation({
    mutationFn: (packageId: string) =>
      apiRequest("POST", `/api/unassigned-photos/${photo.id}/assign`, { packageId }),
    onSuccess: () => {
      queryClient.setQueryData<UnassignedPhoto[]>(["/api/unassigned-photos"],
        current => current?.filter(item => item.id !== photo.id));
      void queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Photo linked", description: selected?.title });
      onClose();
    },
  });

  return (
    <OverlayLayersProvider layers={{ ...layers, fitVisualViewport: true }}>
      <Dialog open onOpenChange={open => { if (!open && !link.isPending) onClose(); }}>
        <DialogContent
          inset="compact" className="flex max-h-[85dvh] max-w-md flex-col gap-3"
          onOpenAutoFocus={event => event.preventDefault()}
          data-testid="photo-match-dialog"
        >
          <div className="flex shrink-0 items-center gap-3">
            <PackagePhoto path={photo.photoUrl} alt="Photo to match" className="size-14 shrink-0 rounded-lg object-cover" />
            <DialogHeader>
              <DialogTitle>Match photo</DialogTitle>
              <DialogDescription>Search or scroll to find the package.</DialogDescription>
            </DialogHeader>
          </div>
          <div className="relative shrink-0">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Search packages" placeholder="Search packages"
              leadingIconInset density="prominent" className="text-base" value={search} disabled={link.isPending}
              onChange={event => {
                setSearch(event.target.value);
                setSelectedId(null);
                link.reset();
                if (listRef.current) listRef.current.scrollTop = 0;
              }}
              data-testid="input-photo-match-search" />
          </div>
          <div ref={listRef} className="min-h-16 max-h-[50dvh] overflow-y-auto overscroll-contain rounded-xl border border-border"
            role="group" aria-label="Packages" data-testid="photo-match-list">
            {isLoading ? (
              <div role="status" className="p-5 text-center text-sm text-muted-foreground">Loading packages…</div>
            ) : isError ? (
              <div role="alert" className="p-4 text-center text-sm">
                Couldn’t load packages. <Button variant="ghost" onClick={() => void refetch()}>Retry</Button>
              </div>
            ) : results.length === 0 ? (
              <p role="status" className="p-5 text-center text-sm text-muted-foreground">
                {choices.length ? "No matches. Try another name or number." : "No packages available."}
              </p>
            ) : results.map(({ pkg, title, info }) => (
              <Button surface="row" type="button" key={pkg.id} aria-pressed={selectedId === pkg.id}
                className="gap-3 border-b border-border px-3 py-2.5 last:border-b-0 hover:bg-muted aria-pressed:bg-primary/10"
                onClick={() => { setSelectedId(pkg.id); link.reset(); }} disabled={link.isPending}
                data-testid={`photo-match-package-${pkg.id}`}>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{title}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {getStatusLabel(pkg.status)} · {info}
                  </span>
                </span>
                {selectedId === pkg.id
                  ? <CheckCircle2 aria-hidden className="size-5 shrink-0 text-primary" />
                  : <Circle aria-hidden className="size-5 shrink-0 text-muted-foreground/60" />}
              </Button>
            ))}
          </div>
          {link.isError && <p role="alert" className="text-sm text-destructive">Couldn’t link this photo. Try again or keep it unlinked.</p>}
          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button variant="ghost" inset="compact" disabled={link.isPending} onClick={onClose} data-testid="button-keep-unlinked">
              Keep unlinked
            </Button>
            <Button disabled={!selected || isError || link.isPending} onClick={() => selected && link.mutate(selected.pkg.id)}
              data-testid="button-confirm-assign">
              {link.isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
              Link photo
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </OverlayLayersProvider>
  );
}
