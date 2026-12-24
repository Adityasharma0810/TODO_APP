import { useMemo, useRef, useState, type FormEvent } from "react";
import { Jarvis } from "./Jarvis";
import { BlackCat, type CatActions } from "./BlackCat";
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
  const cat = useRef<CatActions>(null);
  const toggleTask = async (item: TaskOccurrence) => {
    const saved = await toggleOccurrence(item);
    if (saved && !item.done) cat.current?.celebrate();
  };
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
    if (settings.widget.jarvis) {
      return settings.widget.visible ? <Jarvis mini done={doneCount} total={scheduled} /> : null;
    }
    if (settings.widget.cat) {
      return (
        <div className="cat-mini" data-tauri-drag-region>
          {settings.widget.visible && <BlackCat ref={cat} />}
          <div className="cat-badge" data-tauri-drag-region title="Drag to move">
            <span aria-label={doneCount + " of " + scheduled + " tasks completed today"}>
              {scheduled === 0 ? "None due" : scheduled > 99 ? Math.round(doneCount * 100 / scheduled) + "%" : doneCount + "/" + scheduled}
            </span>
            <button type="button" className="widget-mini-expand" aria-label="Expand widget"
              title="Show tasks" onClick={() => void api.setWidgetMini(false)}>
              <Icon name="expand" size={13} />
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="widget-mini">
        <div className={settings.widget.transparent ? "widget-mini-card translucent" : "widget-mini-card"} data-tauri-drag-region title="Drag to move the widget">
          <div className="widget-mini-flame" aria-hidden="true">
            <FlameIcon size={17} />
            {progress !== null && (
              <svg className="mini-progress" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="16" pathLength="100" fill="none"
                  stroke={progress >= 1 ? "var(--success)" : "var(--accent)"}
                  strokeWidth="3" strokeLinecap="round"
                  strokeDasharray={progress * 100 + " 100"} />
              </svg>
            )}
          </div>
          <div className="widget-mini-info">
            <div className="widget-mini-streak">
              {streak} {streak > 999 ? "d" : streak === 1 ? "day" : "days"}
            </div>
            <div className="widget-mini-sub" aria-label={doneCount + " of " + scheduled + " tasks completed today"}>
              {scheduled === 0 ? "None due" : scheduled > 99 ? Math.round(doneCount * 100 / scheduled) + "% done" : doneCount + "/" + scheduled + " done"}
            </div>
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
    <div className={settings.widget.cat ? "widget-shell cat-mode" : settings.widget.jarvis ? "widget-shell jarvis-mode" : "widget-shell"}>
      {settings.widget.cat && settings.widget.visible && <BlackCat ref={cat} />}
      <div className={settings.widget.transparent ? "widget-card translucent" : "widget-card"}>
        <div className="widget-header" data-tauri-drag-region>
          <span className="widget-grip" data-tauri-drag-region>
            <Icon name="grip" size={14} strokeWidth={2.4} />
          </span>
          <span className="widget-title" data-tauri-drag-region>
            {settings.widget.jarvis ? "JARVIS" : "Today"}
          </span>
          <div className="widget-header-actions">
            <button
              type="button"
              className={settings.widget.jarvis ? "widget-icon-btn active" : "widget-icon-btn"}
              aria-label="JARVIS companion"
              aria-pressed={settings.widget.jarvis}
              title={settings.widget.jarvis ? "Switch to classic widget" : "Switch to JARVIS"}
              onClick={() => void applySettings({ widgetJarvis: !settings.widget.jarvis })}
            >
              <Icon name="orbit" size={16} />
            </button>
            <button
              type="button"
              className={settings.widget.cat ? "widget-icon-btn active" : "widget-icon-btn"}
              aria-label="Black cat companion"
              aria-pressed={settings.widget.cat}
              title={settings.widget.cat ? "Switch to classic widget" : "Switch to black cat"}
              onClick={() => void applySettings({ widgetCat: !settings.widget.cat })}
            >
              <Icon name="paw" size={16} />
            </button>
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
          {settings.widget.jarvis ? (
            settings.widget.visible && <Jarvis done={doneCount} total={scheduled} />
          ) : settings.widget.cat ? (
            <div className="cat-summary">
              <span><FlameIcon size={15} />{streak} day{streak === 1 ? "" : "s"}</span>
              <div className="cat-progress" aria-hidden="true">
                <div style={{ width: (progress ?? 0) * 100 + "%" }} />
              </div>
              <span>{scheduled ? `${doneCount}/${scheduled} done` : "None due"}</span>
            </div>
          ) : (
            <>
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
                  size={52}
                  stroke={4}
                  valueText={progress === null ? "—" : `${Math.round(progress * 100)}%`}
                  complete={scheduled > 0 && doneCount >= scheduled}
                  className="widget-ring"
                />
              </div>
              <div className="widget-date">
                {dateLabel} · {scheduled > 0 ? `${doneCount} of ${scheduled} done` : "Nothing scheduled"}
              </div>
            </>
          )}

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
                    onChange={() => void toggleTask(occ)}
                    aria-label={occ.done ? `Mark ${occ.task.title} as not done` : `Mark ${occ.task.title} as done`}
                  />
                  <button
                    type="button"
                    className="widget-task-title"
                    title={occ.task.title}
                    onClick={() => void toggleTask(occ)}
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
