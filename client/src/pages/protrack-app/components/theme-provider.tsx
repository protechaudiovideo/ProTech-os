// The app's theme switch (TRK-115), on the ProTech OS theme: one light/dark setting for the whole of ProTech OS
// (the app kept its own "packtrack-theme" setting).
import type { ReactNode } from "react";
import { useTheme as useProTechTheme } from "@/hooks/use-theme";

type Theme = "dark" | "light" | "system";

export function ThemeProvider({ children }: { children: ReactNode; defaultTheme?: Theme; storageKey?: string }) {
  return <>{children}</>;
}

export const useTheme = () => {
  const { choice, setChoice } = useProTechTheme();
  const theme: Theme = choice === "system" ? (document.documentElement.classList.contains("dark") ? "dark" : "light") : choice;
  return { theme, setTheme: (t: Theme) => setChoice(t) };
};
