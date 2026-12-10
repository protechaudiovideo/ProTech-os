import { createContext, useContext, useState, ReactNode } from "react";

interface PhotoDialogContextType {
  isPhotoDialogOpen: boolean;
  setIsPhotoDialogOpen: (open: boolean) => void;
}

const PhotoDialogContext = createContext<PhotoDialogContextType | undefined>(undefined);

export function PhotoDialogProvider({ children }: { children: ReactNode }) {
  const [isPhotoDialogOpen, setIsPhotoDialogOpen] = useState(false);

  return (
    <PhotoDialogContext.Provider value={{ isPhotoDialogOpen, setIsPhotoDialogOpen }}>
      {children}
    </PhotoDialogContext.Provider>
  );
}

export function usePhotoDialog() {
  const context = useContext(PhotoDialogContext);
  if (!context) {
    return { isPhotoDialogOpen: false, setIsPhotoDialogOpen: () => {} };
  }
  return context;
}
