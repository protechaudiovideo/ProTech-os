import { createContext, useContext, useState, useCallback, useRef, ReactNode } from "react";

// Select mode (tap rows to pick them for Move, Delete and Batch edit; rename, recolor, reorder and delete folders)
// is its own switch. It used to come with the edit lock, which was removed (cut list A3, Dec 14 2026): quick
// stock edits now follow the person's Inventory role without unlocking.
interface SelectionContextType {
  selectMode: boolean;
  setSelectMode: (on: boolean) => void;
  selectedIds: Set<string>;
  setSelectedIds: (ids: Set<string>) => void;
  toggleSelection: (id: string) => void;
  clearSelection: () => void;
  isSelected: (id: string) => boolean;
  selectedCount: number;
}

const SelectionContext = createContext<SelectionContextType | null>(null);
// The setter alone never changes, so rows can turn select mode on (long press) without re-rendering on every
// selection change.
const SetSelectModeContext = createContext<((on: boolean) => void) | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selectMode, setSelectModeState] = useState(false);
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

  // Leaving select mode drops the selection.
  const setSelectMode = useCallback((on: boolean) => {
    setSelectModeState(on);
    if (!on) setSelectedIds(new Set());
  }, []);

  // Stable callback that reads from ref - never changes
  const isSelected = useCallback((id: string) => {
    return selectedIdsRef.current.has(id);
  }, []);

  return (
    <SelectionContext.Provider
      value={{
        selectMode,
        setSelectMode,
        selectedIds,
        setSelectedIds,
        toggleSelection,
        clearSelection,
        isSelected,
        selectedCount: selectedIds.size,
      }}
    >
      <SetSelectModeContext.Provider value={setSelectMode}>
        {children}
      </SetSelectModeContext.Provider>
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

export function useSetSelectMode() {
  const setSelectMode = useContext(SetSelectModeContext);
  if (!setSelectMode) {
    throw new Error("useSetSelectMode must be used within a SelectionProvider");
  }
  return setSelectMode;
}
