import { LoadError } from '@/components/load-error';
import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useUpload } from "@/pages/protrack-app/hooks/use-upload";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { 
  Camera, 
  ArrowLeft, 
  Trash2,
  Link as LinkIcon,
  Image,
  Loader2,
  MoreVertical,
  X,
  ImagePlus,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Link, useSearch } from "wouter";
import type { Package as PackageType, UnassignedPhoto } from "@shared/schema/protrack";
import { formatDistanceToNow } from "date-fns";
import { photoSrc } from "@/pages/protrack-app/lib/utils";

// ProTech OS: photos are served by ProTrack behind login (photoSrc).
function getPhotoUrl(photoUrl: string): string {
  return photoSrc(photoUrl);
}

interface GalleryPhoto {
  key: string;
  photoUrl: string;
  unassignedPhoto?: UnassignedPhoto;
  linkedPackage?: PackageType;
}

export default function UnassignedPhotos() {
  const { user } = useAuth();
  const { toast } = useToast();
  const searchString = useSearch();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<UnassignedPhoto | null>(null);
  const [enlargedPhoto, setEnlargedPhoto] = useState<GalleryPhoto | null>(null);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
  const [selectedPackageId, setSelectedPackageId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<"all" | "unlinked">("all");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedPhotoKeys, setSelectedPhotoKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    const params = new URLSearchParams(searchString);
    if (params.get('mode') === 'camera') {
      const timer = setTimeout(() => {
        fileInputRef.current?.click();
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [searchString]);

  const { uploadFile, isUploading } = useUpload({
    onSuccess: async (response) => {
      await apiRequest("POST", "/api/unassigned-photos", {
        photoUrl: response.objectPath,
        notes: null,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      toast({
        title: "Photo uploaded",
        description: "Photo has been saved. You can assign it to a package later.",
      });
    },
    onError: () => {
      toast({
        title: "Upload failed",
        description: "Failed to upload photo",
        variant: "destructive",
      });
    },
  });

  const { data: photos = [], isLoading: photosLoading, error: photosError, refetch: retryPhotos } = useQuery<UnassignedPhoto[]>({
    queryKey: ["/api/unassigned-photos"],
  });

  const { data: packages = [], isLoading: packagesLoading, error: packagesError, refetch: retryPackages } = useQuery<PackageType[]>({
    queryKey: ["/api/packages"],
  });

  const activePackages = packages.filter(p => !p.isArchived);
  const unlinkedGalleryPhotos = useMemo<GalleryPhoto[]>(
    () => photos.map((photo) => ({
      key: `unlinked-${photo.id}`,
      photoUrl: photo.photoUrl,
      unassignedPhoto: photo,
    })),
    [photos],
  );
  const linkedGalleryPhotos = useMemo<GalleryPhoto[]>(
    () => packages.flatMap((pkg) =>
      (pkg.photos ?? []).map((photoUrl, index) => ({
        key: `linked-${pkg.id}-${index}-${photoUrl}`,
        photoUrl,
        linkedPackage: pkg,
      })),
    ),
    [packages],
  );
  const allGalleryPhotos = useMemo(
    () => [...unlinkedGalleryPhotos, ...linkedGalleryPhotos],
    [unlinkedGalleryPhotos, linkedGalleryPhotos],
  );
  const currentTabPhotos = activeTab === "all" ? allGalleryPhotos : unlinkedGalleryPhotos;
  const selectedGalleryPhotos = currentTabPhotos.filter((photo) => selectedPhotoKeys.has(photo.key));

  const assignPhotoMutation = useMutation({
    mutationFn: async ({ photoId, packageId }: { photoId: string; packageId: string }) => {
      const res = await apiRequest("POST", `/api/unassigned-photos/${photoId}/assign`, {
        packageId,
      });
      return res.json();
    },
    onSuccess: (_data, { photoId }) => {
      queryClient.setQueryData<UnassignedPhoto[]>(
        ["/api/unassigned-photos"],
        (current = []) => current.filter((photo) => photo.id !== photoId),
      );
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setAssignDialogOpen(false);
      setSelectedPhoto(null);
      setSelectedPackageId("");
      toast({
        title: "Photo assigned",
        description: "Photo has been assigned to the package.",
      });
    },
    onError: () => {
      toast({
        title: "Assignment failed",
        description: "Failed to assign photo to package",
        variant: "destructive",
      });
    },
  });

  const deletePhotoMutation = useMutation({
    mutationFn: async (photoId: string) => {
      await apiRequest("DELETE", `/api/unassigned-photos/${photoId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/unassigned-photos"] });
      setDeleteDialogOpen(false);
      setSelectedPhoto(null);
      toast({
        title: "Photo deleted",
        description: "Photo has been deleted.",
      });
    },
    onError: () => {
      toast({
        title: "Delete failed",
        description: "Failed to delete photo",
        variant: "destructive",
      });
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (galleryPhotos: GalleryPhoto[]) => {
      let deleted = 0;
      let failed = 0;

      for (const photo of galleryPhotos) {
        try {
          if (photo.unassignedPhoto) {
            await apiRequest("DELETE", `/api/unassigned-photos/${photo.unassignedPhoto.id}`);
          } else if (photo.linkedPackage) {
            await apiRequest("DELETE", `/api/packages/${photo.linkedPackage.id}/photos`, {
              photoUrl: photo.photoUrl,
            });
          }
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
      setBulkDeleteDialogOpen(false);
      setSelectionMode(false);
      setSelectedPhotoKeys(new Set());
      toast({
        title: failed === 0 ? "Photos deleted" : "Some photos could not be deleted",
        description: failed === 0
          ? `${deleted} ${deleted === 1 ? "photo" : "photos"} deleted.`
          : `${deleted} deleted, ${failed} failed.`,
        variant: failed > 0 ? "destructive" : "default",
      });
    },
  });

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    await uploadFile(file);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (galleryInputRef.current) {
      galleryInputRef.current.value = "";
    }
  };

  const handleCaptureClick = () => {
    fileInputRef.current?.click();
  };

  const handleGalleryClick = () => {
    galleryInputRef.current?.click();
  };

  const handleAssign = (photo: UnassignedPhoto) => {
    setSelectedPhoto(photo);
    setAssignDialogOpen(true);
  };

  const handleDelete = (photo: UnassignedPhoto) => {
    setSelectedPhoto(photo);
    setDeleteDialogOpen(true);
  };

  const confirmAssign = () => {
    if (selectedPhoto && selectedPackageId) {
      assignPhotoMutation.mutate({
        photoId: selectedPhoto.id,
        packageId: selectedPackageId,
      });
    }
  };

  const confirmDelete = () => {
    if (selectedPhoto) {
      deletePhotoMutation.mutate(selectedPhoto.id);
    }
  };

  const togglePhotoSelection = (photoKey: string) => {
    setSelectedPhotoKeys((current) => {
      const next = new Set(current);
      if (next.has(photoKey)) {
        next.delete(photoKey);
      } else {
        next.add(photoKey);
      }
      return next;
    });
  };

  const cancelSelection = () => {
    setSelectionMode(false);
    setSelectedPhotoKeys(new Set());
  };

  const handleDeleteAll = () => {
    setSelectedPhotoKeys(new Set(currentTabPhotos.map((photo) => photo.key)));
    setBulkDeleteDialogOpen(true);
  };

  const handleTabChange = (value: string) => {
    setActiveTab(value as "all" | "unlinked");
    cancelSelection();
  };

  const renderPhotoGrid = (galleryPhotos: GalleryPhoto[], emptyMessage: string) => {
    if (galleryPhotos.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="h-16 w-16 rounded-full bg-muted flex items-center justify-center mb-4">
            <Image className="h-8 w-8 text-muted-foreground" />
          </div>
          <h2 className="text-lg font-medium mb-2">{emptyMessage}</h2>
          <p className="text-muted-foreground text-sm max-w-sm">
            Photos taken before a package is in ProTrack will appear here automatically.
          </p>
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
        {galleryPhotos.map((photo) => {
          const unassignedPhoto = photo.unassignedPhoto;
          const linkedPackage = photo.linkedPackage;
          const isSelected = selectedPhotoKeys.has(photo.key);

          return (
            <Card
              key={photo.key}
              className={`overflow-hidden transition-shadow ${isSelected ? "ring-2 ring-destructive ring-offset-2" : ""}`}
              data-testid={`card-photo-${photo.key}`}
            >
              <div className="relative aspect-square">
                <img
                  src={getPhotoUrl(photo.photoUrl)}
                  alt={linkedPackage ? `Photo linked to ${linkedPackage.name || linkedPackage.trackingNumber}` : "Unlinked package photo"}
                  className="w-full h-full object-cover"
                  onClick={() => {
                    if (!selectionMode) setEnlargedPhoto(photo);
                  }}
                  data-testid={`img-photo-${photo.key}`}
                />
                {selectionMode && (
                  <button
                    type="button"
                    className="absolute inset-0 z-10 cursor-pointer bg-black/10"
                    onClick={() => togglePhotoSelection(photo.key)}
                    aria-label={`${isSelected ? "Deselect" : "Select"} photo`}
                    aria-pressed={isSelected}
                    data-testid={`button-select-photo-${photo.key}`}
                  >
                    <span
                      className={`absolute top-2 left-2 h-7 w-7 rounded-full border-2 flex items-center justify-center ${
                        isSelected
                          ? "bg-destructive border-destructive text-destructive-foreground"
                          : "bg-black/50 border-white text-transparent"
                      }`}
                    >
                      <span className="text-sm font-bold">✓</span>
                    </span>
                  </button>
                )}
                {!selectionMode && unassignedPhoto && (
                  <div className="absolute top-2 right-2">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon"
                          variant="secondary"
                          className="h-8 w-8 rounded-full bg-black/50 text-white border-0"
                          data-testid={`button-photo-menu-${unassignedPhoto.id}`}
                        >
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => handleAssign(unassignedPhoto)}
                          data-testid={`menu-assign-${unassignedPhoto.id}`}
                        >
                          <LinkIcon className="h-4 w-4 mr-2" />
                          Link to Package
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleDelete(unassignedPhoto)}
                          className="text-destructive focus:text-destructive"
                          data-testid={`menu-delete-${unassignedPhoto.id}`}
                        >
                          <Trash2 className="h-4 w-4 mr-2" />
                          Delete Photo
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
              <CardContent className="p-2 min-w-0">
                {linkedPackage ? (
                  <>
                    <p className="text-xs font-medium break-words">
                      {linkedPackage.name || linkedPackage.trackingNumber}
                    </p>
                    <p className="text-[11px] text-muted-foreground">Linked to package</p>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {unassignedPhoto?.createdAt
                      ? formatDistanceToNow(new Date(unassignedPhoto.createdAt), { addSuffix: true })
                      : "Unlinked"}
                  </p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    );
  };

  if (photosError) return <LoadError label="package photos" error={photosError} retry={() => void retryPhotos()} />;
  if (packagesError) return <LoadError label="packages" error={packagesError} retry={() => void retryPackages()} />;
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-10 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="container mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link href="/">
              <Button variant="ghost" size="icon" data-testid="button-back">
                <ArrowLeft className="h-5 w-5" />
              </Button>
            </Link>
            <h1 className={`text-lg font-semibold ${selectionMode ? "hidden sm:block" : ""}`}>
              Received Packages
            </h1>
          </div>
          {selectionMode ? (
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={cancelSelection}
                data-testid="button-cancel-photo-selection"
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-destructive hover:text-destructive"
                disabled={currentTabPhotos.length === 0 || bulkDeleteMutation.isPending}
                onClick={handleDeleteAll}
                data-testid="button-delete-all-photos"
              >
                Delete All
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={selectedGalleryPhotos.length === 0}
                onClick={() => setBulkDeleteDialogOpen(true)}
                data-testid="button-delete-selected-photos"
              >
                <Trash2 className="h-4 w-4 mr-1.5" />
                Delete ({selectedGalleryPhotos.length})
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={currentTabPhotos.length === 0}
              onClick={() => setSelectionMode(true)}
              data-testid="button-start-photo-delete"
            >
              <Trash2 className="h-4 w-4 mr-1.5" />
              Delete
            </Button>
          )}
        </div>
      </header>

      {/* Camera input - opens camera on mobile */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileSelect}
        className="hidden"
        data-testid="input-photo-file"
      />
      
      {/* Gallery input - opens photo picker without camera (specific types to skip iOS camera prompt) */}
      <input
        ref={galleryInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.gif,.webp,.heic,.heif"
        onChange={handleFileSelect}
        className="hidden"
        data-testid="input-gallery-file"
      />

      <main className="container mx-auto px-4 py-6 max-md:pb-[calc(6rem+env(safe-area-inset-bottom))]">
        {photosLoading || packagesLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-5">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="all" data-testid="tab-all-photos">
                All Photos ({allGalleryPhotos.length})
              </TabsTrigger>
              <TabsTrigger value="unlinked" data-testid="tab-unlinked-photos">
                Unlinked ({unlinkedGalleryPhotos.length})
              </TabsTrigger>
            </TabsList>
            <TabsContent value="all" className="mt-0">
              {renderPhotoGrid(allGalleryPhotos, "No photos yet")}
            </TabsContent>
            <TabsContent value="unlinked" className="mt-0">
              {renderPhotoGrid(unlinkedGalleryPhotos, "No unlinked photos")}
            </TabsContent>
          </Tabs>
        )}
      </main>

      {/* Floating action buttons */}
      {!selectionMode && <div data-floating-action="" data-floating-bar="" className="fixed bottom-[calc(1.5rem+var(--shell-bottom-inset))] right-6 z-[9999] flex gap-3">
        {/* Gallery upload button */}
        <Button
          onClick={handleGalleryClick}
          disabled={isUploading}
          size="icon"
          variant="ghost"
          className="h-14 w-14 rounded-full bg-blue-400 hover:bg-blue-500 shadow-lg border-0"
          data-testid="button-gallery-upload"
        >
          <ImagePlus className="h-6 w-6 text-white" />
        </Button>
        {/* Camera button */}
        <Button
          onClick={handleCaptureClick}
          disabled={isUploading}
          size="icon"
          className="h-14 w-14 rounded-full bg-primary hover:bg-primary/90 shadow-lg"
          data-testid="button-capture-photo"
        >
          {isUploading ? (
            <Loader2 className="h-6 w-6 animate-spin text-primary-foreground" />
          ) : (
            <Camera className="h-6 w-6 text-primary-foreground" />
          )}
        </Button>
      </div>}

      <Dialog open={assignDialogOpen} onOpenChange={setAssignDialogOpen}>
        <DialogContent className="max-w-[380px]">
          <DialogHeader>
            <DialogTitle>Assign to Package</DialogTitle>
            <DialogDescription>
              Select a package to assign this photo to.
            </DialogDescription>
          </DialogHeader>
          {selectedPhoto && (
            <div className="relative aspect-video rounded-md overflow-hidden mb-4">
              <img
                src={getPhotoUrl(selectedPhoto.photoUrl)}
                alt="Photo to assign"
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <Select value={selectedPackageId} onValueChange={setSelectedPackageId}>
            <SelectTrigger data-testid="select-package">
              <SelectValue placeholder="Select a package" />
            </SelectTrigger>
            <SelectContent>
              {activePackages.map((pkg) => (
                <SelectItem key={pkg.id} value={pkg.id}>
                  <div className="flex flex-col">
                    <span className="font-medium">{pkg.name || pkg.trackingNumber}</span>
                    <span className="text-xs text-muted-foreground">{pkg.carrier.toUpperCase()}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAssignDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={confirmAssign}
              disabled={!selectedPackageId || assignPhotoMutation.isPending}
              data-testid="button-confirm-assign"
            >
              {assignPhotoMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              Assign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="max-w-[380px]">
          <DialogHeader>
            <DialogTitle>Delete Photo?</DialogTitle>
            <DialogDescription>
              This will permanently delete this photo. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {selectedPhoto && (
            <div className="relative aspect-video rounded-md overflow-hidden mb-4">
              <img
                src={getPhotoUrl(selectedPhoto.photoUrl)}
                alt="Photo to delete"
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              variant="destructive"
              onClick={confirmDelete}
              disabled={deletePhotoMutation.isPending}
              data-testid="button-confirm-delete"
            >
              {deletePhotoMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkDeleteDialogOpen} onOpenChange={setBulkDeleteDialogOpen}>
        <DialogContent className="max-w-[380px]">
          <DialogHeader>
            <DialogTitle>
              Delete {selectedGalleryPhotos.length} selected {selectedGalleryPhotos.length === 1 ? "photo" : "photos"}?
            </DialogTitle>
            <DialogDescription>
              This permanently deletes unlinked photos and removes linked photos from their packages. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setBulkDeleteDialogOpen(false)}
              disabled={bulkDeleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => bulkDeleteMutation.mutate(selectedGalleryPhotos)}
              disabled={selectedGalleryPhotos.length === 0 || bulkDeleteMutation.isPending}
              data-testid="button-confirm-bulk-delete"
            >
              {bulkDeleteMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              Delete Photos
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!enlargedPhoto} onOpenChange={(open) => !open && setEnlargedPhoto(null)}>
        <DialogContent className="max-w-[90vw] max-h-[90dvh] p-0 overflow-hidden bg-black/95 border-0">
          {enlargedPhoto && (
            <div className="relative w-full h-full flex items-center justify-center">
              <Button
                size="icon"
                variant="ghost"
                className="absolute top-4 right-4 z-10 text-white hover:bg-white/20"
                onClick={() => setEnlargedPhoto(null)}
                data-testid="button-close-enlarged"
              >
                <X className="h-6 w-6" />
              </Button>
              <img
                src={getPhotoUrl(enlargedPhoto.photoUrl)}
                alt="Enlarged photo"
                className="max-w-full max-h-[85dvh] object-contain"
                data-testid="img-enlarged-photo"
              />
              {enlargedPhoto.unassignedPhoto && (
                <div className="absolute bottom-4 left-0 right-0 flex justify-center gap-3">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const photo = enlargedPhoto.unassignedPhoto;
                      setEnlargedPhoto(null);
                      if (photo) handleAssign(photo);
                    }}
                    data-testid="button-enlarged-assign"
                  >
                    <LinkIcon className="h-4 w-4 mr-2" />
                    Link to Package
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      const photo = enlargedPhoto.unassignedPhoto;
                      setEnlargedPhoto(null);
                      if (photo) handleDelete(photo);
                    }}
                    data-testid="button-enlarged-delete"
                  >
                    <Trash2 className="h-4 w-4 mr-2" />
                    Delete
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
