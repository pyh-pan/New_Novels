import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/library.css";
import "./styles/workspace.css";
import "./styles/accusation.css";
import "./styles/studio.css";

function getRouterBasename(): string {
  if (typeof document === "undefined") return "/";
  const baseHref = document.querySelector("base")?.getAttribute("href") ?? "/";
  return baseHref.replace(/\/+$/, "") || "/";
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <BrowserRouter basename={getRouterBasename()}>
        <App />
      </BrowserRouter>
    </StrictMode>
  );
}
