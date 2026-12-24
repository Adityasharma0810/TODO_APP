export type Priority = "low" | "medium" | "high";

export type RecurrenceKind =
  | "none"
  | "daily"
  | "weekdays"
  | "days_of_week"
  | "every_n_days"
  | "monthly";

export interface Recurrence {
  kind: RecurrenceKind;
  days: number[];
  interval: number;
  startDate: string | null;
}

export interface Subtask {
  id: string;
  title: string;
  completed: boolean;
  sortOrder: number;
}

export interface Completion {
  occurrenceDate: string;
  completedAt: string;
}

export interface Task {
  id: string;
  title: string;
  notes: string;
  category: string;
  priority: Priority;
  dueDate: string | null;
  dueTime: string | null;
  reminderAt: string | null;
  recurrence: Recurrence;
  subtasks: Subtask[];
  sortOrder: number;
  createdAt: string;
  completedAt: string | null;
  isSample: boolean;
  completions: Completion[];
}

export interface SubtaskInput {
  id?: string | null;
  title: string;
  completed: boolean;
}

export interface TaskInput {
  title: string;
  notes: string;
  category: string;
  priority: Priority;
  dueDate: string | null;
  dueTime: string | null;
  reminderAt: string | null;
  recurrence: Recurrence;
  subtasks: SubtaskInput[];
}

export interface WidgetSettings {
  visible: boolean;
  pinned: boolean;
  mini: boolean;
  cat: boolean;
  jarvis: boolean;
  voice: boolean;
  inactivity: boolean;
  skipTaskbar: boolean;
  transparent: boolean;
  snapCorner: string | null;
  x: number | null;
  y: number | null;
  width: number;
  height: number;
}

export interface WindowSettings {
  width: number;
  height: number;
  x: number | null;
  y: number | null;
}

export interface Settings {
  toastSeconds: number;
  theme: "light" | "dark" | "system";
  sidebarCollapsed: boolean;
  closeToTray: boolean;
  streakThreshold: number;
  zeroTaskDayBreaks: boolean;
  freezeDaysPerMonth: number;
  widget: WidgetSettings;
  window: WindowSettings;
  pendingOldFolder?: string | null;
  migrationNotice?: string | null;
  lastAutoBackupDate?: string | null;
}

export interface SettingsPatch {
  toastSeconds?: number;
  theme?: string;
  sidebarCollapsed?: boolean;
  closeToTray?: boolean;
  streakThreshold?: number;
  zeroTaskDayBreaks?: boolean;
  freezeDaysPerMonth?: number;
  widgetVisible?: boolean;
  widgetPinned?: boolean;
  widgetCat?: boolean;
  widgetJarvis?: boolean;
  widgetVoice?: boolean;
  widgetInactivity?: boolean;
  widgetSkipTaskbar?: boolean;
  widgetTransparent?: boolean;
  widgetSnapCorner?: string;
}

export interface BackupInfo {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface ExportResult {
  path: string;
  external: boolean;
  format: string;
  count: number;
}

export interface ImportResult {
  imported: number;
  format: string;
}

export interface RestoreResult {
  restoredFrom: string;
  safetyBackup: string;
  message: string;
}

export interface SampleResult {
  count: number;
  message: string;
}

export interface RemoveSampleResult {
  removed: number;
  message: string;
}

export interface RelocateResult {
  newRoot: string;
  filesCopied: number;
  bytesCopied: number;
  message: string;
}

export interface DeleteOldResult {
  removed: string[];
  message: string;
}

export type BootstrapState =
  | { status: "setup"; defaultRoot: string; exeDir: string }
  | {
      status: "missing";
      configuredRoot: string;
      source: string;
      reason: string;
      defaultRoot: string;
      exeDir: string;
    }
  | { status: "corrupt"; dataRoot: string; detail: string; backups: BackupInfo[] }
  | {
      status: "ready";
      dataRoot: string;
      defaultRoot: string;
      exeDir: string;
      pendingOldFolder?: string | null;
      migrationNotice?: string | null;
    };

export interface InitResult {
  relaunchRequired: boolean;
  state: BootstrapState;
}

export interface RetryResult {
  found: boolean;
  state: BootstrapState;
  message: string | null;
}

export interface DayEvaluation {
  date: string;
  scheduled: number;
  completed: number;
  percent: number;
  outcome: "passed" | "failed" | "neutral" | "frozen" | "pending" | "break" | string;
  freezeUsed: boolean;
}

export interface StreakSummary {
  currentStreak: number;
  longestStreak: number;
  currentStart: string | null;
  longestStart: string | null;
  longestEnd: string | null;
  freezesUsed: number;
  days: DayEvaluation[];
}

export interface CompletionRates {
  last7: number | null;
  last30: number | null;
  last90: number | null;
  allTime: number | null;
}

export interface HeatCell {
  date: string;
  scheduled: number;
  completed: number;
  percent: number;
  level: number;
  outcome: string;
}

export interface PeriodBucket {
  key: string;
  label: string;
  start: string;
  end: string;
  scheduled: number;
  completed: number;
  completionRate: number | null;
}

export interface TrendPoint {
  date: string;
  label: string;
  rate: number | null;
}

export interface WeekdayStat {
  weekday: number;
  label: string;
  scheduled: number;
  completed: number;
  rate: number | null;
}

export interface TimeBucket {
  label: string;
  count: number;
  percent: number;
}

export interface HabitStat {
  id: string;
  title: string;
  category: string;
  currentStreak: number;
  longestStreak: number;
  rate: number | null;
  scheduled: number;
  completed: number;
  totalCompleted: number;
  startDate: string | null;
}

export interface CategoryStat {
  category: string;
  scheduled: number;
  completed: number;
  rate: number | null;
}

export interface Milestone {
  days: number;
  earned: boolean;
}

export interface AnalyticsReport {
  from: string;
  to: string;
  today: string;
  earliestDate: string;
  daysInRange: number;
  streak: StreakSummary;
  todayScheduled: number;
  todayCompleted: number;
  todayRate: number | null;
  completionRates: CompletionRates;
  heatmap: HeatCell[];
  weekly: PeriodBucket[];
  monthly: PeriodBucket[];
  trend: TrendPoint[];
  weekdayStats: WeekdayStat[];
  bestWeekday: string | null;
  worstWeekday: string | null;
  timeOfDay: TimeBucket[];
  bestTimeOfDay: string | null;
  habits: HabitStat[];
  categories: CategoryStat[];
  perfectDays: number;
  totalCompleted: number;
  averageTasksPerDay: number;
  milestones: Milestone[];
}
