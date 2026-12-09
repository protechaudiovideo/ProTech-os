import { createContext, useContext, useState, useCallback, ReactNode } from "react";

interface AddActionHandler {
  onAdd: () => void;
  label?: string;
  disabled?: boolean;
}

interface AddActionContextType {
  handler: AddActionHandler | null;
  registerAddAction: (handler: AddActionHandler) => void;
  unregisterAddAction: () => void;
}

const AddActionContext = createContext<AddActionContextType | null>(null);

export function AddActionProvider({ children }: { children: ReactNode }) {
  const [handler, setHandler] = useState<AddActionHandler | null>(null);

  const registerAddAction = useCallback((newHandler: AddActionHandler) => {
    setHandler(newHandler);
  }, []);

  const unregisterAddAction = useCallback(() => {
    setHandler(null);
  }, []);

  return (
    <AddActionContext.Provider value={{ handler, registerAddAction, unregisterAddAction }}>
      {children}
    </AddActionContext.Provider>
  );
}

export function useAddAction() {
  const context = useContext(AddActionContext);
  if (!context) {
    throw new Error("useAddAction must be used within AddActionProvider");
  }
  return context;
}

export function useRegisterAddAction(handler: AddActionHandler | null, deps: unknown[] = []) {
  const { registerAddAction, unregisterAddAction } = useAddAction();
  
  // Register/unregister based on handler presence
  if (handler) {
    registerAddAction(handler);
  }
  
  return { registerAddAction, unregisterAddAction };
}
