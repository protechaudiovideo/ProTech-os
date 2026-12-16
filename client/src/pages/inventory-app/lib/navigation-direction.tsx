import { createContext, useContext, useRef, ReactNode, useMemo } from "react";
import { useLocation } from "wouter";

type Direction = "forward" | "back" | "none";

interface NavigationDirectionContextType {
  direction: Direction;
}

const NavigationDirectionContext = createContext<NavigationDirectionContextType>({ direction: "none" });

// Normalize path by removing query strings and hash
function normalizePath(path: string): string {
  return path.split("?")[0].split("#")[0];
}

// Get the depth of a path (number of segments)
function getPathDepth(path: string): number {
  const normalized = normalizePath(path);
  if (normalized === "/" || normalized === "") return 0;
  const segments = normalized.split("/").filter(Boolean);
  return segments.length;
}

// Get the first segment of a path (root section)
function getPathRoot(path: string): string {
  const normalized = normalizePath(path);
  const segments = normalized.split("/").filter(Boolean);
  return segments[0] || "search";
}

// Bottom nav tab order (left to right) - used for same-level navigation
const TAB_ORDER = ["search", "inventory", "low-stock", "logs", "settings"];

function getTabIndex(path: string): number {
  const normalized = normalizePath(path);
  if (normalized === "/" || normalized === "") return 0; // search
  const root = getPathRoot(normalized);
  
  // Treat /location/* paths as part of the inventory section
  if (root === "location") {
    return TAB_ORDER.indexOf("inventory");
  }
  
  const index = TAB_ORDER.indexOf(root);
  return index >= 0 ? index : -1;
}

function calculateDirection(
  prevLocation: string,
  currentLocation: string,
  historyStack: string[]
): { direction: Direction; newStack: string[] } {
  if (prevLocation === currentLocation) {
    return { direction: "none", newStack: historyStack };
  }

  const normalizedPrev = normalizePath(prevLocation);
  const normalizedCurrent = normalizePath(currentLocation);
  
  const prevDepth = getPathDepth(normalizedPrev);
  const currentDepth = getPathDepth(normalizedCurrent);
  const prevRoot = getPathRoot(normalizedPrev);
  const currentRoot = getPathRoot(normalizedCurrent);
  
  const newStack = [...historyStack];
  const secondToLast = newStack.length >= 2 ? normalizePath(newStack[newStack.length - 2]) : null;

  let direction: Direction = "forward";

  // FIRST: Check for location -> inventory transition (always back)
  if (prevRoot === "location" && currentRoot === "inventory") {
    direction = "back";
    // Pop all location entries from the stack
    while (newStack.length > 1 && getPathRoot(newStack[newStack.length - 1]) === "location") {
      newStack.pop();
    }
    const currentTop = newStack.length > 0 ? normalizePath(newStack[newStack.length - 1]) : null;
    if (currentTop !== normalizedCurrent) {
      newStack.push(currentLocation);
    }
  }
  // Check if this is a "back" navigation by matching history
  else if (secondToLast && normalizedCurrent === secondToLast) {
    direction = "back";
    newStack.pop();
  } 
  // Going deeper
  else if (currentDepth > prevDepth) {
    direction = "forward";
    newStack.push(currentLocation);
  } 
  // Going shallower
  else if (currentDepth < prevDepth) {
    direction = "back";
    while (newStack.length > 1) {
      const top = normalizePath(newStack[newStack.length - 1]);
      if (top === normalizedCurrent) break;
      newStack.pop();
    }
    const currentTop = newStack.length > 0 ? normalizePath(newStack[newStack.length - 1]) : null;
    if (currentTop !== normalizedCurrent) {
      newStack.push(currentLocation);
    }
  } 
  // Same depth - use tab order
  else {
    const prevTabIndex = getTabIndex(normalizedPrev);
    const currentTabIndex = getTabIndex(normalizedCurrent);
    
    if (prevTabIndex >= 0 && currentTabIndex >= 0 && prevTabIndex !== currentTabIndex) {
      direction = currentTabIndex > prevTabIndex ? "forward" : "back";
    } else {
      direction = "forward";
    }
    newStack.push(currentLocation);
  }

  // Limit stack size
  if (newStack.length > 50) {
    return { direction, newStack: newStack.slice(-30) };
  }

  return { direction, newStack };
}

export function NavigationDirectionProvider({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const prevLocationRef = useRef<string>(location);
  const historyStackRef = useRef<string[]>([location]);

  // Calculate direction synchronously during render
  const direction = useMemo(() => {
    const prevLocation = prevLocationRef.current;
    
    if (prevLocation === location) {
      return "none" as Direction;
    }

    const result = calculateDirection(prevLocation, location, historyStackRef.current);
    
    // Update refs for next render
    prevLocationRef.current = location;
    historyStackRef.current = result.newStack;
    
    return result.direction;
  }, [location]);

  return (
    <NavigationDirectionContext.Provider value={{ direction }}>
      {children}
    </NavigationDirectionContext.Provider>
  );
}

export function useNavigationDirection() {
  return useContext(NavigationDirectionContext);
}
