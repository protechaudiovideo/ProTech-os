// Take or choose a photo of a box that is not in ProTrack yet: it is saved to Received photos (TRK-047) to link to its
// package later. The camera opens straight from the tap (iPhone only opens it from a person's tap), so the page
// renders the hidden inputs from `elements` and calls openCamera/openLibrary in a click handler.
import { createElement, Fragment, useRef } from "react";
import { useUpload } from "@/pages/protrack-app/hooks/use-upload";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export function useReceivedPhotoCapture({ testId, galleryTestId, onSaved }: { testId: string; galleryTestId?: string; onSaved?: () => void }) {
  const { toast } = useToast();
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const { uploadFile, isUploading } = useUpload({
    onSuccess: async (response) => {
      await apiRequest("POST", "/api/unassigned-photos", { photoUrl: response.objectPath, notes: null });
      await queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      toast({ title: "Photo saved to Received photos", description: "Link it to its package when the package is in ProTrack." });
      onSaved?.();
    },
    onError: () => toast({ title: "Upload failed", description: "The photo was not saved. Try again.", variant: "destructive" }),
  });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadFile(file);
    if (camera.current) camera.current.value = "";
    if (library.current) library.current.value = "";
  };
  const elements = createElement(
    Fragment,
    null,
    createElement("input", { ref: camera, type: "file", accept: "image/*", capture: "environment", onChange, className: "hidden", "data-testid": testId }),
    createElement("input", { ref: library, type: "file", accept: ".jpg,.jpeg,.png,.gif,.webp,.heic,.heif", onChange, className: "hidden", "data-testid": galleryTestId ?? `${testId}-library` }),
  );
  return {
    openCamera: () => camera.current?.click(),
    openLibrary: () => library.current?.click(),
    isUploading,
    elements,
  };
}
