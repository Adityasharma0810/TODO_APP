import { useMemo, useState, type FormEvent } from "react";
import { FlameIcon, Icon } from "../components/icons";
import { Ring } from "../components/ui";
import { useAnalytics } from "../hooks/useAnalytics";
import { api, errorMessage } from "../lib/api";
import { parseQuickAdd } from "../lib/quickAdd";
import { shortDate, weekdayOf, WEEKDAY_SHORT } from "../lib/dates";
import { isCompletedOn, isRecurring, occursOn, sortedTasks } from "../lib/tasks";
import type { TaskOccurrence } from "../lib/taskTypes";
import { useApp } from "../state/context";
import { useTaskMutations } from "../state/useTaskMutations";

function buildWidgetToday(tasks: ReturnType<typeof useApp>["tasks"], today: string): TaskOccurrence[] {
  const items: TaskOccurrence[] = [];
  for (const task of sortedTasks(tasks)) {
    if (isRecurring(task)) {
      if (occursOn(task.recurrence, today)) {
        items.push({ task, date: today, done: isCompletedOn(task, today), recurring: true });
      }
    } else if (task.dueDate === today) {
      items.push({ task, date: today, done: task.completedAt !== null, recurring: false });
    }
  }
  // Open tasks first, completed sink to the bottom while keeping manual order inside each part.
  return [...items.filter((item) => !item.done), ...items.filter((item) => item.done)];
}

export function WidgetApp() {
  const { bootstrap, bootstrapLoading, settings, tasks, today, showToast, applySettings } = useApp();
  const { toggleOccurrence } = useTaskMutations();
  const { report } = useAnalytics(null, null);
  const [quickText, setQuickText] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const items = useMemo(() => buildWidgetToday(tasks, today), [tasks, today]);
  const doneCount = items.filter((item) => item.done).length;
  const scheduled = items.length;
  const progress = scheduled > 0 ? doneCount / scheduled : null;
  const streak = report?.streak.currentStreak ?? 0;
  const dateLabel = `${WEEKDAY_SHORT[weekdayOf(today)] ?? ""}, ${shortDate(today)}`;

  const hideWidget = async () => {
    try {
      await api.setWidgetVisible(false);
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  const openMain = async () => {
    try {
      await api.showMainWindow();
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    }
  };

  const quickAdd = async (event: FormEvent) => {
    event.preventDefault();
    const raw = quickText.trim();
    if (!raw || quickBusy) return;
    const parsed = parseQuickAdd(raw, today);
    if (!parsed.input.title) {
      setQuickError("Add a title first.");
      return;
    }
    // Quick-added widget tasks are due today unless a date/recurrence was typed.
    if (parsed.input.recurrence.kind === "none" && !parsed.input.dueDate) {
      parsed.input.dueDate = today;
    }
    // The quick-add parser always sets today as the date; keep that for the widget.
    parsed.input.dueDate = parsed.input.dueDate ?? today;
    setQuickBusy(true);
    setQuickError(null);
    try {
      await api.createTask(parsed.input);
      setQuickText("");
    } catch (error) {
      const message = errorMessage(error);
      setQuickError(message);
    } finally {
      setQuickBusy(false);
    }
  };

  if (bootstrapLoading) {
    return (
      <div className="widget-shell">
        <div className="widget-bootstrap">
          <span className="spinner" />
        </div>
      </div>
    );
  }

  if (bootstrap?.status !== "ready" || !settings) {
    return (
      <div className="widget-shell">
        <div className="widget-bootstrap">
          <div>
            <div style={{ fontWeight: 650, marginBottom: 4 }}>Set up the tracker first</div>
            <div style={{ color: "var(--text-muted)" }}>
              Open Daily Consistency Tracker from the tray to choose your data folder.
            </div>
            <button type="button" onClick={() => void hideWidget()}>
              Hide widget
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (settings.widget.mini) {
    return (
      <div className="widget-mini">
        <div className="widget-mini-card" data-tauri-drag-region title="Drag to move the widget">
          <div className="widget-mini-flame">
            <FlameIcon size={19} />
          </div>
          <div className="widget-mini-info">
            <div className="widget-mini-streak">
              {streak} day{streak === 1 ? "" : "s"}
            </div>
            <div className="widget-mini-sub">
              {scheduled > 0 ? `${doneCount}/${scheduled} today` : "Nothing due today"}
            </div>
          </div>
          <div className="widget-mini-ring" aria-hidden="true">
            <svg width="30" height="30" viewBox="0 0 30 30">
              <circle cx="15" cy="15" r="12" fill="none" stroke="var(--border)" strokeWidth="3" />
              <circle
                cx="15"
                cy="15"
                r="12"
                fill="none"
                stroke={progress !== null && progress >= 1 ? "var(--success)" : "var(--accent)"}
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={2 * Math.PI * 12}
                strokeDashoffset={2 * Math.PI * 12 * (1 - (progress ?? 0))}
              />
            </svg>
            <span>{progress === null ? "—" : `${Math.round(progress * 100)}`}</span>
          </div>
          <button
            type="button"
            className="widget-mini-expand"
            aria-label="Expand widget"
            title="Expand widget"
            onClick={() => void api.setWidgetMini(false)}
          >
            <Icon name="expand" size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="widget-shell">
      <div className="widget-card">
        <div className="widget-header" data-tauri-drag-region>
          <span className="widget-grip" data-tauri-drag-region>
            <Icon name="grip" size={14} strokeWidth={2.4} />
          </span>
          <span className="widget-title" data-tauri-drag-region>
            Today
          </span>
          <div className="widget-header-actions">
            <button
              type="button"
              className={`widget-icon-btn ${settings.widget.pinned ? "active" : ""}`}
              aria-label={settings.widget.pinned ? "Unpin widget" : "Pin widget on top"}
              aria-pressed={settings.widget.pinned}
              title={settings.widget.pinned ? "Pinned on top (click to unpin)" : "Pin on top"}
              onClick={() => void applySettings({ widgetPinned: !settings.widget.pinned })}
            >
              <Icon name="pin" size={14} />
            </button>
            <button
              type="button"
              className="widget-icon-btn"
              aria-label="Switch to mini widget"
              title="Mini mode (160×80)"
              onClick={() => void api.setWidgetMini(true)}
            >
              <Icon name="minimize" size={14} />
            </button>
            <button
              type="button"
              className="widget-icon-btn"
              aria-label="Open main window"
              title="Open Daily Consistency Tracker"
              onClick={() => void openMain()}
            >
              <Icon name="expand" size={14} />
            </button>
            <button
              type="button"
              className="widget-icon-btn"
              aria-label="Hide widget"
              title="Hide widget (keeps running in tray)"
              onClick={() => void hideWidget()}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        </div>

        <div className="widget-body">
          <div className="widget-summary">
            <div className="widget-streak">
              <div className={`widget-flame ${streak === 0 ? "dim" : ""}`}>
                <FlameIcon size={19} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="widget-streak-num">
                  {streak} day{streak === 1 ? "" : "s"}
                </div>
                <div className="widget-streak-label">streak</div>
              </div>
            </div>
            <Ring
              value={progress}
              size={50}
              stroke={5.5}
              valueText={progress === null ? "—" : `${Math.round(progress * 100)}%`}
              complete={scheduled > 0 && doneCount >= scheduled}
              className="widget-ring"
            />
          </div>
          <div className="widget-date">
            {dateLabel} · {scheduled > 0 ? `${doneCount} of ${scheduled} done` : "Nothing scheduled"}
          </div>

          {items.length === 0 ? (
            <div className="widget-empty">
              Nothing due today.
              <br />
              Add a task below or type “every day”.
            </div>
          ) : (
            <div className="widget-list">
              {items.map((occ) => (
                <div key={`${occ.task.id}|${occ.date}`} className={`widget-task ${occ.done ? "done" : ""}`}>
                  <input
                    type="checkbox"
                    className={`check priority-${occ.task.priority}`}
                    checked={occ.done}
                    onChange={() => void toggleOccurrence(occ)}
                    aria-label={occ.done ? `Mark ${occ.task.title} as not done` : `Mark ${occ.task.title} as done`}
                  />
                  <button
                    type="button"
                    className="widget-task-title"
                    title={occ.task.title}
                    onClick={() => void toggleOccurrence(occ)}
                  >
                    {occ.task.title}
                  </button>
                  {occ.recurring ? (
                    <span className="widget-task-meta" title="Habit">
                      <Icon name="repeat" size={11} strokeWidth={2.4} />
                    </span>
                  ) : occ.task.dueTime ? (
                    <span className="widget-task-meta">{occ.task.dueTime}</span>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          {quickError ? (
            <div className="widget-error" role="alert">
              {quickError}
            </div>
          ) : null}
        </div>

        <form className="widget-quick-add" onSubmit={quickAdd}>
          <input
            type="text"
            value={quickText}
            onChange={(event) => {
              setQuickText(event.target.value);
              if (quickError) setQuickError(null);
            }}
            placeholder="Quick add for today…"
            aria-label="Quick add a task for today"
            maxLength={200}
          />
          <button type="submit" disabled={!quickText.trim() || quickBusy} aria-label="Add task" title="Add task">
            <Icon name="plus" size={16} strokeWidth={2.4} />
          </button>
        </form>
      </div>
    </div>
  );
}
