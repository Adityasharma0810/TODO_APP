import type { Task } from "./types";

/** A task as it appears in a list on a particular local date. For recurring habits the
 * date is the occurrence date; for one-off tasks it is the due date (or "" when undated). */
export interface TaskOccurrence {
  task: Task;
  date: string;
  done: boolean;
  recurring: boolean;
}
