import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import "@/styles/globals.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

// Dev builds only: expose stores for automated end-to-end checks (stripped from production).
if (import.meta.env.DEV) {
  void import("@/dev/debugHandle").then((m) => m.installDebugHandle());
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
