import { useRef, useState, useEffect } from "react";
import { Camera, X, Loader2, ImagePlus, Image, Package, CheckCircle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useUpload } from "@/pages/protrack-app/hooks/use-upload";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { usePhotoDialog } from "@/pages/protrack-app/contexts/photo-dialog-context";
import { useQuery } from "@tanstack/react-query";
import { PackagePhoto } from "@/pages/protrack-app/components/package-photo";

interface CameraCaptureProps {
  packageId: string;
  packageName: string;
  onPhotoAdded?: (photoUrl: string) => void;
  variant?: "default" | "card";
  photoCount?: number;
  packageStatus?: string;
  onProcess?: () => void;
}

export function CameraCapture({ packageId, packageName, onPhotoAdded, variant = "default", photoCount = 0, packageStatus, onProcess }: CameraCaptureProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [showTakeAnotherDialog, setShowTakeAnotherDialog] = useState(false);
  const [showGalleryChoiceDialog, setShowGalleryChoiceDialog] = useState(false);
  const [showReceivedPhotosDialog, setShowReceivedPhotosDialog] = useState(false);
  const [assigningPhotoId, setAssigningPhotoId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const { setIsPhotoDialogOpen } = usePhotoDialog();

  const anyDialogOpen = showTakeAnotherDialog || showGalleryChoiceDialog || showReceivedPhotosDialog;

  useEffect(() => {
    setIsPhotoDialogOpen(anyDialogOpen);
    return () => {
      setIsPhotoDialogOpen(false);
    };
  }, [anyDialogOpen, setIsPhotoDialogOpen]);

  const { data: unassignedPhotos = [], isLoading: loadingUnassigned } = useQuery<any[]>({
    queryKey: ['/api/unassigned-photos'],
    enabled: showReceivedPhotosDialog,
  });
  
  const { uploadFile, isUploading, progress } = useUpload({
    onError: (error) => {
      toast({
        title: "Upload failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Show the "take another" dialog immediately
    setShowTakeAnotherDialog(true);
    
    // Clear both inputs right away so user can select the same file again
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (galleryInputRef.current) {
      galleryInputRef.current.value = "";
    }

    // Upload in background
    try {
      const result = await uploadFile(file);
      
      if (result) {
        setIsSaving(true);
        
        await apiRequest("POST", `/api/packages/${packageId}/photos`, { photoUrl: result.objectPath });

        await queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
        await queryClient.invalidateQueries({ queryKey: ['/api/packages', packageId] });
        
        onPhotoAdded?.(result.objectPath);
        
        toast({
          title: "Photo saved",
        });
      }
    } catch (error: any) {
      toast({
        title: "Failed to save photo",
        description: error.message || "Please try again",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleCameraClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    // Open camera
    fileInputRef.current?.click();
  };

  const handleGalleryClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setShowGalleryChoiceDialog(true);
  };

  const handleChooseCameraRoll = () => {
    setShowGalleryChoiceDialog(false);
    setTimeout(() => {
      galleryInputRef.current?.click();
    }, 100);
  };

  const handleChooseReceivedPhotos = () => {
    setShowGalleryChoiceDialog(false);
    setTimeout(() => {
      setShowReceivedPhotosDialog(true);
    }, 100);
  };

  const handleAssignPhoto = async (photoId: string) => {
    setAssigningPhotoId(photoId);
    try {
      await apiRequest("POST", `/api/unassigned-photos/${photoId}/assign`, { packageId });
      await queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
      await queryClient.invalidateQueries({ queryKey: ['/api/packages', packageId] });
      await queryClient.invalidateQueries({ queryKey: ['/api/unassigned-photos'] });
      toast({ title: "Photo added to package" });
      setShowReceivedPhotosDialog(false);
    } catch (error: any) {
      toast({
        title: "Failed to add photo",
        description: error.message || "Please try again",
        variant: "destructive",
      });
    } finally {
      setAssigningPhotoId(null);
    }
  };

  const handleTakeAnother = () => {
    setShowTakeAnotherDialog(false);
    // Small delay to allow dialog to close before opening camera
    setTimeout(() => {
      fileInputRef.current?.click();
    }, 100);
  };

  const handleUploadAnother = () => {
    setShowTakeAnotherDialog(false);
    setTimeout(() => {
      setShowGalleryChoiceDialog(true);
    }, 100);
  };

  const handleDone = () => {
    setShowTakeAnotherDialog(false);
  };

  return (
    <>
      {/* Camera input - opens camera on mobile */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileChange}
        className="hidden"
        data-testid="input-camera-file"
      />
      
      {/* Gallery input - opens photo picker without camera (specific types to skip iOS camera prompt) */}
      <input
        ref={galleryInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.gif,.webp,.heic,.heif"
        onChange={handleFileChange}
        className="hidden"
        data-testid="input-gallery-file"
      />
      
      <div className="flex items-center gap-1">
        {variant === "card" && photoCount > 0 && (
          <div 
            className="flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-primary-foreground text-xs font-medium"
            data-testid={`badge-photo-count-${packageId}`}
          >
            {photoCount}
          </div>
        )}
        {/* Camera button */}
        <Button
          size="icon"
          variant="ghost"
          onClick={handleCameraClick}
          aria-label={`Take a photo for ${packageName}`}
          disabled={isUploading || isSaving}
          className={variant === "card" ? "h-7 w-7" : undefined}
          data-testid={`button-camera-capture${variant === "card" ? `-${packageId}` : ""}`}
        >
          {isUploading || isSaving ? (
            <Loader2 className={`animate-spin ${variant === "card" ? "h-3.5 w-3.5" : "h-4 w-4"}`} />
          ) : (
            <Camera className={variant === "card" ? "h-3.5 w-3.5" : "h-4 w-4"} />
          )}
        </Button>
        {/* Gallery upload button */}
        <Button
          size="icon"
          variant="ghost"
          onClick={handleGalleryClick}
          aria-label={`Choose a photo for ${packageName}`}
          disabled={isUploading || isSaving}
          className={variant === "card" ? "h-7 w-7" : undefined}
          data-testid={`button-gallery-upload${variant === "card" ? `-${packageId}` : ""}`}
        >
          <ImagePlus className={variant === "card" ? "h-3.5 w-3.5" : "h-4 w-4"} />
        </Button>
      </div>

      <Dialog open={showTakeAnotherDialog} onOpenChange={setShowTakeAnotherDialog}>
        <DialogContent className="max-w-[340px] sm:max-w-sm [&>button:last-child]:hidden">
          <button
            onClick={handleDone}
            className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
            data-testid="button-photo-close"
          >
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </button>
          <DialogHeader>
            <DialogTitle>Photo saved</DialogTitle>
            <DialogDescription>
              Add another photo?
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-center gap-5 pt-2">
            <button
              onClick={handleTakeAnother}
              className="flex flex-col items-center justify-center gap-1.5 w-20 h-20 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
              data-testid="button-take-another"
            >
              <Camera className="h-6 w-6" />
              <span className="text-xs font-medium">Camera</span>
            </button>
            <button
              onClick={handleUploadAnother}
              className="flex flex-col items-center justify-center gap-1.5 w-20 h-20 rounded-xl bg-muted text-foreground hover:bg-muted/80 transition-colors"
              data-testid="button-upload-another"
            >
              <ImagePlus className="h-6 w-6" />
              <span className="text-xs font-medium">Gallery</span>
            </button>
            {onProcess && packageStatus && packageStatus !== 'processed' && (
              <button
                onClick={() => {
                  setShowTakeAnotherDialog(false);
                  setTimeout(() => onProcess(), 150);
                }}
                className="flex flex-col items-center justify-center gap-1.5 w-20 h-20 rounded-xl bg-green-500 text-white hover:bg-green-600 transition-colors"
                data-testid="button-photo-process"
              >
                <CheckCircle className="h-6 w-6" />
                <span className="text-xs font-medium">Process</span>
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showGalleryChoiceDialog} onOpenChange={setShowGalleryChoiceDialog}>
        <DialogContent className="max-w-[340px] sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Photo</DialogTitle>
            <DialogDescription>
              Where would you like to add a photo from?
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 pt-2">
            <Button onClick={handleChooseCameraRoll} className="w-full justify-start" data-testid="button-choose-camera-roll">
              <Image className="h-4 w-4 mr-3" />
              Camera Roll
            </Button>
            <Button variant="outline" onClick={handleChooseReceivedPhotos} className="w-full justify-start" data-testid="button-choose-received-photos">
              <Package className="h-4 w-4 mr-3" />
              Received Packages
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showReceivedPhotosDialog} onOpenChange={setShowReceivedPhotosDialog}>
        <DialogContent className="max-w-md sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Received Package Photos</DialogTitle>
            <DialogDescription>
              Tap a photo to add it to this package.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60dvh] overflow-y-auto">
            {loadingUnassigned ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : unassignedPhotos.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                No received package photos available.
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {unassignedPhotos.map((photo: any, index) => (
                  <Button
                    key={photo.id}
                    variant="outline"
                    aria-label={`Add received photo ${index + 1} to ${packageName}${photo.notes ? ", " + photo.notes : ""}`}
                    onClick={() => handleAssignPhoto(photo.id)}
                    disabled={assigningPhotoId === photo.id}
                    className="relative aspect-square h-auto p-0 rounded-md overflow-hidden"
                    data-testid={`button-assign-photo-${photo.id}`}
                  >
                    <PackagePhoto
                      path={photo.photoUrl}
                      alt={photo.notes || "Received package photo"}
                      className="w-full h-full object-cover"
                    />
                    {assigningPhotoId === photo.id && (
                      <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                        <Loader2 className="h-5 w-5 animate-spin text-white" />
                      </div>
                    )}
                    {photo.notes && (
                      <div className="absolute bottom-0 left-0 right-0 bg-black/60 px-1 py-0.5">
                        <p className="text-[10px] text-white truncate">{photo.notes}</p>
                      </div>
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface PhotoGalleryProps {
  packageId: string;
  photos: string[];
  onPhotoDeleted?: (photoUrl: string) => void;
}

export function PhotoGallery({ packageId, photos, onPhotoDeleted }: PhotoGalleryProps) {
  const [deletingPhoto, setDeletingPhoto] = useState<string | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<{ index: number; path: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { toast } = useToast();

  const handleDelete = async (photoUrl: string) => {
    if (deletingPhoto) return;
    setDeletingPhoto(photoUrl);
    
    try {
      await apiRequest("DELETE", `/api/packages/${packageId}/photos`, { photoUrl });

      await queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
      await queryClient.invalidateQueries({ queryKey: ['/api/packages', packageId] });
      
      setSelectedPhoto(current => current?.path === photoUrl ? null : current);
      onPhotoDeleted?.(photoUrl);
      
      toast({
        title: "Photo removed",
        description: "Removed from this package.",
      });
    } catch (error: any) {
      toast({
        title: "Failed to remove photo",
        description: error.message || "Please try again",
        variant: "destructive",
      });
    } finally {
      setDeletingPhoto(null);
    }
  };

  if (!photos || photos.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {photos.map((photoUrl, index) => (
        <Dialog key={`${index}:${photoUrl}`} open={selectedPhoto?.index === index && selectedPhoto.path === photoUrl}
          onOpenChange={open => {
            setConfirming(false);
            setSelectedPhoto(open ? { index, path: photoUrl } : null);
          }}>
          {/* Every pixel opens the preview. A touch must never remove a photo. */}
          <DialogTrigger
            type="button"
            className="size-16 shrink-0 overflow-hidden rounded-md kit-photo-target relative"
            aria-label={`View package photo ${index + 1} of ${photos.length}`}
            data-testid={`photo-thumbnail-${index}`}
          >
            <PackagePhoto path={photoUrl} alt={`Package photo ${index + 1}`} className="size-full object-cover" />
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} className="sm:max-w-2xl gap-0 p-0 z-[200]" overlayClassName="z-[200]"
            onEscapeKeyDown={event => {
              // Escape can reach the preview before the alert takes over keyboard events.
              if (!confirming) return;
              event.preventDefault();
              setConfirming(false);
            }}>
            <DialogHeader className="px-4 py-3 pr-12">
              <DialogTitle>Package photo {index + 1} of {photos.length}</DialogTitle>
            </DialogHeader>
            <PackagePhoto enlarged path={photoUrl} alt="Package photo"
              className="w-full h-auto max-h-[min(80dvh,calc(100dvh-9rem))] object-contain" />
            <DialogFooter className="p-3">
              <AlertDialog open={confirming} onOpenChange={setConfirming}>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="destructive" size="sm" disabled={!!deletingPhoto}
                    data-testid={`button-delete-photo-${index}`}>
                    {deletingPhoto === photoUrl ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
                    Remove photo
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="z-[210]" overlayClassName="z-[210]">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove photo {index + 1} from this package?</AlertDialogTitle>
                    <AlertDialogDescription>The original file will stay in storage.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={!!deletingPhoto}
                      onClick={() => handleDelete(photoUrl)} data-testid="button-confirm-remove-photo">
                      Remove photo
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ))}
    </div>
  );
}
