import { addDays, isValidISODate, todayISO, type ISODate } from "./dates";
import type { Priority, Recurrence, TaskInput } from "./types";

export interface QuickAddResult {
  input: TaskInput;
  hints: string[];
}

const WEEKDAY_LOOKUP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const PRIORITY_LOOKUP: Record<string, Priority> = {
  "!high": "high",
  "!h": "high",
  "!1": "high",
  "!urgent": "high",
  "!medium": "medium",
  "!med": "medium",
  "!m": "medium",
  "!2": "medium",
  "!low": "low",
  "!l": "low",
  "!3": "low",
};

/**
 * Parses quick-add text such as:
 *   "Read 20 pages every day #study !low"
 *   "Submit essay tomorrow !high #study"
 *   "Gym every mon,wed,fri"
 *   "Water plants every 3 days"
 *   "Pay rent every month #personal"
 *   "Dentist 2026-12-20"
 * Unrecognised text stays in the title.
 */
export function parseQuickAdd(raw: string, today: ISODate = todayISO()): QuickAddResult {
  const hints: string[] = [];
  let text = ` ${raw.trim()} `;
  let priority: Priority = "medium";
  let category = "";
  let dueDate: ISODate = today;
  let dueTime: string | null = null;
  const recurrence: Recurrence = { kind: "none", days: [], interval: 1, startDate: null };

  // Time like "at 17:00" or "at 9:30am"
  const timeMatch = text.match(/\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s)/i);
  if (timeMatch) {
    let hour = Number.parseInt(timeMatch[1] ?? "0", 10);
    const minute = Number.parseInt(timeMatch[2] ?? "0", 10);
    const meridiem = (timeMatch[3] ?? "").toLowerCase();
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      dueTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      text = text.replace(timeMatch[0], " ");
      hints.push(`at ${dueTime}`);
    }
  }

  // Recurrence phrases (checked before single-word date words).
  const spokenDays = text.match(/\s+every\s+((?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)[a-z]*(?:\s*(?:,|and|&)\s*(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)[a-z]*)*)(?=\s)/i);
  const everyNDays = text.match(/\s+every\s+(\d{1,3})\s+days?(?=\s)/i);
  const everyDay = text.match(/\s+every\s+day(?=\s)/i);
  const everyWeekday = text.match(/\s+every\s+weekday(?=\s)/i);
  const everyWeek = text.match(/\s+every\s+week(?=\s)/i);
  const everyMonth = text.match(/\s+every\s+month(?=\s)/i);
  const everyMonday = text.match(/\s+every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=\s)/i);

  if (everyNDays) {
    const interval = Math.min(365, Math.max(1, Number.parseInt(everyNDays[1] ?? "1", 10)));
    recurrence.kind = interval === 1 ? "daily" : "every_n_days";
    recurrence.interval = interval;
    text = text.replace(everyNDays[0], " ");
    hints.push(interval === 1 ? "every day" : `every ${interval} days`);
  } else if (everyDay) {
    recurrence.kind = "daily";
    text = text.replace(everyDay[0], " ");
    hints.push("every day");
  } else if (everyWeekday) {
    recurrence.kind = "weekdays";
    text = text.replace(everyWeekday[0], " ");
    hints.push("weekdays");
  } else if (everyWeek) {
    recurrence.kind = "days_of_week";
    recurrence.days = [new Date(`${today}T12:00:00`).getDay()];
    text = text.replace(everyWeek[0], " ");
    hints.push("every week");
  } else if (everyMonth) {
    recurrence.kind = "monthly";
    text = text.replace(everyMonth[0], " ");
    hints.push("every month");
  } else if (everyMonday) {
    const day = WEEKDAY_LOOKUP[(everyMonday[1] ?? "").toLowerCase()];
    if (day !== undefined) {
      recurrence.kind = "days_of_week";
      recurrence.days = [day];
      text = text.replace(everyMonday[0], " ");
      hints.push(`every ${(everyMonday[1] ?? "").toLowerCase()}`);
    }
  } else if (spokenDays) {
    const names = (spokenDays[1] ?? "").split(/[\s,&]+|and/i).filter(Boolean);
    const days = new Set<number>();
    let valid = true;
    for (const name of names) {
      const day = WEEKDAY_LOOKUP[name.toLowerCase()];
      if (day === undefined) {
        valid = false;
        break;
      }
      days.add(day);
    }
    if (valid && days.size > 0) {
      recurrence.kind = "days_of_week";
      recurrence.days = [...days].sort((a, b) => a - b);
      text = text.replace(spokenDays[0], " ");
      hints.push(`every ${names.join(", ").toLowerCase()}`);
    }
  }
  if (recurrence.kind !== "none") {
    recurrence.startDate = today;
  }

  // Single-word dates: today / tomorrow / yesterday / YYYY-MM-DD
  const dateWord = text.match(/\s+(today|tomorrow|yesterday)(?=\s)/i);
  if (dateWord) {
    const word = (dateWord[1] ?? "").toLowerCase();
    if (word === "today") dueDate = today;
    else if (word === "tomorrow") dueDate = addDays(today, 1);
    else dueDate = addDays(today, -1);
    text = text.replace(dateWord[0], " ");
    hints.push(word);
  }
  const isoWord = text.match(/\s+(\d{4}-\d{2}-\d{2})(?=\s)/);
  if (isoWord) {
    const candidate = isoWord[1] ?? "";
    if (isValidISODate(candidate)) {
      dueDate = candidate;
      text = text.replace(isoWord[0], " ");
      hints.push(candidate);
    }
  }

  // Priority tokens: !high, !med, !low, !1..!3
  const priorityPattern = /\s+!(high|h|urgent|medium|med|m|low|l|1|2|3)(?=\s)/gi;
  text = text.replace(priorityPattern, (match) => {
    const key = match.trim().toLowerCase();
    const value = PRIORITY_LOOKUP[key];
    if (value) {
      priority = value;
      hints.push(key);
      return " ";
    }
    return match;
  });

  // Category tokens: #study, #deep-work. Keep letters, numbers, dash, underscore, slash.
  const categoryPattern = /\s+#([\p{L}\p{N}_\-/]+)/gu;
  text = text.replace(categoryPattern, (_match, name: string) => {
    category = name.slice(0, 60);
    hints.push(`#${category}`);
    return " ";
  });

  const title = text.replace(/\s+/g, " ").trim();
  const input: TaskInput = {
    title,
    notes: "",
    category,
    priority,
    dueDate: recurrence.kind === "none" ? dueDate : null,
    dueTime,
    reminderAt: null,
    recurrence,
    subtasks: [],
  };
  return { input, hints };
}

/** Text shown under the quick-add box as live feedback. */
export function quickAddHints(raw: string, today: ISODate = todayISO()): string[] {
  if (!raw.trim()) return [];
  return parseQuickAdd(raw, today).hints;
}
