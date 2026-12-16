import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import type { SessionMe } from "@new-novels/contracts";
import { ApiClientError, createNewNovelsClient, type NewNovelsClient } from "@new-novels/sdk";
import { formatApiError } from "../lib/labels";
import {
  applyThemeToDocument,
  readThemePref,
  writeThemePref,
  type ReaderTheme
} from "../lib/prefs";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
}

export interface PushToastOptions {
  action?: ToastAction;
  durationMs?: number;
}

export type SessionStatus = "loading" | "ready" | "unauthenticated" | "error";

interface ToastTimerEntry {
  timerId: number | null;
  remainingMs: number;
  startedAt: number;
}

export interface AppContextValue {
  client: NewNovelsClient;
  session: SessionMe | null;
  sessionStatus: SessionStatus;
  sessionError: string | null;
  refreshSession: () => Promise<void>;
  toasts: ToastItem[];
  pushToast: (message: string, kind?: ToastKind, options?: PushToastOptions) => string;
  dismissToast: (id: string) => void;
  pauseToast: (id: string) => void;
  resumeToast: (id: string) => void;
  theme: ReaderTheme;
  setTheme: (theme: ReaderTheme) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

interface AppProviderProps {
  client?: NewNovelsClient;
  children: ReactNode;
}

export function AppProvider({ client: injectedClient, children }: AppProviderProps) {
  const client = useMemo(() => injectedClient ?? createNewNovelsClient(), [injectedClient]);
  const [session, setSession] = useState<SessionMe | null>(null);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>("loading");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [theme, setThemeState] = useState<ReaderTheme>(() => readThemePref());

  const toastTimersRef = useRef<Map<string, ToastTimerEntry>>(new Map());

  const clearToastTimer = useCallback((id: string) => {
    const entry = toastTimersRef.current.get(id);
    if (entry && entry.timerId !== null) {
      window.clearTimeout(entry.timerId);
    }
    toastTimersRef.current.delete(id);
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      clearToastTimer(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    },
    [clearToastTimer]
  );

  const scheduleToastDismiss = useCallback(
    (id: string, durationMs: number) => {
      const existing = toastTimersRef.current.get(id);
      if (existing && existing.timerId !== null) {
        window.clearTimeout(existing.timerId);
      }
      const timerId = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, {
        timerId,
        remainingMs: durationMs,
        startedAt: Date.now()
      });
    },
    []
  );

  const pauseToast = useCallback((id: string) => {
    const entry = toastTimersRef.current.get(id);
    if (!entry || entry.timerId === null) return;
    window.clearTimeout(entry.timerId);
    const elapsed = Date.now() - entry.startedAt;
    entry.timerId = null;
    entry.remainingMs = Math.max(800, entry.remainingMs - elapsed);
  }, []);

  const resumeToast = useCallback(
    (id: string) => {
      const entry = toastTimersRef.current.get(id);
      if (!entry || entry.timerId !== null) return;
      scheduleToastDismiss(id, entry.remainingMs);
    },
    [scheduleToastDismiss]
  );

  const pushToast = useCallback(
    (message: string, kind: ToastKind = "info", options?: PushToastOptions): string => {
      const id = `toast-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const durationMs = options?.durationMs ?? (options?.action ? 6500 : 4500);
      const nextItem: ToastItem = options?.action
        ? { id, kind, message, action: options.action }
        : { id, kind, message };

      setToasts((prev) => {
        const kept = prev.slice(-3);
        const evicted = prev.slice(0, Math.max(0, prev.length - 3));
        for (const item of evicted) {
          clearToastTimer(item.id);
        }
        return [...kept, nextItem];
      });
      scheduleToastDismiss(id, durationMs);
      return id;
    },
    [clearToastTimer, scheduleToastDismiss]
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const entry of timers.values()) {
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
        }
      }
      timers.clear();
    };
  }, []);

  const setTheme = useCallback((next: ReaderTheme) => {
    setThemeState(next);
    writeThemePref(next);
    applyThemeToDocument(next);
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const refreshSession = useCallback(async () => {
    setSessionStatus("loading");
    setSessionError(null);
    try {
      const res = await client.getSessionMe();
      setSession(res.data);
      setSessionStatus("ready");
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.status === 401 || err.code === "UNAUTHENTICATED" || err.code === "TOKEN_EXPIRED")
      ) {
        setSession(null);
        setSessionStatus("unauthenticated");
        setSessionError("会话已过期，请刷新页面重新登录");
        return;
      }
      setSession(null);
      setSessionStatus("error");
      setSessionError(formatApiError(err, "无法获取当前身份状态，请检查服务连接"));
    }
  }, [client]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const value = useMemo<AppContextValue>(
    () => ({
      client,
      session,
      sessionStatus,
      sessionError,
      refreshSession,
      toasts,
      pushToast,
      dismissToast,
      pauseToast,
      resumeToast,
      theme,
      setTheme
    }),
    [
      client,
      session,
      sessionStatus,
      sessionError,
      refreshSession,
      toasts,
      pushToast,
      dismissToast,
      pauseToast,
      resumeToast,
      theme,
      setTheme
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useAppContext must be used inside AppProvider");
  }
  return ctx;
}

export function useOptionalAppContext(): AppContextValue | null {
  return useContext(AppContext);
}
