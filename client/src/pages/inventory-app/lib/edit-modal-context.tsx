import { createContext, useContext, useState, useCallback, useRef, useEffect, useId, ReactNode } from "react";

interface EditModalContextType {
  isEditModalOpen: boolean;
  setModalOpen: (id: string, open: boolean) => void;
}

const EditModalContext = createContext<EditModalContextType | null>(null);

export function EditModalProvider({ children }: { children: ReactNode }) {
  const [openModalIds, setOpenModalIds] = useState<Set<string>>(new Set());

  const setModalOpen = useCallback((id: string, open: boolean) => {
    setOpenModalIds((prev) => {
      const has = prev.has(id);
      if (open === has) return prev;
      const next = new Set(prev);
      if (open) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }, []);

  return (
    <EditModalContext.Provider value={{ isEditModalOpen: openModalIds.size > 0, setModalOpen }}>
      {children}
    </EditModalContext.Provider>
  );
}

export function useEditModal() {
  const context = useContext(EditModalContext);
  if (!context) {
    throw new Error("useEditModal must be used within EditModalProvider");
  }
  return context;
}

// Returns a stable setter scoped to this component instance. Each caller
// tracks its own open/closed state, so overlapping modals can't stomp each
// other's flag. Automatically clears its own flag on unmount.
export function useEditModalReporter(): (open: boolean) => void {
  const { setModalOpen } = useEditModal();
  const id = useId();
  const setOpen = useCallback((open: boolean) => setModalOpen(id, open), [setModalOpen, id]);

  useEffect(() => {
    return () => setModalOpen(id, false);
  }, [setModalOpen, id]);

  return setOpen;
}
