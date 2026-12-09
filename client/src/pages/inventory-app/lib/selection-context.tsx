import { createContext, useContext, useState, useCallback, useRef, ReactNode } from "react";

interface SelectionContextType {
  selectedIds: Set<string>;
  setSelectedIds: (ids: Set<string>) => void;
  toggleSelection: (id: string) => void;
  clearSelection: () => void;
  isSelected: (id: string) => boolean;
  selectedCount: number;
}

const SelectionContext = createContext<SelectionContextType | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Use ref to avoid recreating isSelected callback on every selection change
  const selectedIdsRef = useRef<Set<string>>(selectedIds);
  selectedIdsRef.current = selectedIds;

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Stable callback that reads from ref - never changes
  const isSelected = useCallback((id: string) => {
    return selectedIdsRef.current.has(id);
  }, []);

  return (
    <SelectionContext.Provider
      value={{
        selectedIds,
        setSelectedIds,
        toggleSelection,
        clearSelection,
        isSelected,
        selectedCount: selectedIds.size,
      }}
    >
      {children}
    </SelectionContext.Provider>
  );
}

export function useSelection() {
  const context = useContext(SelectionContext);
  if (!context) {
    throw new Error("useSelection must be used within a SelectionProvider");
  }
  return context;
}
