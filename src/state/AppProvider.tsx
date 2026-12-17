import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage } from "../lib/api";
import { msUntilNextMidnight, todayISO } from "../lib/dates";
import type { BootstrapState, Settings, SettingsPatch, Task } from "../lib/types";
import {
  AppContext,
  type AppContextValue,
  type ConfirmOptions,
  type ConfirmState,
  type ToastOptions,
  type ToastState,
} from "./context";

function resolveTheme(theme: Settings["theme"] | undefined): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "system") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null);
  const [bootstrapLoading, setBootstrapLoading] = useState(true);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [today, setToday] = useState<string>(() => todayISO());
  const [toast, setToast] = useState<ToastState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const toastIdRef = useRef(0);
  const toastActionRef = useRef<(() => void | Promise<void>) | undefined>(undefined);
  const pendingUndoRef = useRef<{ fn: () => void | Promise<void>; expiresAt: number } | null>(null);
  const taskRequestRef = useRef(0);
  const readyRef = useRef(false);

  const registerUndo = useCallback((fn: () => void | Promise<void>) => {
    pendingUndoRef.current = { fn, expiresAt: Date.now() + 8000 };
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      const state = await api.getBootstrapState();
      readyRef.current = state.status === "ready";
      setBootstrap(state);
    } catch (error) {
      setBootstrap(null);
      console.error("Could not read bootstrap state", error);
    } finally {
      setBootstrapLoading(false);
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const value = await api.getSettings();
      setSettings(value);
    } catch (error) {
      console.error("Could not load settings", error);
    }
  }, []);

  const refreshTasks = useCallback(async () => {
    if (!readyRef.current) return;
    const requestId = taskRequestRef.current + 1;
    taskRequestRef.current = requestId;
    setTasksLoading(true);
    try {
      const list = await api.listTasks();
      if (taskRequestRef.current === requestId) {
        setTasks(list);
        setTasksError(null);
      }
    } catch (error) {
      if (taskRequestRef.current === requestId) {
        setTasksError(errorMessage(error));
      }
    } finally {
      if (taskRequestRef.current === requestId) {
        setTasksLoading(false);
      }
    }
  }, []);

  const dismissToast = useCallback(() => {
    setToast(null);
    toastActionRef.current = undefined;
  }, []);

  const showToast = useCallback((options: ToastOptions & { onAction?: () => void | Promise<void> }) => {
    toastIdRef.current += 1;
    toastActionRef.current = options.onAction;
    const id = toastIdRef.current;
    const duration = options.durationMs ?? (options.onAction ? 8000 : 4200);
    setToast({ ...options, id, durationMs: duration });
  }, []);

  const runToastAction = useCallback(async () => {
    const action = toastActionRef.current;
    if (action && pendingUndoRef.current?.fn === action) {
      pendingUndoRef.current = null;
    }
    dismissToast();
    if (action) {
      try {
        await action();
      } catch (error) {
        showToast({ kind: "error", message: errorMessage(error) });
      }
    }
  }, [dismissToast, showToast]);

  const undoLast = useCallback(async () => {
    const pending = pendingUndoRef.current;
    pendingUndoRef.current = null;
    if (!pending || Date.now() > pending.expiresAt) return false;
    dismissToast();
    try {
      await pending.fn();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
    return true;
  }, [dismissToast, showToast]);

  const askConfirm = useCallback((options: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({
        options,
        resolve: (value: boolean) => {
          setConfirmState(null);
          resolve(value);
        },
      });
    });
  }, []);

  const resolveConfirm = useCallback((value: boolean) => {
    setConfirmState((current) => {
      if (current) current.resolve(value);
      return null;
    });
  }, []);

  const applySettings = useCallback(
    async (patch: SettingsPatch): Promise<Settings | null> => {
      try {
        const saved = await api.updateSettings(patch);
        setSettings(saved);
        return saved;
      } catch (error) {
        showToast({ kind: "error", message: errorMessage(error) });
        return null;
      }
    },
    [showToast],
  );

  // Initial bootstrap.
  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  // When the app becomes ready, load settings and tasks.
  useEffect(() => {
    if (bootstrap?.status !== "ready") return;
    readyRef.current = true;
    void refreshSettings();
    void refreshTasks();
  }, [bootstrap, refreshSettings, refreshTasks]);

  // Backend events keep the main window and widget in sync in real time.
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = async () => {
      const unlistenTasks = await listen("tasks-changed", () => {
        void refreshTasks();
      });
      if (disposed) {
        unlistenTasks();
        return;
      }
      unlisteners.push(unlistenTasks);
      const unlistenSettings = await listen<Settings>("settings-changed", (event) => {
        if (event.payload && typeof event.payload === "object") {
          setSettings(event.payload);
        } else {
          void refreshSettings();
        }
      });
      if (disposed) {
        unlistenSettings();
        return;
      }
      unlisteners.push(unlistenSettings);
    };
    void register().catch((error) => console.error("Could not register event listeners", error));
    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [refreshSettings, refreshTasks]);

  // Local midnight rollover keeps "today" accurate in long-running windows.
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setToday(todayISO());
        void refreshTasks();
        schedule();
      }, msUntilNextMidnight());
    };
    schedule();
    let day = todayISO();
    const check = () => {
      const next = todayISO();
      if (next !== day) {
        day = next;
        setToday(next);
        void refreshTasks();
      }
    };
    const watch = window.setInterval(check, 30000);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(watch);
      window.removeEventListener("focus", check);
      window.clearTimeout(timer);
    };
  }, [refreshTasks]);

  // Theme application (light default, optional dark, or follow system).
  useEffect(() => {
    const theme = settings?.theme ?? "light";
    const apply = () => {
      const resolved = resolveTheme(theme);
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    apply();
    if (theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings?.theme]);

  // Toast auto-dismiss.
  useEffect(() => {
    if (!toast) return;
    const id = toast.id;
    const duration = toast.durationMs ?? 4200;
    const timer = window.setTimeout(() => {
      setToast((current) => (current && current.id === id ? null : current));
    }, duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const value = useMemo<AppContextValue>(
    () => ({
      bootstrap,
      bootstrapLoading,
      settings,
      tasks,
      tasksLoading,
      tasksError,
      today,
      refreshBootstrap,
      refreshSettings,
      refreshTasks,
      applySettings,
      showToast,
      toast,
      dismissToast,
      runToastAction,
      registerUndo,
      undoLast,
      askConfirm,
      confirmState,
      resolveConfirm,
      setToday,
    }),
    [
      bootstrap,
      bootstrapLoading,
      settings,
      tasks,
      tasksLoading,
      tasksError,
      today,
      refreshBootstrap,
      refreshSettings,
      refreshTasks,
      applySettings,
      showToast,
      toast,
      dismissToast,
      runToastAction,
      registerUndo,
      undoLast,
      askConfirm,
      confirmState,
      resolveConfirm,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
