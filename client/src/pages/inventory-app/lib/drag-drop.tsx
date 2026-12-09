import { createContext, useContext, useState, useCallback } from "react";
import type { Item } from "@shared/schema/inventory";

interface DragDropContextType {
  draggedItem: Item | null;
  setDraggedItem: (item: Item | null) => void;
  isDragging: boolean;
}

const DragDropContext = createContext<DragDropContextType | null>(null);

export function DragDropProvider({ children }: { children: React.ReactNode }) {
  const [draggedItem, setDraggedItemState] = useState<Item | null>(null);

  const setDraggedItem = useCallback((item: Item | null) => {
    setDraggedItemState(item);
  }, []);

  return (
    <DragDropContext.Provider
      value={{
        draggedItem,
        setDraggedItem,
        isDragging: !!draggedItem,
      }}
    >
      {children}
    </DragDropContext.Provider>
  );
}

export function useDragDrop() {
  const context = useContext(DragDropContext);
  if (!context) {
    throw new Error("useDragDrop must be used within DragDropProvider");
  }
  return context;
}
