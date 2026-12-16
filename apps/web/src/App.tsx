import { Navigate, Route, Routes } from "react-router-dom";
import type { NewNovelsClient } from "@new-novels/sdk";
import { ToastStack } from "./components/ToastStack";
import { AppProvider, useAppContext } from "./context/AppContext";
import { AccusationPage } from "./pages/AccusationPage";
import { CaseLibraryPage } from "./pages/CaseLibraryPage";
import { CaseWorkspacePage } from "./pages/CaseWorkspacePage";
import { StudioHomePage } from "./pages/StudioHomePage";
import { StudioWorkbenchPage } from "./pages/StudioWorkbenchPage";

function AppRoutes() {
  const { sessionStatus, sessionError, refreshSession } = useAppContext();

  if (sessionStatus === "loading") {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>New Novels</h1>
          <p>正在验证身份与载入工作台配置…</p>
        </div>
      </div>
    );
  }

  if (sessionStatus === "unauthenticated") {
    return (
      <div className="state-screen">
        <div className="state-card" role="alert">
          <h1>会话已过期，请刷新页面重新登录</h1>
          <p>您的登录状态已失效，刷新页面后将重新完成 SSO 身份校验。</p>
          <div className="state-card-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              刷新页面
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (sessionStatus === "error") {
    return (
      <div className="state-screen">
        <div className="state-card" role="alert">
          <h1>服务连接异常</h1>
          <p>{sessionError ?? "无法连接后端服务，请稍后重试。"}</p>
          <div className="state-card-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void refreshSession()}
            >
              重试连接
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/" element={<CaseLibraryPage />} />
      <Route path="/cases/:caseId" element={<CaseWorkspacePage />} />
      <Route path="/cases/:caseId/accuse" element={<AccusationPage />} />
      <Route path="/studio" element={<StudioHomePage />} />
      <Route path="/studio/cases/:draftId" element={<StudioWorkbenchPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export interface AppProps {
  client?: NewNovelsClient;
}

function AppShell() {
  const { toasts, dismissToast } = useAppContext();
  return (
    <>
      <AppRoutes />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}

export function App({ client }: AppProps) {
  return (
    <AppProvider client={client}>
      <AppShell />
    </AppProvider>
  );
}
