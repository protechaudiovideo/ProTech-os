// The app's theme switch, on the ProTech OS theme (one setting for the whole of ProTech OS).
import type { ReactNode } from "react";
import { useTheme as useProTechTheme } from "@/hooks/use-theme";

type Theme = "light" | "dark";

export function ThemeProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useTheme() {
  const { choice, setChoice: set } = useProTechTheme();
  const theme: Theme = choice === "system" ? (document.documentElement.classList.contains("dark") ? "dark" : "light") : choice;
  return {
    theme,
    toggleTheme: () => set(theme === "dark" ? "light" : "dark"),
    setTheme: (t: Theme) => set(t),
  };
}
