import { useCallback } from "react";
import { api, errorMessage } from "../lib/api";
import { isRecurring } from "../lib/tasks";
import type { TaskOccurrence } from "../lib/taskTypes";
import type { Task } from "../lib/types";
import { useApp } from "./context";

/** Shared task mutations with consistent errors and 8-second undo toasts. */
export function useTaskMutations() {
  const { showToast, refreshTasks, askConfirm, registerUndo } = useApp();

  const deleteWithUndo = useCallback(
    async (tasks: Task[]) => {
      if (tasks.length === 0) return;
      try {
        const removed = await api.deleteTasks(tasks.map((task) => task.id));
        if (removed.length === 0) return;
        const message =
          removed.length === 1
            ? `Deleted "${removed[0]?.title ?? "task"}"`
            : `Deleted ${removed.length} tasks`;
        const undo = async () => {
          await api.restoreTasks(removed);
          await refreshTasks();
          showToast({
            message: removed.length === 1 ? "Task restored" : `${removed.length} tasks restored`,
            kind: "success",
          });
        };
        // Ctrl+Z and the toast's Undo button share the same 8-second window.
        registerUndo(undo);
        showToast({
          message,
          kind: "info",
          actionLabel: "Undo",
          durationMs: 8000,
          onAction: undo,
        });
      } catch (error) {
        showToast({ kind: "error", message: errorMessage(error) });
      }
    },
    [showToast, refreshTasks, registerUndo],
  );

  const confirmAndDelete = useCallback(
    async (tasks: Task[]) => {
      if (tasks.length === 0) return false;
      const confirmed = await askConfirm({
        title: tasks.length === 1 ? "Delete this task?" : `Delete ${tasks.length} tasks?`,
        message:
          tasks.length === 1
            ? `"${tasks[0]?.title ?? ""}" will be removed. You can undo this for a few seconds afterwards.`
            : `The selected tasks will be removed. You can undo this for a few seconds afterwards.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!confirmed) return false;
      await deleteWithUndo(tasks);
      return true;
    },
    [askConfirm, deleteWithUndo],
  );

  const toggleOccurrence = useCallback(
    async (occurrence: TaskOccurrence) => {
      try {
        const recurring = isRecurring(occurrence.task);
        await api.toggleTaskCompletion(
          occurrence.task.id,
          recurring ? occurrence.date : null,
          !occurrence.done,
        );
        return true;
      } catch (error) {
        showToast({ kind: "error", message: errorMessage(error) });
        await refreshTasks();
        return false;
      }
    },
    [showToast, refreshTasks],
  );

  return { deleteWithUndo, confirmAndDelete, toggleOccurrence };
}
