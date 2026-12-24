import { invoke } from "@tauri-apps/api/core";
import type {
  AnalyticsReport,
  BackupInfo,
  BootstrapState,
  DeleteOldResult,
  ExportResult,
  ImportResult,
  InitResult,
  RelocateResult,
  RemoveSampleResult,
  RestoreResult,
  RetryResult,
  SampleResult,
  Settings,
  SettingsPatch,
  Task,
  TaskInput,
} from "./types";

/** Turns unknown invoke errors into a readable message. Rust errors serialize as strings. */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return "Something went wrong. Please try again.";
}

export const api = {
  // Bootstrap / recovery
  getBootstrapState: () => invoke<BootstrapState>("get_bootstrap_state"),
  initializeDataFolder: (path: string | null, useDefault: boolean) =>
    invoke<InitResult>("initialize_data_folder", { path, useDefault }),
  retryDataRoot: () => invoke<RetryResult>("retry_data_root"),
  recoverFromBackup: (name: string) => invoke<void>("recover_from_backup", { name }),
  resetCorruptDatabase: () => invoke<void>("reset_corrupt_database"),
  changeDataFolder: (newPath: string) => invoke<RelocateResult>("change_data_folder", { newPath }),
  deleteOldDataFolder: () => invoke<DeleteOldResult>("delete_old_data_folder"),
  keepOldFolder: () => invoke<Settings>("keep_old_folder"),
  clearMigrationNotice: () => invoke<Settings>("clear_migration_notice"),
  revealFolder: (kind: "data" | "exports" | "backups" | "logs") =>
    invoke<void>("reveal_folder", { kind }),

  // Tasks
  listTasks: () => invoke<Task[]>("list_tasks"),
  createTask: (input: TaskInput) => invoke<Task>("create_task", { input }),
  updateTask: (id: string, input: TaskInput) => invoke<Task>("update_task", { id, input }),
  deleteTasks: (ids: string[]) => invoke<Task[]>("delete_tasks", { ids }),
  restoreTasks: (tasks: Task[]) => invoke<void>("restore_tasks", { tasks }),
  toggleTaskCompletion: (taskId: string, occurrenceDate: string | null, completed: boolean) =>
    invoke<Task>("toggle_task_completion", { taskId, occurrenceDate, completed }),
  reorderTasks: (ids: string[]) => invoke<void>("reorder_tasks", { ids }),
  bulkMoveTasks: (ids: string[], category: string) =>
    invoke<void>("bulk_move_tasks", { ids, category }),
  toggleSubtask: (taskId: string, subtaskId: string, completed: boolean) =>
    invoke<Task>("toggle_subtask", { taskId, subtaskId, completed }),

  // Analytics
  getAnalytics: (from: string | null, to: string | null) =>
    invoke<AnalyticsReport>("get_analytics", { from, to }),

  // Settings
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (patch: SettingsPatch) => invoke<Settings>("update_settings", { patch }),
  localDate: () => invoke<string>("local_date"),

  // Backups, import/export, sample data
  listBackups: () => invoke<BackupInfo[]>("list_backups"),
  backupNow: () => invoke<BackupInfo>("backup_now"),
  restoreBackup: (name: string) => invoke<RestoreResult>("restore_backup", { name }),
  exportTasks: (format: "json" | "csv", destination?: string | null) =>
    invoke<ExportResult>("export_tasks", { format, destination: destination ?? null }),
  importTasks: (path: string) => invoke<ImportResult>("import_tasks", { path }),
  loadSampleData: () => invoke<SampleResult>("load_sample_data"),
  removeSampleData: () => invoke<RemoveSampleResult>("remove_sample_data"),
  sampleStatus: () => invoke<number>("sample_status"),

  // Widget
  jarvisStatus: () => invoke<void>("jarvis_status"),
  jarvisListen: () => invoke<number>("jarvis_listen"),
  setWidgetVisible: (visible: boolean) => invoke<Settings>("set_widget_visible", { visible }),
  setWidgetMini: (mini: boolean) => invoke<Settings>("set_widget_mini", { mini }),
  showMainWindow: () => invoke<void>("show_main_window"),
};
