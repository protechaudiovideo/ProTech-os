import { useEffect, useRef, useCallback, useMemo } from "react";
import { useLocation } from "wouter";

interface SwipeBackOptions {
  enabled?: boolean;
  edgeWidth?: number;
  minSwipeDistance?: number;
  onBack?: () => void;
  onSwipeAtRoot?: () => void;
  isAtRoot?: boolean;
}

function isMobileSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS/.test(ua);
}

export function useSwipeBack(options: SwipeBackOptions = {}) {
  const {
    enabled = true,
    edgeWidth = 30,
    minSwipeDistance = 80,
    onBack,
    onSwipeAtRoot,
    isAtRoot = false,
  } = options;

  const [, navigate] = useLocation();
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const isEdgeSwipe = useRef(false);
  const isNavigating = useRef(false);

  const shouldUseCustomGesture = useMemo(() => {
    if (isAtRoot && onSwipeAtRoot) {
      return true;
    }
    return !isMobileSafari();
  }, [isAtRoot, onSwipeAtRoot]);

  const stableOnBack = useCallback(() => {
    if (isNavigating.current) return;
    isNavigating.current = true;
    
    if (isAtRoot && onSwipeAtRoot) {
      onSwipeAtRoot();
    } else if (onBack) {
      onBack();
    } else {
      window.history.back();
    }
    
    setTimeout(() => {
      isNavigating.current = false;
    }, 300);
  }, [onBack, onSwipeAtRoot, isAtRoot]);

  useEffect(() => {
    if (!enabled || !shouldUseCustomGesture) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (isNavigating.current) return;
      
      const touch = e.touches[0];
      // On phones the left edge opens the shell's side panel (D-51, shell/AppsPanel.tsx): no swipe back there.
      if (touch.clientX <= edgeWidth && !document.documentElement.hasAttribute("data-edge-panel")) {
        touchStartX.current = touch.clientX;
        touchStartY.current = touch.clientY;
        isEdgeSwipe.current = true;
      } else {
        isEdgeSwipe.current = false;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isEdgeSwipe.current || touchStartX.current === null) return;
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (isNavigating.current) {
        touchStartX.current = null;
        touchStartY.current = null;
        isEdgeSwipe.current = false;
        return;
      }
      
      if (!isEdgeSwipe.current || touchStartX.current === null || touchStartY.current === null) {
        touchStartX.current = null;
        touchStartY.current = null;
        isEdgeSwipe.current = false;
        return;
      }

      const touch = e.changedTouches[0];
      const deltaX = touch.clientX - touchStartX.current;
      const deltaY = Math.abs(touch.clientY - touchStartY.current);

      touchStartX.current = null;
      touchStartY.current = null;
      isEdgeSwipe.current = false;

      if (deltaX > minSwipeDistance && deltaX > deltaY * 2) {
        stableOnBack();
      }
    };

    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchmove", handleTouchMove, { passive: true });
    document.addEventListener("touchend", handleTouchEnd, { passive: true });

    return () => {
      document.removeEventListener("touchstart", handleTouchStart);
      document.removeEventListener("touchmove", handleTouchMove);
      document.removeEventListener("touchend", handleTouchEnd);
    };
  }, [enabled, edgeWidth, minSwipeDistance, stableOnBack, navigate, shouldUseCustomGesture]);
}
