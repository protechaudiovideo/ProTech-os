// The open package lives in the address (?package=<id>), so the phone's back gesture closes it, a link can open
// one, and the list underneath keeps its search, filters and scroll (D-45: the package is its own screen on phones).
import { useCallback, useEffect, useState } from "react";

const read = () => new URLSearchParams(window.location.search).get("package");

export function usePackageParam(): [string | null, (id: string) => void, () => void] {
  const [id, setId] = useState<string | null>(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const open = useCallback((next: string) => {
    const u = new URL(window.location.href);
    u.searchParams.set("package", next);
    window.history.pushState({ ...(window.history.state ?? {}), protrackPackage: next }, "", u);
    setId(next);
  }, []);
  const close = useCallback(() => {
    if (window.history.state?.protrackPackage) {
      window.history.back();
      setId(null);
      return;
    }
    const u = new URL(window.location.href);
    u.searchParams.delete("package");
    window.history.replaceState(window.history.state, "", u);
    setId(null);
  }, []);
  return [id, open, close];
}
