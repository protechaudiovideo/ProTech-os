// CalculatorHeader supplies the shared section menu for Origin and KGEAR.
import type { ReactNode } from "react";
import { BrandLogo } from "@/components/brand-logo";
import "./origin.css";

export function OriginLayout({ children, header }: { children: ReactNode; header?: ReactNode }) {
  return (
    <div className="origin-app">
      {header}
      {children}
    </div>
  );
}

/** The public shared-project page: no login and no ProTech OS shell (ORG-067). */
export function OriginPublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="origin-app min-h-svh bg-background px-4 pb-6 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="top-row mb-6 flex"><BrandLogo className="h-8" /></div>
        {children}
      </div>
    </div>
  );
}
