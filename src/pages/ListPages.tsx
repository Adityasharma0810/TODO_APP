import { useState } from "react";
import { Icon } from "../components/icons";
import { Modal } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { useApp } from "../state/context";
import { TaskListView } from "./TaskListView";

export function UpcomingPage() {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Upcoming</h1>
          <p className="page-subtitle">Everything scheduled over the next 7 days, grouped by day.</p>
        </div>
      </div>
      <TaskListView view="upcoming" />
    </div>
  );
}

export function OverduePage() {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Overdue</h1>
          <p className="page-subtitle">
            Tasks past their due date, plus habit days you missed in the last 14 days. Checking a missed
            habit day gives you credit for that date.
          </p>
        </div>
      </div>
      <TaskListView view="overdue" />
    </div>
  );
}

export function AllTasksPage() {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>All tasks</h1>
          <p className="page-subtitle">
            Every task and habit in one place. Habits show today's check-in; open a task to see its
            schedule.
          </p>
        </div>
      </div>
      <TaskListView view="all" />
    </div>
  );
}

export function CompletedPage() {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Completed</h1>
          <p className="page-subtitle">
            Finished tasks and recent habit check-ins. Untick anything to move it back to active.
          </p>
        </div>
      </div>
      <TaskListView view="completed" />
    </div>
  );
}

export function CategoryPage({ name }: { name: string }) {
  const { tasks, showToast, askConfirm, refreshTasks } = useApp();
  const [renameOpen, setRenameOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  const categoryTasks = tasks.filter((task) => task.category === name);
  const count = categoryTasks.length;

  const openRename = () => {
    setNewName(name);
    setRenameOpen(true);
  };

  const rename = async () => {
    const target = newName.trim().slice(0, 60);
    if (!target) {
      showToast({ kind: "error", message: "Enter a category name." });
      return;
    }
    if (target === name) {
      setRenameOpen(false);
      return;
    }
    setBusy(true);
    try {
      await api.bulkMoveTasks(
        categoryTasks.map((task) => task.id),
        target,
      );
      await refreshTasks();
      showToast({ message: `Renamed #${name} to #${target}`, kind: "success" });
      setRenameOpen(false);
      window.location.hash = `#/category/${encodeURIComponent(target)}`;
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const removeCategory = async () => {
    if (count === 0) return;
    const confirmed = await askConfirm({
      title: `Remove #${name}?`,
      message: `The ${count} task${count === 1 ? "" : "s"} in this category will be kept, but moved to “No category”.`,
      confirmLabel: "Remove category",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.bulkMoveTasks(
        categoryTasks.map((task) => task.id),
        "",
      );
      await refreshTasks();
      showToast({ message: `Removed #${name}. Tasks were kept.`, kind: "success" });
      window.location.hash = "#/all";
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="chip chip-accent" style={{ fontSize: 15, padding: "5px 12px" }}>
              <Icon name="tag" size={14} strokeWidth={2.3} />
              {name}
            </span>
          </h1>
          <p className="page-subtitle">
            {count} task{count === 1 ? "" : "s"} in this category. Habits show today's check-in here.
          </p>
        </div>
        {count > 0 ? (
          <div className="toolbar">
            <button type="button" className="btn btn-sm" onClick={openRename}>
              <Icon name="edit" size={14} />
              Rename
            </button>
            <button type="button" className="btn btn-sm btn-danger-soft" onClick={() => void removeCategory()}>
              <Icon name="trash" size={14} />
              Remove category
            </button>
          </div>
        ) : null}
      </div>
      <TaskListView view="category" category={name} />

      <Modal
        open={renameOpen}
        title="Rename category"
        onClose={() => setRenameOpen(false)}
        size="sm"
        closeOnBackdrop
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setRenameOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || !newName.trim()} onClick={() => void rename()}>
              Rename
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="rename-category">
            New name for #{name}
          </label>
          <input
            id="rename-category"
            className="input"
            value={newName}
            maxLength={60}
            autoFocus
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void rename();
              }
            }}
          />
          <span className="field-hint">
            All {count} task{count === 1 ? "" : "s"} in this category will be moved to the new name. If a
            category with that name already exists, they will be merged.
          </span>
        </div>
      </Modal>
    </div>
  );
}
