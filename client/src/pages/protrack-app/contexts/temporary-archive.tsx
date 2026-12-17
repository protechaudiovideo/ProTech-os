import { createContext, useContext, useState, type ReactNode } from "react";

// The server's isArchived flag is for processed inventory. Archive here is
// local to this visit and survives tab switches and background polling.
const TemporaryArchive = createContext<{
  hidden: ReadonlySet<string>;
  archive: (ids: string[]) => void;
  refresh: () => void;
} | null>(null);

export function TemporaryArchiveProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const archive = (ids: string[]) => setHidden(previous => new Set([...previous, ...ids]));
  const refresh = () => setHidden(new Set());
  return <TemporaryArchive.Provider value={{ hidden, archive, refresh }}>{children}</TemporaryArchive.Provider>;
}

export function useTemporaryArchive() {
  const context = useContext(TemporaryArchive);
  if (!context) throw new Error("Missing Package Track archive provider");
  return context;
}
