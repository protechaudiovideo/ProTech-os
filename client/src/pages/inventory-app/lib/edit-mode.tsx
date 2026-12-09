import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo, startTransition } from "react";
import { useAuth } from "./auth";
import { apiRequest } from "./queryClient";

interface PendingAlert {
  itemId: string;
  itemName: string;
  alertType: "low_stock" | "ordered";
  status?: string;
  locationPath?: string;
}

interface PendingAuditLog {
  itemId: string;
  itemName: string;
  folderId: string;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
}

// Stable context for lock state - rarely changes
interface LockStateContextType {
  isLocked: boolean;
  toggleLock: () => void;
  unlock: () => void;
  lock: () => void;
  resetTimer: () => void;
  lockTimeout: number;
  setLockTimeout: (seconds: number) => void;
  addPendingAlert: (alert: PendingAlert) => void;
  addPendingAuditLog: (log: PendingAuditLog) => void;
}

// Separate context for timer - updates every second
interface TimerContextType {
  timeRemaining: number;
  pendingAlertsCount: number;
  pendingAuditLogsCount: number;
}

// Full context for backward compatibility
interface EditModeContextType extends LockStateContextType, TimerContextType {
  isEditMode: boolean;
  toggleEditMode: () => void;
  enableEditMode: () => void;
  disableEditMode: () => void;
}

const LockStateContext = createContext<LockStateContextType | null>(null);
const TimerContext = createContext<TimerContextType | null>(null);
const EditModeContext = createContext<EditModeContextType | null>(null);

export function EditModeProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [isEditMode, setIsEditMode] = useState(false);
  const [editModeTimeout, setEditModeTimeout] = useState(90);
  const [timeRemaining, setTimeRemaining] = useState(editModeTimeout);
  const [pendingAlertsCount, setPendingAlertsCount] = useState(0);
  const [pendingAuditLogsCount, setPendingAuditLogsCount] = useState(0);
  const pendingAlertsRef = useRef<PendingAlert[]>([]);
  const pendingAuditLogsRef = useRef<Map<string, PendingAuditLog>>(new Map());
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const countdownRef = useRef<NodeJS.Timeout | null>(null);

  const clearTimers = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
  }, []);

  const flushPendingAlerts = useCallback(async () => {
    const alerts = pendingAlertsRef.current;
    if (alerts.length === 0) return;
    
    try {
      await apiRequest("POST", "/api/alerts/flush", { alerts });
      pendingAlertsRef.current = [];
      setPendingAlertsCount(0);
    } catch (error) {
      console.error("Failed to flush pending alerts:", error);
    }
  }, []);

  const flushPendingAuditLogs = useCallback(async () => {
    const logsMap = pendingAuditLogsRef.current;
    if (logsMap.size === 0) return;
    
    const logs = Array.from(logsMap.values());
    
    try {
      await apiRequest("POST", "/api/audit-logs/flush", { logs });
      pendingAuditLogsRef.current = new Map();
      setPendingAuditLogsCount(0);
    } catch (error) {
      console.error("Failed to flush pending audit logs:", error);
    }
  }, []);

  const disableEditMode = useCallback(async () => {
    // Use startTransition to mark this as a non-urgent update
    // This allows button animations to complete before React processes re-renders
    startTransition(() => {
      setIsEditMode(false);
    });
    clearTimers();
    setTimeRemaining(editModeTimeout);
    await Promise.all([flushPendingAlerts(), flushPendingAuditLogs()]);
  }, [clearTimers, editModeTimeout, flushPendingAlerts, flushPendingAuditLogs]);

  const startTimer = useCallback(() => {
    clearTimers();
    setTimeRemaining(editModeTimeout);

    countdownRef.current = setInterval(() => {
      setTimeRemaining((prev) => {
        if (prev <= 1) {
          disableEditMode();
          return editModeTimeout;
        }
        return prev - 1;
      });
    }, 1000);

    timerRef.current = setTimeout(() => {
      disableEditMode();
    }, editModeTimeout * 1000);
  }, [clearTimers, disableEditMode, editModeTimeout]);

  const enableEditMode = useCallback(() => {
    if (user?.role === "viewer") return;
    // Use startTransition to mark this as a non-urgent update
    // This allows button animations to complete before React processes re-renders
    startTransition(() => {
      setIsEditMode(true);
    });
    startTimer();
  }, [user, startTimer]);

  const toggleEditMode = useCallback(() => {
    if (isEditMode) {
      disableEditMode();
    } else {
      enableEditMode();
    }
  }, [isEditMode, enableEditMode, disableEditMode]);

  const resetTimer = useCallback(() => {
    if (isEditMode) {
      startTimer();
    }
  }, [isEditMode, startTimer]);

  const addPendingAlert = useCallback((alert: PendingAlert) => {
    const current = pendingAlertsRef.current;
    const existingIndex = current.findIndex(
      (a) => a.itemId === alert.itemId && a.alertType === alert.alertType
    );
    
    if (existingIndex >= 0) {
      current[existingIndex] = alert;
    } else {
      current.push(alert);
    }
    
    setPendingAlertsCount(current.length);
  }, []);

  const addPendingAuditLog = useCallback((log: PendingAuditLog) => {
    const logsMap = pendingAuditLogsRef.current;
    const existing = logsMap.get(log.itemId);
    
    if (existing) {
      logsMap.set(log.itemId, {
        ...existing,
        itemName: log.itemName,
        afterState: { ...existing.afterState, ...log.afterState },
      });
    } else {
      logsMap.set(log.itemId, log);
    }
    
    setPendingAuditLogsCount(logsMap.size);
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  useEffect(() => {
    if (!user) {
      disableEditMode();
    }
  }, [user, disableEditMode]);

  // Memoize the stable lock state context - only changes when isEditMode changes
  const lockStateValue = useMemo<LockStateContextType>(() => ({
    isLocked: !isEditMode,
    toggleLock: toggleEditMode,
    unlock: enableEditMode,
    lock: disableEditMode,
    resetTimer,
    lockTimeout: editModeTimeout,
    setLockTimeout: setEditModeTimeout,
    addPendingAlert,
    addPendingAuditLog,
  }), [isEditMode, toggleEditMode, enableEditMode, disableEditMode, resetTimer, editModeTimeout, addPendingAlert, addPendingAuditLog]);

  // Timer context - updates every second (only components showing timer should use this)
  const timerValue = useMemo<TimerContextType>(() => ({
    timeRemaining,
    pendingAlertsCount,
    pendingAuditLogsCount,
  }), [timeRemaining, pendingAlertsCount, pendingAuditLogsCount]);

  // Full context for backward compatibility
  const fullValue = useMemo<EditModeContextType>(() => ({
    ...lockStateValue,
    ...timerValue,
    isEditMode,
    toggleEditMode,
    enableEditMode,
    disableEditMode,
    editModeTimeout,
    setEditModeTimeout,
  }), [lockStateValue, timerValue, isEditMode, toggleEditMode, enableEditMode, disableEditMode, editModeTimeout]);

  return (
    <LockStateContext.Provider value={lockStateValue}>
      <TimerContext.Provider value={timerValue}>
        <EditModeContext.Provider value={fullValue}>
          {children}
        </EditModeContext.Provider>
      </TimerContext.Provider>
    </LockStateContext.Provider>
  );
}

export function useEditMode() {
  const context = useContext(EditModeContext);
  if (!context) {
    throw new Error("useEditMode must be used within an EditModeProvider");
  }
  return context;
}

// Use this for components that DON'T need the timer (most components)
// This prevents re-renders every second
export function useLock() {
  const lockState = useContext(LockStateContext);
  if (!lockState) {
    throw new Error("useLock must be used within an EditModeProvider");
  }
  return lockState;
}

// Use this ONLY for components that need to display the countdown timer
export function useLockTimer() {
  const timer = useContext(TimerContext);
  if (!timer) {
    throw new Error("useLockTimer must be used within an EditModeProvider");
  }
  return timer;
}

// Combined hook for components that need both lock state AND timer (e.g., floating nav)
export function useLockWithTimer() {
  const lockState = useLock();
  const timer = useLockTimer();
  return { ...lockState, ...timer };
}
