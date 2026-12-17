import { Alerts, Boundary } from "./Extras";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import { App } from "./App";
import { AppProvider } from "./state/AppProvider";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root element #root was not found in index.html");
}

createRoot(container).render(
  <StrictMode>
    <Boundary>{(window as Window & {__TAURI_INTERNALS__?:{metadata:{currentWindow:{label:string}}}}).__TAURI_INTERNALS__?.metadata?.currentWindow?.label==="reminders" ? <Alerts/> : <AppProvider>
      <App />
    </AppProvider>}</Boundary>
  </StrictMode>,
);
