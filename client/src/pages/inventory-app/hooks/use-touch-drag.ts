import { useRef, useCallback, useState, useEffect } from "react";

interface UseTouchDragOptions<T> {
  item: T;
  onDragStart?: (item: T) => void;
  onDragEnd?: () => void;
  onDragOver?: (targetId: string, targetType: string) => void;
  onDrop?: (targetId: string, targetType: string) => void;
  disabled?: boolean;
}

export function useTouchDrag<T>({
  item,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  disabled = false,
}: UseTouchDragOptions<T>) {
  const [isDragging, setIsDragging] = useState(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const dragStartedRef = useRef(false);
  const itemRef = useRef(item);
  const lastTargetIdRef = useRef<string | null>(null);
  const pointerTypeRef = useRef<string | null>(null);
  const elementRef = useRef<HTMLElement | null>(null);
  
  useEffect(() => {
    itemRef.current = item;
  }, [item]);

  // Add native touch event listeners with passive: false for real mobile devices
  useEffect(() => {
    const element = elementRef.current;
    if (!element || disabled) return;

    const preventDefaultTouch = (e: TouchEvent) => {
      if (dragStartedRef.current || startPosRef.current) {
        e.preventDefault();
      }
    };

    // These need to be non-passive to allow preventDefault
    element.addEventListener('touchstart', preventDefaultTouch, { passive: false });
    element.addEventListener('touchmove', preventDefaultTouch, { passive: false });

    return () => {
      element.removeEventListener('touchstart', preventDefaultTouch);
      element.removeEventListener('touchmove', preventDefaultTouch);
    };
  }, [disabled]);

  const findDropTarget = useCallback((x: number, y: number): { id: string; type: string } | null => {
    const elementsAtPoint = document.elementsFromPoint(x, y);
    for (const el of elementsAtPoint) {
      const dropEl = el.closest("[data-drop-target]");
      if (dropEl) {
        const id = dropEl.getAttribute("data-drop-id") || "";
        const type = dropEl.getAttribute("data-drop-type") || "";
        if (id) return { id, type };
      }
    }
    return null;
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      // Only handle touch and pen, let mouse use native HTML5 drag
      if (disabled || e.pointerType === "mouse") return;
      
      e.stopPropagation();
      e.preventDefault();
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      
      pointerTypeRef.current = e.pointerType;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      dragStartedRef.current = false;
      lastTargetIdRef.current = null;
    },
    [disabled]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      // Only handle touch and pen
      if (disabled || e.pointerType === "mouse" || !startPosRef.current) return;

      const deltaX = Math.abs(e.clientX - startPosRef.current.x);
      const deltaY = Math.abs(e.clientY - startPosRef.current.y);
      const moveThreshold = 8;

      if (!dragStartedRef.current && (deltaX > moveThreshold || deltaY > moveThreshold)) {
        dragStartedRef.current = true;
        setIsDragging(true);
        // Disable text selection globally during drag
        document.body.style.userSelect = "none";
        document.body.style.webkitUserSelect = "none";
        onDragStart?.(itemRef.current);
      }

      if (dragStartedRef.current) {
        const target = findDropTarget(e.clientX, e.clientY);
        const newTargetId = target?.id || null;
        
        if (newTargetId !== lastTargetIdRef.current) {
          lastTargetIdRef.current = newTargetId;
          if (target) {
            onDragOver?.(target.id, target.type);
          }
        }
      }
    },
    [disabled, onDragStart, onDragOver, findDropTarget]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      // Only handle touch and pen
      if (disabled || e.pointerType === "mouse") return;
      
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      
      if (dragStartedRef.current) {
        const target = findDropTarget(e.clientX, e.clientY);
        
        if (target) {
          onDrop?.(target.id, target.type);
        }
        
        // Restore text selection
        document.body.style.userSelect = "";
        document.body.style.webkitUserSelect = "";
        
        setIsDragging(false);
        onDragEnd?.();
      }
      
      startPosRef.current = null;
      dragStartedRef.current = false;
      lastTargetIdRef.current = null;
      pointerTypeRef.current = null;
    },
    [disabled, onDragEnd, onDrop, findDropTarget]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent) => {
      // Only handle touch and pen
      if (e.pointerType === "mouse") return;
      
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      
      if (dragStartedRef.current) {
        // Restore text selection
        document.body.style.userSelect = "";
        document.body.style.webkitUserSelect = "";
        
        setIsDragging(false);
        onDragEnd?.();
      }
      
      startPosRef.current = null;
      dragStartedRef.current = false;
      lastTargetIdRef.current = null;
      pointerTypeRef.current = null;
    },
    [onDragEnd]
  );

  // Ref callback to capture the element for native event listeners
  const refCallback = useCallback((node: HTMLElement | null) => {
    elementRef.current = node;
  }, []);

  return {
    isDragging,
    dragHandleProps: {
      ref: refCallback,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerCancel,
      style: { 
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none", // Prevent iOS callout menu
      } as React.CSSProperties,
    },
  };
}
