import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import { QuickAddBar } from "../components/QuickAddBar";
import { TaskEditor } from "../components/TaskEditor";
import { TaskRow } from "../components/TaskRow";
import { EmptyState, Modal } from "../components/ui";
import { Icon } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { addDays, datesBetween, humanDate } from "../lib/dates";
import {
  categoriesOf,
  isCompletedOn,
  isRecurring,
  missedOccurrences,
  occursOn,
  sortedTasks,
} from "../lib/tasks";
import type { TaskOccurrence } from "../lib/taskTypes";
import type { Priority, Task } from "../lib/types";
import { useApp } from "../state/context";
import { useTaskMutations } from "../state/useTaskMutations";

export type ListViewKind = "today" | "upcoming" | "overdue" | "all" | "completed" | "category";

interface TaskGroup {
  key: string;
  label: string;
  hint?: string;
  tone?: "overdue";
  items: TaskOccurrence[];
  reorderable: boolean;
}

const UPCOMING_DAYS = 7;
const MISSED_LOOKBACK_DAYS = 14;
const HABIT_HISTORY_DAYS = 14;

function occurrenceKey(occ: TaskOccurrence): string {
  return `${occ.task.id}|${occ.date}`;
}

function oneOffOccurrence(task: Task): TaskOccurrence {
  return {
    task,
    date: task.dueDate ?? "",
    done: task.completedAt !== null,
    recurring: false,
  };
}

/* ---------- Builders for each view ---------- */

function buildToday(tasks: Task[], today: string): TaskGroup[] {
  const items: TaskOccurrence[] = [];
  for (const task of sortedTasks(tasks)) {
    if (isRecurring(task)) {
      if (occursOn(task.recurrence, today)) {
        items.push({
          task,
          date: today,
          done: isCompletedOn(task, today),
          recurring: true,
        });
      }
    } else if (task.dueDate === today) {
      items.push(oneOffOccurrence(task));
    }
  }
  return items.length > 0
    ? [{ key: "today", label: "Scheduled for today", items, reorderable: true }]
    : [];
}

function buildUpcoming(tasks: Task[], today: string): TaskGroup[] {
  const groups: TaskGroup[] = [];
  const days = datesBetween(addDays(today, 1), addDays(today, UPCOMING_DAYS));
  for (const date of days) {
    const items: TaskOccurrence[] = [];
    for (const task of sortedTasks(tasks)) {
      if (isRecurring(task)) {
        if (occursOn(task.recurrence, date)) {
          items.push({
            task,
            date,
            done: isCompletedOn(task, date),
            recurring: true,
          });
        }
      } else if (task.dueDate === date) {
        items.push({
          task,
          date,
          done: task.completedAt !== null,
          recurring: false,
        });
      }
    }
    if (items.length > 0) {
      groups.push({
        key: date,
        label: humanDate(date, today),
        hint: date,
        items,
        reorderable: false,
      });
    }
  }
  return groups;
}

function buildOverdue(tasks: Task[], today: string): TaskGroup[] {
  const overdueOneOff: TaskOccurrence[] = [];
  for (const task of sortedTasks(tasks)) {
    if (!isRecurring(task) && task.dueDate && task.dueDate < today && task.completedAt === null) {
      overdueOneOff.push({
        task,
        date: task.dueDate,
        done: false,
        recurring: false,
      });
    }
  }
  const missed: TaskOccurrence[] = [];
  const from = addDays(today, -MISSED_LOOKBACK_DAYS);
  const to = addDays(today, -1);
  for (const task of sortedTasks(tasks)) {
    if (!isRecurring(task)) continue;
    for (const date of missedOccurrences(task, from, to)) {
      missed.push({ task, date, done: false, recurring: true });
    }
  }
  missed.sort((a, b) => b.date.localeCompare(a.date) || a.task.sortOrder - b.task.sortOrder);

  const groups: TaskGroup[] = [];
  if (overdueOneOff.length > 0) {
    groups.push({
      key: "overdue-tasks",
      label: "Overdue tasks",
      items: overdueOneOff,
      tone: "overdue",
      reorderable: false,
    });
  }
  if (missed.length > 0) {
    groups.push({
      key: "missed-habits",
      label: `Missed habit days · last ${MISSED_LOOKBACK_DAYS} days`,
      items: missed.slice(0, 80),
      tone: "overdue",
      reorderable: false,
    });
  }
  return groups;
}

function buildAll(tasks: Task[], today: string): TaskGroup[] {
  const items: TaskOccurrence[] = sortedTasks(tasks).map((task) => {
    if (isRecurring(task)) {
      return { task, date: today, done: isCompletedOn(task, today), recurring: true };
    }
    return oneOffOccurrence(task);
  });
  return items.length > 0 ? [{ key: "all", label: "All tasks", items, reorderable: true }] : [];
}

function buildCategory(tasks: Task[], today: string, category: string): TaskGroup[] {
  const items: TaskOccurrence[] = sortedTasks(tasks)
    .filter((task) => task.category === category)
    .map((task) => {
      if (isRecurring(task)) {
        return { task, date: today, done: isCompletedOn(task, today), recurring: true };
      }
      return oneOffOccurrence(task);
    });
  return items.length > 0
    ? [{ key: `category-${category}`, label: category || "Uncategorised", items, reorderable: true }]
    : [];
}

function buildCompleted(tasks: Task[], today: string): TaskGroup[] {
  const doneOneOff: TaskOccurrence[] = tasks
    .filter((task) => !isRecurring(task) && task.completedAt !== null)
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
    .map((task) => ({
      task,
      date: task.dueDate ?? "",
      done: true,
      recurring: false,
    }));

  const from = addDays(today, -(HABIT_HISTORY_DAYS - 1));
  const checkIns: TaskOccurrence[] = [];
  for (const task of tasks) {
    if (!isRecurring(task)) continue;
    for (const completion of task.completions) {
      if (completion.occurrenceDate >= from && completion.occurrenceDate <= today) {
        checkIns.push({
          task,
          date: completion.occurrenceDate,
          done: true,
          recurring: true,
        });
      }
    }
  }
  checkIns.sort(
    (a, b) => b.date.localeCompare(a.date) || a.task.sortOrder - b.task.sortOrder,
  );

  const groups: TaskGroup[] = [];
  if (doneOneOff.length > 0) {
    groups.push({
      key: "completed-tasks",
      label: "Completed tasks",
      items: doneOneOff,
      reorderable: false,
    });
  }
  if (checkIns.length > 0) {
    groups.push({
      key: "habit-checkins",
      label: `Habit check-ins · last ${HABIT_HISTORY_DAYS} days`,
      items: checkIns,
      reorderable: false,
    });
  }
  return groups;
}

const VIEW_CONFIG: Record<
  Exclude<ListViewKind, "category">,
  { icon: string; emptyTitle: string; emptyText: string; showQuickAdd: boolean; showSearch: boolean }
> = {
  today: {
    icon: "sun",
    emptyTitle: "Nothing scheduled for today",
    emptyText:
      "Add a task above, or open a habit from All to start building a streak. One-off tasks and repeating habits due today appear here.",
    showQuickAdd: true,
    showSearch: false,
  },
  upcoming: {
    icon: "calendar",
    emptyTitle: "The next 7 days are clear",
    emptyText:
      "Nothing is scheduled in the coming week. Add a due date or a repeating habit and it will show up here day by day.",
    showQuickAdd: false,
    showSearch: false,
  },
  overdue: {
    icon: "check-circle",
    emptyTitle: "You're all caught up",
    emptyText:
      "No overdue tasks and no missed habit days in the last two weeks. Keep the momentum going!",
    showQuickAdd: false,
    showSearch: false,
  },
  all: {
    icon: "inbox",
    emptyTitle: "No tasks yet",
    emptyText:
      "Create your first task with the box above. Try typing “Read 20 pages every day #study” to add a habit in one line.",
    showQuickAdd: true,
    showSearch: true,
  },
  completed: {
    icon: "check-circle",
    emptyTitle: "Nothing completed yet",
    emptyText:
      "Completed tasks and habit check-ins from the last two weeks appear here so you can review or undo them.",
    showQuickAdd: false,
    showSearch: true,
  },
};

export function TaskListView({ view, category }: { view: ListViewKind; category?: string }) {
  const { tasks, tasksLoading, tasksError, today, refreshTasks, showToast, askConfirm } = useApp();
  const { deleteWithUndo, confirmAndDelete, toggleOccurrence } = useTaskMutations();

  const [limit, setLimit] = useState(100);
  const [search, setSearch] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<"all" | Priority>("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{
    open: boolean;
    task: Task | null;
    initialDate: string | null;
  }>({ open: false, task: null, initialDate: null });
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");

  const config = view === "category"
    ? {
        icon: "tag",
        emptyTitle: `No tasks in “${category ?? ""}” yet`,
        emptyText: "Add a task to this category with the box above to get started.",
        showQuickAdd: true,
        showSearch: true,
      }
    : VIEW_CONFIG[view];

  // Reset transient state when switching views.
  useEffect(() => {
    setSelectionMode(false);
    setSelected(new Set());
    setDragId(null);
    setOverId(null);
    setSearch("");
    setPriorityFilter("all");
    setCategoryFilter("all");
  }, [view, category]);

  const categories = useMemo(() => categoriesOf(tasks), [tasks]);

  const groups = useMemo<TaskGroup[]>(() => {
    switch (view) {
      case "today":
        return buildToday(tasks, today);
      case "upcoming":
        return buildUpcoming(tasks, today);
      case "overdue":
        return buildOverdue(tasks, today);
      case "all":
        return buildAll(tasks, today);
      case "completed":
        return buildCompleted(tasks, today);
      case "category":
        return buildCategory(tasks, today, category ?? "");
      default:
        return [];
    }
  }, [view, tasks, today, category]);

  const filteredGroups = useMemo<TaskGroup[]>(() => {
    const query = search.trim().toLowerCase();
    return groups
      .map((group) => {
        let items = group.items;
        if (view === "all" && categoryFilter !== "all") {
          items = items.filter((occ) => (occ.task.category || "__none__") === categoryFilter);
        }
        if (priorityFilter !== "all") {
          items = items.filter((occ) => occ.task.priority === priorityFilter);
        }
        if (query) {
          items = items.filter((occ) => {
            const haystack = `${occ.task.title} ${occ.task.notes} ${occ.task.category}`.toLowerCase();
            return haystack.includes(query);
          });
        }
        return { ...group, items };
      })
      .filter((group) => group.items.length > 0);
  }, [groups, search, priorityFilter, categoryFilter, view]);

  const visibleOccurrences = useMemo(
    () => filteredGroups.flatMap((group) => group.items),
    [filteredGroups],
  );
  const visibleByKey = useMemo(() => {
    const map = new Map<string, TaskOccurrence>();
    for (const occ of visibleOccurrences) map.set(occurrenceKey(occ), occ);
    return map;
  }, [visibleOccurrences]);

  const totalCount = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0),
    [groups],
  );
  const hasFilters = search.trim() !== "" || priorityFilter !== "all" || (view === "all" && categoryFilter !== "all");

  // Drop selections that no longer exist after a refresh.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      let changed = false;
      const next = new Set<string>();
      for (const key of current) {
        if (visibleByKey.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [visibleByKey]);

  const toggleSelection = useCallback((key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelected(new Set());
  };

  const selectedOccurrences = useMemo(() => {
    const result: TaskOccurrence[] = [];
    for (const group of filteredGroups) {
      for (const occ of group.items) {
        if (selected.has(occurrenceKey(occ))) result.push(occ);
      }
    }
    return result;
  }, [filteredGroups, selected]);

  const selectAllVisible = () => {
    setSelected(new Set(visibleOccurrences.map(occurrenceKey)));
  };

  const handleToggleDone = async (occ: TaskOccurrence) => {
    const key = occurrenceKey(occ);
    setBusyIds((current) => new Set(current).add(key));
    await toggleOccurrence(occ);
    setBusyIds((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };

  const handleDeleteOne = async (occ: TaskOccurrence) => {
    await confirmAndDelete([occ.task]);
  };

  const bulkComplete = async () => {
    const pending = selectedOccurrences.filter((occ) => !occ.done);
    if (pending.length === 0) {
      showToast({ message: "Everything selected is already done.", kind: "info" });
      return;
    }
    const results = await Promise.allSettled(
      pending.map((occ) =>
        api.toggleTaskCompletion(
          occ.task.id,
          isRecurring(occ.task) ? occ.date : null,
          true,
        ),
      ),
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      const first = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      showToast({
        kind: "error",
        message: `${failed} of ${pending.length} could not be completed: ${errorMessage(first?.reason)}`,
      });
    } else {
      showToast({ message: `Completed ${pending.length} task${pending.length === 1 ? "" : "s"}`, kind: "success" });
    }
    await refreshTasks();
    exitSelectionMode();
  };

  const bulkDelete = async () => {
    if (selectedOccurrences.length === 0) return;
    const uniqueTasks = new Map<string, Task>();
    for (const occ of selectedOccurrences) uniqueTasks.set(occ.task.id, occ.task);
    const confirmed = await askConfirm({
      title: uniqueTasks.size === 1 ? "Delete this task?" : `Delete ${uniqueTasks.size} tasks?`,
      message:
        "The selected tasks and their history will be removed. You can undo this for 8 seconds afterwards.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    await deleteWithUndo([...uniqueTasks.values()]);
    exitSelectionMode();
  };

  const openMove = () => {
    const first = selectedOccurrences[0]?.task.category ?? "";
    setMoveTarget(first);
    setMoveOpen(true);
  };

  const applyMove = async () => {
    const ids = [...new Set(selectedOccurrences.map((occ) => occ.task.id))];
    if (ids.length === 0) return;
    try {
      await api.bulkMoveTasks(ids, moveTarget.trim().slice(0, 60));
      showToast({
        message: `Moved ${ids.length} task${ids.length === 1 ? "" : "s"} to ${moveTarget.trim() ? `#${moveTarget.trim()}` : "No category"}`,
        kind: "success",
      });
      setMoveOpen(false);
      exitSelectionMode();
      await refreshTasks();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  // Drag reorder within a single visible group.
  const handleDragStart = (event: DragEvent<HTMLDivElement>, occ: TaskOccurrence) => {
    const id = occ.task.id;
    setDragId(id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, occ: TaskOccurrence) => {
    if (!dragId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (occ.task.id !== dragId && overId !== occ.task.id) setOverId(occ.task.id);
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>, targetOcc: TaskOccurrence) => {
    event.preventDefault();
    const sourceId = dragId;
    const targetId = targetOcc.task.id;
    setDragId(null);
    setOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const group = filteredGroups.find(
      (g) =>
        g.reorderable &&
        g.items.some((occ) => occ.task.id === targetId) &&
        g.items.some((occ) => occ.task.id === sourceId),
    );
    if (!group) return;
    if (hasFilters) {
      showToast({
        message: "Clear search and filters to reorder tasks.",
        kind: "info",
      });
      return;
    }
    const visibleIds = group.items.map((occ) => occ.task.id);
    const fromIndex = visibleIds.indexOf(sourceId);
    const toIndex = visibleIds.indexOf(targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const nextVisible = [...visibleIds];
    nextVisible.splice(fromIndex, 1);
    nextVisible.splice(toIndex, 0, sourceId);
    // Merge the new visible order into the global order, keeping hidden tasks in place.
    const visibleSet = new Set(nextVisible);
    const globalOrder = sortedTasks(tasks).map((task) => task.id);
    let cursor = 0;
    const merged = globalOrder.map((id) => {
      if (!visibleSet.has(id)) return id;
      const replacement = nextVisible[cursor] ?? id;
      cursor += 1;
      return replacement;
    });
    try {
      await api.reorderTasks(merged);
      await refreshTasks();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  const openCreate = () => {
    setEditor({ open: true, task: null, initialDate: view === "today" ? today : null });
  };
  const openEdit = (occ: TaskOccurrence) => {
    setEditor({ open: true, task: occ.task, initialDate: null });
  };
  const closeEditor = () => setEditor((current) => ({ ...current, open: false }));

  const quickAddPlaceholder =
    view === "category"
      ? `Add a task to #${category ?? ""}…  try "tomorrow !high every day"`
      : view === "all"
        ? "Add a task…  try \"Read 20 pages every day #study\" or \"Pay rent monthly\""
        : undefined;

  // For Today this bar is rendered by TodayPage before the hero/list; keep the list-only toolbar here.
  const showQuickAdd = config.showQuickAdd && view !== "today";
  const showToolbar = config.showSearch || view === "today" || totalCount > 0;

  const selectedCount = selected.size;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {showQuickAdd ? (
        <QuickAddBar
          placeholder={quickAddPlaceholder}
          defaultCategory={view === "category" ? category : undefined}
        />
      ) : null}

      {tasksError ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-icon">
            <Icon name="alert" size={18} />
          </span>
          <div className="banner-content">
            <div className="banner-title">Could not load tasks</div>
            <div>{tasksError}</div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void refreshTasks()}>
            Retry
          </button>
        </div>
      ) : null}

      {showToolbar && totalCount > 0 ? (
        <div className="toolbar">
          {config.showSearch ? (
            <div className="search-box">
              <Icon name="search" size={15} />
              <input
                className="input"
                type="search"
                placeholder="Search tasks…"
                aria-label="Search tasks"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          ) : null}
          <div className="filter-row" role="group" aria-label="Filter by priority">
            {(
              [
                ["all", "All priorities"],
                ["high", "High"],
                ["medium", "Medium"],
                ["low", "Low"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`filter-chip ${priorityFilter === value ? "active" : ""}`}
                aria-pressed={priorityFilter === value}
                onClick={() => setPriorityFilter(value)}
              >
                {value !== "all" ? <span className={`priority-dot priority-${value}`} /> : null}
                {label}
              </button>
            ))}
          </div>
          {view === "all" ? (
            <select
              className="select select-sm"
              style={{ width: "auto", minWidth: 150 }}
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value)}
            >
              <option value="all">All categories</option>
              {categories.map((cat) => (
                <option key={cat.name} value={cat.name}>
                  #{cat.name} ({cat.count})
                </option>
              ))}
              <option value="__none__">Uncategorised</option>
            </select>
          ) : null}
          <span className="spacer" />
          {view !== "category" && selectionMode ? (
            <button type="button" className="btn btn-sm" onClick={exitSelectionMode}>
              Done selecting
            </button>
          ) : visibleOccurrences.length > 0 ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setSelectionMode(true);
                setSelected(new Set());
                setDragId(null);
              }}
            >
              <Icon name="check-circle" size={14} />
              Select
            </button>
          ) : null}
        </div>
      ) : null}

      {selectionMode ? (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <span>
            {selectedCount} selected
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={selectAllVisible}>
            Select all ({visibleOccurrences.length})
          </button>
          {selectedCount > 0 ? (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </button>
          ) : null}
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={selectedCount === 0 || selectedOccurrences.every((occ) => occ.done)}
            onClick={() => void bulkComplete()}
          >
            <Icon name="check" size={14} />
            Complete
          </button>
          <button type="button" className="btn btn-sm" disabled={selectedCount === 0} onClick={openMove}>
            <Icon name="folder" size={14} />
            Move…
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger-soft"
            disabled={selectedCount === 0}
            onClick={() => void bulkDelete()}
          >
            <Icon name="trash" size={14} />
            Delete
          </button>
        </div>
      ) : null}

      {tasksLoading && totalCount === 0 ? (
        <div className="loading-stack" style={{ padding: "40px 0" }}>
          <span className="spinner spinner-lg" />
          <span>Loading tasks…</span>
        </div>
      ) : totalCount === 0 ? (
        <div className="card">
          <EmptyState
            icon={config.icon}
            title={config.emptyTitle}
            text={config.emptyText}
            action={
              view === "today" || view === "all" || view === "category" ? (
                <button type="button" className="btn btn-primary" onClick={openCreate}>
                  <Icon name="plus" size={16} />
                  New task
                </button>
              ) : view === "upcoming" || view === "overdue" ? (
                <button type="button" className="btn" onClick={openCreate}>
                  <Icon name="plus" size={16} />
                  Add a task
                </button>
              ) : undefined
            }
          />
        </div>
      ) : visibleOccurrences.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="search"
            title="No tasks match your filters"
            text="Try a different search term, or clear the priority and category filters."
            action={
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSearch("");
                  setPriorityFilter("all");
                  setCategoryFilter("all");
                }}
              >
                Clear filters
              </button>
            }
          />
        </div>
      ) : (
        <div className="task-groups">
          {filteredGroups.map((group) => {
            const canReorder = group.reorderable && !selectionMode && !hasFilters && group.items.length > 1;
            return (
              <section className="task-group" key={group.key} aria-label={group.label}>
                <div className={`task-group-header ${group.tone === "overdue" ? "overdue" : ""}`}>
                  <span>{group.label}</span>
                  <span className="count">
                    {group.items.length} {group.items.length === 1 ? "task" : "tasks"}
                  </span>
                </div>
                <div className="task-list">
                  {group.items.slice(0,limit).map((occ) => {
                    const key = occurrenceKey(occ);
                    return (
                      <TaskRow
                        key={key}
                        occurrence={occ}
                        today={today}
                        selected={selected.has(key)}
                        selectable={selectionMode}
                        reorderable={canReorder}
                        showDate={view === "upcoming" || view === "overdue" || (view === "completed" && occ.recurring)}
                        busy={busyIds.has(key)}
                        dragging={dragId === occ.task.id}
                        dragOver={overId === occ.task.id}
                        onToggleDone={() => void handleToggleDone(occ)}
                        onEdit={() => openEdit(occ)}
                        onDelete={() => void handleDeleteOne(occ)}
                        onToggleSelect={() => toggleSelection(key)}
                        onDragStart={(event) => handleDragStart(event, occ)}
                        onDragOver={(event) => handleDragOver(event, occ)}
                        onDrop={(event) => void handleDrop(event, occ)}
                        onDragEnd={() => {
                          setDragId(null);
                          setOverId(null);
                        }}
                      />
                    );
                  })}
                </div>
                {group.items.length>limit && <button className="btn" onClick={()=>setLimit(limit+100)}>Show more ({group.items.length-limit} remaining)</button>}
              </section>
            );
          })}
        </div>
      )}

      <TaskEditor
        open={editor.open}
        task={editor.task}
        initialDate={editor.initialDate}
        initialCategory={view === "category" ? category : undefined}
        onClose={closeEditor}
      />

      <Modal
        open={moveOpen}
        title={`Move ${selectedCount} task${selectedCount === 1 ? "" : "s"} to a category`}
        onClose={() => setMoveOpen(false)}
        size="sm"
        closeOnBackdrop
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setMoveOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void applyMove()}>
              Move
            </button>
          </>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="move-category">
            Category
          </label>
          <input
            id="move-category"
            className="input"
            list="move-category-options"
            value={moveTarget}
            maxLength={60}
            placeholder="Leave empty for no category"
            onChange={(event) => setMoveTarget(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void applyMove();
              }
            }}
          />
          <datalist id="move-category-options">
            {categories.map((cat) => (
              <option key={cat.name} value={cat.name} />
            ))}
          </datalist>
          <span className="field-hint">
            All selected tasks will be moved to this category. Existing categories are suggested as you
            type.
          </span>
        </div>
      </Modal>
    </div>
  );
}
