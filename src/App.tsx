import { useEffect, useMemo } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ConfirmHost, ToastHost } from "./components/Feedback";
import { AppShell } from "./components/AppShell";
import { FlameIcon } from "./components/icons";
import { CorruptScreen, MissingScreen, SetupScreen } from "./pages/BootstrapScreens";
import { useApp } from "./state/context";
import { WidgetApp } from "./widget/WidgetApp";

function detectWidgetWindow(): boolean {
  try {
    if (getCurrentWindow().label === "widget") return true;
  } catch {
    // Not running inside Tauri (e.g. plain browser preview): fall back to the hash.
  }
  return window.location.hash.startsWith("#/widget");
}

function Splash({ label }: { label: string }) {
  return (
    <div className="center-screen">
      <div className="loading-stack">
        <div className="onboard-logo" style={{ marginBottom: 0 }}>
          <FlameIcon size={28} />
        </div>
        <span className="spinner spinner-lg" />
        <span>{label}</span>
      </div>
    </div>
  );
}

function FatalScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="center-screen">
      <div className="onboard-card" style={{ width: "min(460px, 100%)" }}>
        <h1 style={{ fontSize: 21 }}>Something went wrong at startup</h1>
        <p className="onboard-lead" style={{ marginBottom: 16, wordBreak: "break-word" }}>
          {message}
        </p>
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

function MainApp() {
  const { bootstrap, bootstrapLoading, refreshBootstrap } = useApp();

  if (bootstrapLoading) {
    return <Splash label="Opening Daily Consistency Tracker…" />;
  }
  if (!bootstrap) {
    return (
      <FatalScreen
        message="The app could not read its startup state. This may be a temporary problem."
        onRetry={() => void refreshBootstrap()}
      />
    );
  }
  switch (bootstrap.status) {
    case "setup":
      return <SetupScreen defaultRoot={bootstrap.defaultRoot} />;
    case "missing":
      return (
        <MissingScreen
          configuredRoot={bootstrap.configuredRoot}
          source={bootstrap.source}
          reason={bootstrap.reason}
          defaultRoot={bootstrap.defaultRoot}
        />
      );
    case "corrupt":
      return (
        <CorruptScreen
          dataRoot={bootstrap.dataRoot}
          detail={bootstrap.detail}
          backups={bootstrap.backups}
        />
      );
    case "ready":
      return <AppShell />;
    default:
      return (
        <FatalScreen
          message="Unrecognised startup state."
          onRetry={() => void refreshBootstrap()}
        />
      );
  }
}

export function App() {
  const isWidget = useMemo(detectWidgetWindow, []);

  useEffect(() => {
    if (isWidget) {
      document.documentElement.classList.add("widget-root");
    } else {
      document.documentElement.classList.remove("widget-root");
    }
  }, [isWidget]);

  return (
    <>
      {isWidget ? <WidgetApp /> : <MainApp />}
      <ToastHost />
      <ConfirmHost />
    </>
  );
}
