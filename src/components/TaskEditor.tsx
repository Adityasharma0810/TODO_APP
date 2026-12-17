import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import {
  addDays,
  isoToLocalInput,
  isValidISODate,
  localInputToISO,
  todayISO,
  WEEKDAY_SHORT,
  type ISODate,
} from "../lib/dates";
import { describeRecurrence } from "../lib/tasks";
import type { Priority, RecurrenceKind, SubtaskInput, Task, TaskInput } from "../lib/types";
import { useApp } from "../state/context";
import { useTaskMutations } from "../state/useTaskMutations";
import { Icon } from "./icons";
import { Modal } from "./ui";

const RECURRENCE_OPTIONS: { value: RecurrenceKind; label: string; hint: string }[] = [
  { value: "none", label: "Doesn't repeat", hint: "A one-off task." },
  { value: "daily", label: "Every day", hint: "Builds a daily habit streak." },
  { value: "weekdays", label: "Weekdays (Mon–Fri)", hint: "Repeats Monday to Friday." },
  { value: "days_of_week", label: "Specific days of the week", hint: "Pick the days below." },
  { value: "every_n_days", label: "Every N days", hint: "Repeats on a custom interval." },
  { value: "monthly", label: "Monthly", hint: "Repeats on the same day each month." },
];

interface SubtaskDraft {
  key: string;
  id: string | null;
  title: string;
  completed: boolean;
}

let subtaskKeyCounter = 0;
function nextKey(): string {
  subtaskKeyCounter += 1;
  return `draft-${subtaskKeyCounter}`;
}

export interface TaskEditorProps {
  open: boolean;
  task: Task | null;
  initialDate?: ISODate | null;
  initialCategory?: string;
  onClose: () => void;
}

export function TaskEditor({ open, task, initialDate, initialCategory, onClose }: TaskEditorProps) {
  const { today } = useApp();
  const { confirmAndDelete } = useTaskMutations();

  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [reminder, setReminder] = useState("");
  const [kind, setKind] = useState<RecurrenceKind>("none");
  const [days, setDays] = useState<number[]>([]);
  const [interval, setIntervalValue] = useState(2);
  const [startDate, setStartDate] = useState("");
  const [subtasks, setSubtasks] = useState<SubtaskDraft[]>([]);
  const [newSubtask, setNewSubtask] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);

  // Reset the form whenever the editor opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    setNewSubtask("");
    if (task) {
      const recurring = task.recurrence.kind !== "none";
      setTitle(task.title);
      setNotes(task.notes);
      setCategory(task.category);
      setPriority(task.priority);
      setDueDate(recurring ? "" : (task.dueDate ?? ""));
      setDueTime(task.dueTime ?? "");
      setReminder(task.reminderAt?.startsWith("offset:") ? task.reminderAt : isoToLocalInput(task.reminderAt));
      setKind(task.recurrence.kind);
      setDays([...task.recurrence.days]);
      setIntervalValue(Math.max(1, task.recurrence.interval));
      setStartDate(task.recurrence.startDate ?? today);
      setSubtasks(
        task.subtasks.map((subtask) => ({
          key: nextKey(),
          id: subtask.id,
          title: subtask.title,
          completed: subtask.completed,
        })),
      );
    } else {
      setTitle("");
      setNotes("");
      setCategory(initialCategory ?? "");
      setPriority("medium");
      setDueDate(initialDate === null ? "" : (initialDate ?? today));
      setDueTime("");
      setReminder("");
      setKind("none");
      setDays([new Date(`${today}T12:00:00`).getDay()]);
      setIntervalValue(2);
      setStartDate(today);
      setSubtasks([]);
    }
  }, [open, task, initialDate, initialCategory, today]);

  const recurring = kind !== "none";
  const preview = useMemo(
    () =>
      describeRecurrence({
        kind,
        days,
        interval,
        startDate: recurring ? startDate || null : null,
      }),
    [kind, days, interval, startDate, recurring],
  );

  const toggleDay = (day: number) => {
    setDays((current) =>
      current.includes(day) ? current.filter((d) => d !== day) : [...current, day].sort((a, b) => a - b),
    );
  };

  const addSubtask = () => {
    const value = newSubtask.trim();
    if (!value) return;
    setSubtasks((current) => [...current, { key: nextKey(), id: null, title: value, completed: false }]);
    setNewSubtask("");
  };

  const save = async () => {
    if (saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Give the task a title.");
      titleRef.current?.focus();
      return;
    }
    if (trimmedTitle.length > 200) {
      setError("Keep the title under 200 characters.");
      return;
    }
    if (kind === "days_of_week" && days.length === 0) {
      setError("Pick at least one day of the week for this habit.");
      return;
    }
    if (kind === "every_n_days" && (!Number.isFinite(interval) || interval < 1 || interval > 365)) {
      setError("The repeat interval must be between 1 and 365 days.");
      return;
    }
    if (recurring && startDate && !isValidISODate(startDate)) {
      setError("The start date is not valid.");
      return;
    }
    if (!recurring && dueDate && !isValidISODate(dueDate)) {
      setError("The due date is not valid.");
      return;
    }
    const cleanedSubtasks: SubtaskInput[] = subtasks
      .map((s) => ({ id: s.id, title: s.title.trim(), completed: s.completed }))
      .filter((s) => s.title.length > 0);
    const input: TaskInput = {
      title: trimmedTitle,
      notes: notes.trim(),
      category: category.trim().slice(0, 60),
      priority,
      dueDate: recurring ? null : dueDate || null,
      dueTime: dueTime || null,
      reminderAt: reminder.startsWith("offset:") ? reminder : recurring ? null : localInputToISO(reminder),
      recurrence: {
        kind,
        days: kind === "days_of_week" ? [...days].sort((a, b) => a - b) : [],
        interval: kind === "every_n_days" ? Math.round(interval) : 1,
        startDate: recurring ? startDate || today : null,
      },
      subtasks: cleanedSubtasks,
    };
    setSaving(true);
    setError(null);
    try {
      if (task) {
        await api.updateTask(task.id, input);
      } else {
        await api.createTask(input);
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const removeTask = async () => {
    if (!task) return;
    const deleted = await confirmAndDelete([task]);
    if (deleted) onClose();
  };

  const completeSubtasksHint =
    subtasks.length > 0
      ? `${subtasks.filter((s) => s.completed).length} of ${subtasks.length} subtasks done`
      : null;

  return (
    <Modal
      open={open}
      title={task ? "Edit task" : "New task"}
      onClose={onClose}
      size="lg"
      footer={
        <>
          {task ? (
            <button type="button" className="btn btn-danger-soft" onClick={() => void removeTask()}>
              <Icon name="trash" size={15} />
              Delete
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            {saving ? <span className="spinner" style={{ width: 14, height: 14 }} /> : <Icon name="check" size={16} />}
            {task ? "Save changes" : "Add task"}
          </button>
        </>
      }
    >
      <div className="editor-section">
        <div className="field">
          <label className="field-label" htmlFor="editor-title">
            Title
          </label>
          <input
            id="editor-title"
            ref={titleRef}
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What needs to be done?"
            maxLength={220}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                void save();
              }
            }}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="editor-notes">
            Notes
          </label>
          <textarea
            id="editor-notes"
            className="textarea"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional details, links, or context…"
            rows={2}
            maxLength={4000}
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="editor-category">
              Category
            </label>
            <input
              id="editor-category"
              className="input"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              placeholder="e.g. Study, Health, Work"
              maxLength={60}
              list="editor-category-suggestions"
            />
            <CategorySuggestions />
          </div>
          <div className="field">
            <span className="field-label">Priority</span>
            <div className="segmented" role="group" aria-label="Priority">
              {(["low", "medium", "high"] as Priority[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={priority === value ? "active" : ""}
                  aria-pressed={priority === value}
                  onClick={() => setPriority(value)}
                >
                  {value === "low" ? "Low" : value === "medium" ? "Medium" : "High"}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="editor-section">
        <div className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="editor-due">
              {recurring ? "Start date" : "Due date"}
            </label>
            <div className="editor-inline">
              <input
                id="editor-due"
                type="date"
                className="input"
                value={recurring ? startDate : dueDate}
                onChange={(event) =>
                  recurring ? setStartDate(event.target.value) : setDueDate(event.target.value)
                }
                style={{ flex: "1 1 140px" }}
              />
              {!recurring ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setDueDate(todayISO())}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setDueDate(addDays(todayISO(), 1))}
                  >
                    Tomorrow
                  </button>
                  {dueDate ? (
                    <button
                      type="button"
                      className="btn btn-icon"
                      title="Clear due date"
                      aria-label="Clear due date"
                      onClick={() => setDueDate("")}
                    >
                      <Icon name="x" size={14} />
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="editor-time">
              Time <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>(optional)</span>
            </label>
            <input
              id="editor-time"
              type="time"
              className="input"
              value={dueTime}
              onChange={(event) => setDueTime(event.target.value)}
            />
          </div>
        </div>
        <label className="field">Remind me
          <select className="input" value={reminder.startsWith("offset:") ? reminder : ""} onChange={e=>setReminder(e.target.value)}>
            <option value="">No offset</option>
            {[0,5,15,30,60,1440].map(n=><option key={n} value={"offset:"+n}>{n ? n+" minutes before" : "At due time"}</option>)}
          </select>
          <span className="field-hint">Set a time above. Keep the tracker running or in the tray for alerts.</span>
        </label>
        {!recurring && !reminder.startsWith("offset:") ? (
          <div className="field">
            <label className="field-label" htmlFor="editor-reminder">
              Reminder <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>(optional)</span>
            </label>
            <div className="editor-inline">
              <input
                id="editor-reminder"
                type="datetime-local"
                className="input"
                value={reminder}
                onChange={(event) => setReminder(event.target.value)}
                style={{ flex: "1 1 200px" }}
              />
              {reminder ? (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setReminder("")}
                >
                  Clear
                </button>
              ) : null}
            </div>
            <span className="field-hint">
              Choose a specific alert time instead of a due-time offset.
            </span>
          </div>
        ) : null}
      </div>

      <div className="editor-section">
        <div className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="editor-repeat">
              Repeat
            </label>
            <select
              id="editor-repeat"
              className="select"
              value={kind}
              onChange={(event) => setKind(event.target.value as RecurrenceKind)}
            >
              {RECURRENCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="field-hint">
              {preview ? `${preview}. Each day is tracked separately.` : RECURRENCE_OPTIONS[0]?.hint}
            </span>
          </div>
          {kind === "every_n_days" ? (
            <div className="field">
              <label className="field-label" htmlFor="editor-interval">
                Repeat every
              </label>
              <div className="editor-inline">
                <input
                  id="editor-interval"
                  type="number"
                  className="input"
                  min={1}
                  max={365}
                  value={interval}
                  onChange={(event) => setIntervalValue(Number.parseInt(event.target.value, 10) || 1)}
                  style={{ width: 90 }}
                />
                <span className="field-hint">days (1–365)</span>
              </div>
            </div>
          ) : null}
        </div>
        {kind === "days_of_week" ? (
          <div className="field">
            <span className="field-label">Repeat on</span>
            <div className="day-pills" role="group" aria-label="Days of the week">
              {WEEKDAY_SHORT.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  className={`day-pill ${days.includes(index) ? "active" : ""}`}
                  aria-pressed={days.includes(index)}
                  onClick={() => toggleDay(index)}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="editor-section">
        <div className="field">
          <span className="field-label">
            Subtasks {completeSubtasksHint ? <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>· {completeSubtasksHint}</span> : null}
          </span>
          {subtasks.length > 0 ? (
            <div className="subtask-editor-list">
              {subtasks.map((subtask, index) => (
                <div className="subtask-editor-row" key={subtask.key}>
                  <input
                    type="checkbox"
                    className="check"
                    style={{ width: 18, height: 18, flexBasis: 18, borderRadius: 6 }}
                    checked={subtask.completed}
                    onChange={(event) =>
                      setSubtasks((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, completed: event.target.checked } : item,
                        ),
                      )
                    }
                    aria-label={`Subtask ${subtask.title || index + 1} completed`}
                  />
                  <input
                    className="input"
                    value={subtask.title}
                    placeholder="Subtask"
                    maxLength={200}
                    onChange={(event) =>
                      setSubtasks((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, title: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="btn-icon icon-btn-danger"
                    aria-label="Remove subtask"
                    title="Remove subtask"
                    onClick={() => setSubtasks((current) => current.filter((_, i) => i !== index))}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="editor-inline">
            <input
              className="input"
              value={newSubtask}
              placeholder="Add a step…"
              maxLength={200}
              style={{ flex: "1 1 200px" }}
              onChange={(event) => setNewSubtask(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addSubtask();
                }
              }}
            />
            <button type="button" className="btn btn-sm" onClick={addSubtask} disabled={!newSubtask.trim()}>
              <Icon name="plus" size={14} />
              Add step
            </button>
          </div>
        </div>
      </div>

      {error ? (
        <div className="field-error" role="alert">
          {error}
        </div>
      ) : null}
      {task ? (
        <p className="field-hint">
          Created{" "}
          {new Date(task.createdAt).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
          {task.completions.length > 0
            ? ` · completed ${task.completions.length} time${task.completions.length === 1 ? "" : "s"}`
            : ""}
        </p>
      ) : null}
    </Modal>
  );
}

function CategorySuggestions() {
  const { tasks } = useApp();
  const names = useMemo(() => {
    const set = new Set<string>();
    for (const task of tasks) if (task.category) set.add(task.category);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [tasks]);
  return (
    <datalist id="editor-category-suggestions">
      {names.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}
