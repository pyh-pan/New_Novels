import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import type { SessionMe } from "@new-novels/contracts";
import { ApiClientError, createNewNovelsClient, type NewNovelsClient } from "@new-novels/sdk";
import { formatApiError } from "../lib/labels";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

export type SessionStatus = "loading" | "ready" | "unauthenticated" | "error";

interface AppContextValue {
  client: NewNovelsClient;
  session: SessionMe | null;
  sessionStatus: SessionStatus;
  sessionError: string | null;
  refreshSession: () => Promise<void>;
  toasts: ToastItem[];
  pushToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id: string) => void;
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

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback((message: string, kind: ToastKind = "info") => {
    const id = `toast-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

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
      dismissToast
    }),
    [client, session, sessionStatus, sessionError, refreshSession, toasts, pushToast, dismissToast]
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
