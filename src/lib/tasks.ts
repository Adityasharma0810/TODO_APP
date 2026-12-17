import {
  addDays,
  datesBetween,
  diffDays,
  parseISODate,
  shortDate,
  todayISO,
  WEEKDAY_SHORT,
  type ISODate,
} from "./dates";
import type { Recurrence, Task, TaskInput } from "./types";
import type { TaskOccurrence } from "./taskTypes";

export type { TaskOccurrence };

export function isRecurring(task: Task): boolean {
  return task.recurrence.kind !== "none";
}

export function occursOn(rec: Recurrence, date: ISODate): boolean {
  if (rec.kind === "none" || !rec.startDate) return false;
  if (date < rec.startDate) return false;
  switch (rec.kind) {
    case "daily":
      return true;
    case "weekdays": {
      const day = parseISODate(date).getDay();
      return day >= 1 && day <= 5;
    }
    case "days_of_week":
      return rec.days.includes(parseISODate(date).getDay());
    case "every_n_days": {
      const interval = Math.max(1, rec.interval);
      const delta = diffDays(rec.startDate, date);
      return ((delta % interval) + interval) % interval === 0;
    }
    case "monthly": {
      const start = parseISODate(rec.startDate);
      const target = parseISODate(date);
      const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
      return target.getDate() === Math.min(start.getDate(), lastDay);
    }
    default:
      return false;
  }
}

export function describeRecurrence(rec: Recurrence): string {
  switch (rec.kind) {
    case "none":
      return "";
    case "daily":
      return "Every day";
    case "weekdays":
      return "Weekdays (Mon–Fri)";
    case "days_of_week": {
      const names = [...rec.days].sort((a, b) => a - b).map((d) => WEEKDAY_SHORT[d] ?? "?");
      return names.length > 0 ? `Every ${names.join(", ")}` : "Specific days";
    }
    case "every_n_days":
      return rec.interval <= 1 ? "Every day" : `Every ${rec.interval} days`;
    case "monthly": {
      const start = rec.startDate ? parseISODate(rec.startDate) : null;
      return start ? `Monthly on day ${start.getDate()}` : "Monthly";
    }
    default:
      return "";
  }
}

export function isCompletedOn(task: Task, date: ISODate): boolean {
  if (isRecurring(task)) {
    return task.completions.some((c) => c.occurrenceDate === date);
  }
  return task.completedAt !== null;
}

/** The next date on or after `from` on which a recurring task occurs (or null). */
export function nextOccurrence(task: Task, from: ISODate): ISODate | null {
  if (!isRecurring(task)) return null;
  const rec = task.recurrence;
  if (!rec.startDate) return null;
  let cursor = from < rec.startDate ? rec.startDate : from;
  for (let i = 0; i < 800; i += 1) {
    if (occursOn(rec, cursor)) return cursor;
    cursor = addDays(cursor, 1);
  }
  return null;
}

/** All scheduled, not-completed occurrences of a recurring task in [from, to]. */
export function missedOccurrences(task: Task, from: ISODate, to: ISODate): ISODate[] {
  if (!isRecurring(task) || !task.recurrence.startDate) return [];
  const start = task.recurrence.startDate > from ? task.recurrence.startDate : from;
  if (start > to) return [];
  const done = new Set(task.completions.map((c) => c.occurrenceDate));
  return datesBetween(start, to).filter((date) => occursOn(task.recurrence, date) && !done.has(date));
}

export function sortedTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export function categoriesOf(tasks: Task[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    if (!task.category) continue;
    counts.set(task.category, (counts.get(task.category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function subtaskProgress(task: Task): { done: number; total: number } {
  return { done: task.subtasks.filter((s) => s.completed).length, total: task.subtasks.length };
}

export function toTaskInput(task: Task): TaskInput {
  return {
    title: task.title,
    notes: task.notes,
    category: task.category,
    priority: task.priority,
    dueDate: isRecurring(task) ? task.recurrence.startDate : task.dueDate,
    dueTime: task.dueTime,
    reminderAt: task.reminderAt,
    recurrence: {
      kind: task.recurrence.kind,
      days: [...task.recurrence.days],
      interval: task.recurrence.interval,
      startDate: task.recurrence.startDate,
    },
    subtasks: task.subtasks.map((s) => ({ id: s.id, title: s.title, completed: s.completed })),
  };
}

export function emptyInput(today: ISODate = todayISO()): TaskInput {
  return {
    title: "",
    notes: "",
    category: "",
    priority: "medium",
    dueDate: today,
    dueTime: null,
    reminderAt: null,
    recurrence: { kind: "none", days: [], interval: 1, startDate: null },
    subtasks: [],
  };
}

export function isOverdueDate(dueDate: string | null, today: ISODate): boolean {
  return dueDate !== null && dueDate < today;
}

export function previewList(items: TaskOccurrence[], limit = 3): string {
  return items
    .slice(0, limit)
    .map((item) => `${item.task.title} (${shortDate(item.date)})`)
    .join(", ");
}

/** Whether two lists of ids are identical in order. */
export function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
