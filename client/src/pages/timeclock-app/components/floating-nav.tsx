import { Clock, Calendar, FileText, BarChart3 } from "lucide-react";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { useLocation } from "wouter";
import { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";

/** The element in the Timeclock header where this bar docks on desktop (TimeclockApp.tsx). */
export const TIMECLOCK_NAV_SLOT = "timeclock-nav-slot";

const DESKTOP_QUERY = "(min-width: 768px)";

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia(DESKTOP_QUERY).matches);
  useEffect(() => {
    const mql = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => setIsDesktop(mql.matches);
    mql.addEventListener("change", onChange);
    onChange();
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

type TabType = "clock-in" | "timesheets" | "calendar" | "reports";

interface FloatingNavProps {
  activeTab?: TabType;
  onTabChange?: (tab: TabType) => void;
  isAdmin?: boolean;
  canViewReports?: boolean;
}

/**
 * ProTech OS (plan 5.11): the module tabs at the top of Timeclock now do this bar's job on every screen size, so the
 * pages no longer show it. Kept (unused) so the pages' calls stay as in the app.
 */
export function FloatingNav(_props: FloatingNavProps) {
  return null;
}

/** The app's original bar, no longer shown (see FloatingNav). */
export function LegacyFloatingNav({ activeTab = "clock-in", onTabChange, isAdmin = false, canViewReports = false }: FloatingNavProps) {
  const [, setLocation] = useLocation();
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  
  // ProTech OS (D-41): the floating pill covered the timesheet table on desktop. From 768 px it docks in the
  // header instead (in normal flow); phones keep the floating pill, and the app's main area leaves room for it.
  const isDesktop = useIsDesktop();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setSlot(isDesktop ? document.getElementById(TIMECLOCK_NAV_SLOT) : null);
  }, [isDesktop]);
  const docked = isDesktop && slot !== null;

  const [indicatorStyle, setIndicatorStyle] = useState({ transform: 'translateX(0)', width: 0 });
  const [hasInitialized, setHasInitialized] = useState(false);

  const tabs = useMemo(() => {
    if (isAdmin || canViewReports) {
      return ["clock-in", "timesheets", "reports"] as const;
    }
    return ["clock-in", "timesheets", "calendar"] as const;
  }, [isAdmin, canViewReports]);

  const getActiveIndex = useCallback(() => {
    return tabs.indexOf(activeTab as any);
  }, [activeTab, tabs]);

  const updateIndicator = useCallback(() => {
    const container = containerRef.current;
    const activeIndex = getActiveIndex();
    const button = buttonRefs.current[activeIndex];
    
    if (container && button && activeIndex >= 0) {
      const containerRect = container.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      const offsetLeft = buttonRect.left - containerRect.left;
      
      setIndicatorStyle({
        transform: `translateX(${offsetLeft}px)`,
        width: buttonRect.width,
      });
      
      if (!hasInitialized) {
        requestAnimationFrame(() => setHasInitialized(true));
      }
    }
  }, [getActiveIndex, hasInitialized]);

  useLayoutEffect(() => {
    updateIndicator();
  }, [activeTab, updateIndicator, docked]);

  useLayoutEffect(() => {
    const timer = requestAnimationFrame(updateIndicator);
    window.addEventListener('resize', updateIndicator);
    return () => {
      cancelAnimationFrame(timer);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [updateIndicator]);

  const handleTabClick = (tab: TabType) => {
    onTabChange?.(tab);
    switch (tab) {
      case "clock-in":
        setLocation("/");
        break;
      case "timesheets":
        setLocation("/timesheet");
        break;
      case "calendar":
        setLocation("/calendar");
        break;
      case "reports":
        setLocation("/admin/reports");
        break;
    }
  };

  const bar = (
    <div
      className={docked ? "flex justify-center" : "fixed left-1/2 -translate-x-1/2 z-[200]"}
      style={docked ? undefined : { bottom: '46px' }}
      data-testid="timeclock-nav"
    >
      <div 
        ref={containerRef}
        className={`${docked ? "bg-muted/60 border" : "glass-panel"} rounded-full px-1 py-1 flex items-center gap-1 relative`}
      >
        <div 
          className={`absolute h-[36px] bg-blue-500/10 dark:bg-blue-400/15 rounded-full border border-blue-500/10 dark:border-blue-400/15 pointer-events-none ${
            hasInitialized ? 'transition-[transform,width] duration-300 ease-out' : ''
          }`}
          style={{
            transform: indicatorStyle.transform,
            width: indicatorStyle.width || 'auto',
            left: 0,
            opacity: indicatorStyle.width > 0 ? 1 : 0,
          }}
        />
        
        <Button
          ref={(el) => { buttonRefs.current[0] = el; }}
          variant="ghost"
          className={`rounded-full gap-1.5 px-3 min-w-[80px] h-[36px] justify-center transition-colors duration-300 ease-out relative z-10 ${
            activeTab === "clock-in" ? "text-blue-600 dark:text-blue-400" : ""
          }`}
          onClick={() => handleTabClick("clock-in")}
          data-testid="nav-clock-in"
        >
          <Clock className="h-4 w-4" />
          <span className="text-sm">Clock-In</span>
        </Button>
        
        <Button
          ref={(el) => { buttonRefs.current[1] = el; }}
          variant="ghost"
          className={`rounded-full gap-1.5 px-3 min-w-[90px] h-[36px] justify-center transition-colors duration-300 ease-out relative z-10 ${
            activeTab === "timesheets" ? "text-blue-600 dark:text-blue-400" : ""
          }`}
          onClick={() => handleTabClick("timesheets")}
          data-testid="nav-timesheets"
        >
          <FileText className="h-4 w-4" />
          <span className="text-sm">Timesheets</span>
        </Button>
        
        {isAdmin || canViewReports ? (
          <Button
            ref={(el) => { buttonRefs.current[2] = el; }}
            variant="ghost"
            className={`rounded-full gap-1.5 px-3 min-w-[80px] h-[36px] justify-center transition-colors duration-300 ease-out relative z-10 ${
              activeTab === "reports" ? "text-blue-600 dark:text-blue-400" : ""
            }`}
            onClick={() => handleTabClick("reports")}
            data-testid="nav-reports"
          >
            <BarChart3 className="h-4 w-4" />
            <span className="text-sm">Reports</span>
          </Button>
        ) : (
          <Button
            ref={(el) => { buttonRefs.current[2] = el; }}
            variant="ghost"
            className={`rounded-full gap-1.5 px-3 min-w-[80px] h-[36px] justify-center transition-colors duration-300 ease-out relative z-10 ${
              activeTab === "calendar" ? "text-blue-600 dark:text-blue-400" : ""
            }`}
            onClick={() => handleTabClick("calendar")}
            data-testid="nav-calendar"
          >
            <Calendar className="h-4 w-4" />
            <span className="text-sm">Calendar</span>
          </Button>
        )}
      </div>
    </div>
  );

  return docked && slot ? createPortal(bar, slot) : bar;
}
