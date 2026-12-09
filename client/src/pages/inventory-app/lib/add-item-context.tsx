import { createContext, useContext, useState, ReactNode } from "react";
import type { ItemCategory } from "@shared/schema/inventory";

export interface AddItemInitialValues {
  name?: string;
  category?: ItemCategory;
  quantity?: number;
  locationId?: string;
  folderId?: string;
  fromVoice?: boolean;
}

interface AddItemContextType {
  isAddItemOpen: boolean;
  initialValues: AddItemInitialValues | null;
  openAddItem: (values?: AddItemInitialValues) => void;
  closeAddItem: () => void;
}

const AddItemContext = createContext<AddItemContextType | null>(null);

export function AddItemProvider({ children }: { children: ReactNode }) {
  const [isAddItemOpen, setIsAddItemOpen] = useState(false);
  const [initialValues, setInitialValues] = useState<AddItemInitialValues | null>(null);

  const openAddItem = (values?: AddItemInitialValues) => {
    setInitialValues(values || null);
    setIsAddItemOpen(true);
  };

  const closeAddItem = () => {
    setIsAddItemOpen(false);
    setInitialValues(null);
  };

  return (
    <AddItemContext.Provider value={{ isAddItemOpen, initialValues, openAddItem, closeAddItem }}>
      {children}
    </AddItemContext.Provider>
  );
}

export function useAddItem() {
  const context = useContext(AddItemContext);
  if (!context) {
    throw new Error("useAddItem must be used within AddItemProvider");
  }
  return context;
}
