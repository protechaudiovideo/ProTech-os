// A package's photos (TRK-043..TRK-046, TRK-049) on the design system (D-45). usePackagePhotoCapture gives a package
// its camera and library pickers: take a photo, choose one from the camera roll, or pick one of the received photos
// (unassigned, TRK-047). After each photo a sheet asks "Photo saved — add another?" and offers Process (TRK-044).
// PhotoGrid shows the thumbnails; a tap opens the photo large, with Remove photo (TRK-045).
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, CheckCheck, Image, ImagePlus, Loader2, Package, Trash2 } from "lucide-react";
import { BottomSheet, EmptyState } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useUpload } from "@/pages/protrack-app/hooks/use-upload";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { photoSrc } from "@/pages/protrack-app/lib/utils";
import type { UnassignedPhoto } from "@shared/schema/protrack";

interface CaptureOptions {
  packageId: string;
  packageStatus?: string;
  /** Offered in the "Photo saved" sheet while the package is not processed. */
  onProcess?: () => void;
}

/** The camera and library for one package: call openCamera/openLibrary from a tap; render `elements` once. */
export function usePackagePhotoCapture({ packageId, packageStatus, onProcess }: CaptureOptions) {
  const { toast } = useToast();
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [source, setSource] = useState(false);
  const [received, setReceived] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);

  const { data: unassigned = [], isLoading: loadingUnassigned } = useQuery<UnassignedPhoto[]>({
    queryKey: ["/api/unassigned-photos"],
    enabled: received,
  });
  const { uploadFile, isUploading } = useUpload({
    onError: (error) => toast({ title: "Upload failed", description: error.message, variant: "destructive" }),
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    await queryClient.invalidateQueries({ queryKey: ["/api/packages", packageId] });
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Ask "add another?" at once; the upload runs underneath (as in the app).
    setSaved(true);
    if (cameraRef.current) cameraRef.current.value = "";
    if (libraryRef.current) libraryRef.current.value = "";
    try {
      const result = await uploadFile(file);
      if (result) {
        setSaving(true);
        await apiRequest("POST", `/api/packages/${packageId}/photos`, { photoUrl: result.objectPath });
        await refresh();
        toast({ title: "Photo saved" });
      }
    } catch (error) {
      toast({ title: "Couldn't save the photo", description: (error as Error).message || "Try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const assign = async (photoId: string) => {
    setAssigning(photoId);
    try {
      await apiRequest("POST", `/api/unassigned-photos/${photoId}/assign`, { packageId });
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      toast({ title: "Photo added to the package" });
      setReceived(false);
    } catch (error) {
      toast({ title: "Couldn't add the photo", description: (error as Error).message || "Try again.", variant: "destructive" });
    } finally {
      setAssigning(null);
    }
  };

  const later = (fn: () => void) => window.setTimeout(fn, 120);
  const openCamera = () => cameraRef.current?.click();
  const openLibrary = () => setSource(true);
  const busy = isUploading || saving;
  const canProcess = !!onProcess && !!packageStatus && packageStatus !== "processed" && packageStatus !== "canceled";

  const elements = (
    <>
      {/* The camera on phones; the photo picker without the camera prompt (types listed for iOS). */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onFile} className="hidden" data-testid="input-camera-file" />
      <input ref={libraryRef} type="file" accept=".jpg,.jpeg,.png,.gif,.webp,.heic,.heif" onChange={onFile} className="hidden" data-testid="input-gallery-file" />

      <BottomSheet
        open={saved}
        onOpenChange={setSaved}
        title="Photo saved"
        description={busy ? "Uploading… you can take the next one now." : "Add another photo?"}
        testId="sheet-photo-saved"
        footer={
          <>
            <Button variant="secondary" onClick={() => { setSaved(false); later(openCamera); }} data-testid="button-take-another"><Camera />Take another</Button>
            <Button variant="secondary" onClick={() => { setSaved(false); later(() => setSource(true)); }} data-testid="button-upload-another"><ImagePlus />Choose from library</Button>
            <Button variant={canProcess ? "outline" : "default"} onClick={() => setSaved(false)} data-testid="button-photo-close">Done</Button>
            {canProcess && (
              <Button onClick={() => { setSaved(false); later(() => onProcess!()); }} data-testid="button-photo-process"><CheckCheck />Process</Button>
            )}
          </>
        }
      />

      <BottomSheet
        open={source}
        onOpenChange={setSource}
        title="Add a photo"
        description="From the phone's photos, or from the boxes photographed before they were in ProTrack."
        testId="sheet-photo-source"
        footer={
          <>
            <Button variant="secondary" onClick={() => { setSource(false); later(() => libraryRef.current?.click()); }} data-testid="button-choose-camera-roll"><Image />Camera roll</Button>
            <Button variant="secondary" onClick={() => { setSource(false); later(() => setReceived(true)); }} data-testid="button-choose-received-photos"><Package />Received photos</Button>
          </>
        }
      />

      <BottomSheet open={received} onOpenChange={setReceived} title="Received photos" description="Tap a photo to add it to this package." testId="sheet-received-photos">
        {loadingUnassigned ? (
          <div className="flex justify-center py-8"><Loader2 className="size-6 animate-spin text-ink-muted" /></div>
        ) : unassigned.length === 0 ? (
          <EmptyState icon={Camera} title="No received photos" description="Photos taken with Take photo before a package is in ProTrack wait here." />
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {unassigned.map((photo) => (
              <button
                key={photo.id}
                type="button"
                onClick={() => assign(photo.id)}
                disabled={assigning === photo.id}
                className="relative aspect-square overflow-hidden rounded-lg bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand"
                data-testid={`button-assign-photo-${photo.id}`}
              >
                <img src={photoSrc(photo.photoUrl)} alt={photo.notes || "Received package photo"} className="size-full object-cover" />
                {assigning === photo.id && <span className="absolute inset-0 flex items-center justify-center bg-black/50"><Loader2 className="size-5 animate-spin text-white" /></span>}
              </button>
            ))}
          </div>
        )}
      </BottomSheet>
    </>
  );

  return { openCamera, openLibrary, busy, elements };
}

/** The package's photos as thumbnails; a tap shows one large with Remove photo. */
export function PhotoGrid({ packageId, photos }: { packageId: string; photos: string[] }) {
  const { toast } = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const remove = async (photoUrl: string) => {
    setRemoving(true);
    try {
      await apiRequest("DELETE", `/api/packages/${packageId}/photos`, { photoUrl });
      await queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/packages", packageId] });
      toast({ title: "Photo removed" });
      setOpen(null);
    } catch (error) {
      toast({ title: "Couldn't remove the photo", description: (error as Error).message || "Try again.", variant: "destructive" });
    } finally {
      setRemoving(false);
    }
  };

  if (!photos.length) return null;
  return (
    <>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">
        {photos.map((url, i) => (
          <button
            key={`${url}-${i}`}
            type="button"
            onClick={() => setOpen(url)}
            className="aspect-square overflow-hidden rounded-lg bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand"
            aria-label={`Photo ${i + 1} of ${photos.length}`}
            data-testid={`photo-thumbnail-${i}`}
          >
            <img src={photoSrc(url)} alt="" className="size-full object-cover" />
          </button>
        ))}
      </div>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-w-2xl gap-3 p-3 sm:p-4">
          <DialogTitle className="sr-only">Package photo</DialogTitle>
          <DialogDescription className="sr-only">The photo, large.</DialogDescription>
          {open && <img src={photoSrc(open)} alt="Package photo" className="max-h-[70dvh] w-full rounded-lg object-contain" data-testid="img-package-photo" />}
          <div className="flex justify-end">
            <Button variant="destructive" onClick={() => open && remove(open)} disabled={removing} data-testid="button-delete-photo">
              <Trash2 />{removing ? "Removing…" : "Remove photo"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
