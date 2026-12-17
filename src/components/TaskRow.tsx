import type { DragEvent } from "react";
import { formatTime, humanDate, shortDate } from "../lib/dates";
import { describeRecurrence, subtaskProgress } from "../lib/tasks";
import type { TaskOccurrence } from "../lib/taskTypes";
import { Icon } from "./icons";

export interface TaskRowProps {
  occurrence: TaskOccurrence;
  today: string;
  selected?: boolean;
  selectable?: boolean;
  reorderable?: boolean;
  showDate?: boolean;
  busy?: boolean;
  dragging?: boolean;
  dragOver?: boolean;
  onToggleDone: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleSelect?: () => void;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  hideActions?: boolean;
}

export function TaskRow({
  occurrence,
  today,
  selected = false,
  selectable = false,
  reorderable = false,
  showDate = false,
  busy = false,
  dragging = false,
  dragOver = false,
  onToggleDone,
  onEdit,
  onDelete,
  onToggleSelect,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  hideActions = false,
}: TaskRowProps) {
  const { task, date, done, recurring } = occurrence;
  const progress = subtaskProgress(task);
  const hasDueTime = Boolean(task.dueTime) && !recurring;
  const classes = [
    "task-row",
    done ? "done" : "",
    selected ? "selected" : "",
    dragging ? "dragging" : "",
    dragOver ? "drag-over" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const handleMainClick = () => {
    if (selectable) {
      onToggleSelect?.();
    } else {
      onEdit();
    }
  };

  return (
    <div
      className={classes}
      draggable={reorderable && !selectable}
      onDragStart={reorderable && !selectable ? onDragStart : undefined}
      onDragOver={reorderable && !selectable ? onDragOver : undefined}
      onDrop={reorderable && !selectable ? onDrop : undefined}
      onDragEnd={reorderable && !selectable ? onDragEnd : undefined}
      data-task-id={task.id}
    >
      {selectable ? (
        <input
          type="checkbox"
          className="check"
          style={{ marginTop: 1, marginLeft: 4 }}
          checked={selected}
          onChange={() => onToggleSelect?.()}
          aria-label={`Select ${task.title}`}
        />
      ) : reorderable ? (
        <button
          type="button"
          className="task-drag-handle"
          aria-label={`Drag to reorder ${task.title}`}
          title="Drag to reorder"
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <Icon name="grip" size={15} strokeWidth={2.4} />
        </button>
      ) : null}

      <div className="task-check-wrap">
        <input
          type="checkbox"
          className={`check priority-${task.priority}`}
          checked={done}
          disabled={busy}
          onChange={onToggleDone}
          aria-label={done ? `Mark ${task.title} as not done` : `Mark ${task.title} as done`}
        />
      </div>

      <div
        className="task-main"
        role="button"
        tabIndex={0}
        onClick={handleMainClick}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            handleMainClick();
          } else if (event.key === " ") {
            // Space toggles completion for the focused task (or selects it in selection mode).
            event.preventDefault();
            if (selectable) onToggleSelect?.();
            else onToggleDone();
          }
        }}
        aria-label={
          selectable ? `Select ${task.title}` : `Edit ${task.title}. Press Space to toggle completion.`
        }
      >
        <div className="task-title-line">
          <span className={`priority-dot priority-${task.priority} task-priority-dot`} title={`${task.priority} priority`} />
          <span className="task-title">{task.title}</span>
          {recurring ? (
            <span className="chip chip-outline" title={describeRecurrence(task.recurrence)}>
              <Icon name="repeat" size={11} strokeWidth={2.4} />
              {task.recurrence.kind === "daily"
                ? "Daily"
                : task.recurrence.kind === "weekdays"
                  ? "Weekdays"
                  : task.recurrence.kind === "monthly"
                    ? "Monthly"
                    : task.recurrence.kind === "every_n_days"
                      ? `Every ${Math.max(1, task.recurrence.interval)}d`
                      : "Custom"}
            </span>
          ) : null}
        </div>

        <div className="task-meta">
          {task.category ? (
            <span className="chip chip-accent">
              <Icon name="tag" size={10} strokeWidth={2.4} />
              {task.category}
            </span>
          ) : null}
          {showDate && date ? (
            <span className={`chip ${!done && date < today ? "chip-danger" : ""}`}>
              <Icon name="calendar" size={11} strokeWidth={2.3} />
              {humanDate(date, today)}
            </span>
          ) : null}
          {hasDueTime ? (
            <span className="chip">
              <Icon name="clock" size={11} strokeWidth={2.3} />
              {formatTime(task.dueTime)}
            </span>
          ) : null}
          {task.reminderAt && !recurring ? (
            <span className="chip chip-warning" title="Reminder">
              <Icon name="bell" size={11} strokeWidth={2.3} />
              Reminder
            </span>
          ) : null}
          {progress.total > 0 ? (
            <span className="chip subtask-progress" title={`${progress.done} of ${progress.total} subtasks done`}>
              <span className="subtask-bar">
                <span style={{ width: `${(progress.done / progress.total) * 100}%` }} />
              </span>
              {progress.done}/{progress.total}
            </span>
          ) : null}
          {!recurring && task.dueDate && !showDate && task.dueDate !== today ? (
            <span className="chip">{shortDate(task.dueDate)}</span>
          ) : null}
          {task.isSample ? <span className="chip chip-outline">Sample</span> : null}
        </div>

        {task.notes ? <div className="task-notes-preview">{task.notes}</div> : null}
      </div>

      {!hideActions ? (
        <div className="task-actions">
          <button
            type="button"
            className="btn-icon"
            aria-label={`Edit ${task.title}`}
            title="Edit task"
            onClick={(event) => {
              event.stopPropagation();
              onEdit();
            }}
          >
            <Icon name="edit" size={15} />
          </button>
          <button
            type="button"
            className="btn-icon icon-btn-danger"
            aria-label={`Delete ${task.title}`}
            title="Delete task"
            onClick={(event) => {
              event.stopPropagation();
              onDelete();
            }}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
