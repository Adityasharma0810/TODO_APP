import { createContext, useContext } from "react";
import type { BootstrapState, Settings, SettingsPatch, Task } from "../lib/types";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ToastOptions {
  message: string;
  kind?: "info" | "success" | "error";
  actionLabel?: string;
  durationMs?: number;
}

export interface ToastState extends ToastOptions {
  id: number;
  onAction?: () => void | Promise<void>;
}

export interface ConfirmState {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

export interface AppContextValue {
  bootstrap: BootstrapState | null;
  bootstrapLoading: boolean;
  settings: Settings | null;
  tasks: Task[];
  tasksLoading: boolean;
  tasksError: string | null;
  today: string;
  refreshBootstrap: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshTasks: () => Promise<void>;
  /** Updates settings through the backend; returns the saved settings or null on failure. */
  applySettings: (patch: SettingsPatch) => Promise<Settings | null>;
  showToast: (options: ToastOptions & { onAction?: () => void | Promise<void> }) => void;
  toast: ToastState | null;
  dismissToast: () => void;
  runToastAction: () => Promise<void>;
  /** Registers an undoable action for the 8-second Ctrl+Z window. */
  registerUndo: (fn: () => void | Promise<void>) => void;
  /** Runs the pending undo action if it is still within its 8-second window. */
  undoLast: () => Promise<boolean>;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  confirmState: ConfirmState | null;
  resolveConfirm: (value: boolean) => void;
  /** Optional hook used by pages to trigger a full task reload after destructive operations. */
  setToday: (value: string) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) {
    throw new Error("useApp must be used inside <AppProvider>");
  }
  return value;
}
