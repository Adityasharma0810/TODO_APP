import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FlameIcon, Icon } from "../components/icons";
import { Banner, EmptyState, Ring, Segmented } from "../components/ui";
import { useAnalytics } from "../hooks/useAnalytics";
import { addDays, longDate, percentText, shortDate } from "../lib/dates";
import type { AnalyticsReport, HabitStat } from "../lib/types";
import { useApp } from "../state/context";
import { Heatmap } from "./analytics/Heatmap";

type Preset = "7" | "30" | "90" | "365" | "all" | "custom";

const PRESET_OPTIONS: { value: Preset; label: string; title: string }[] = [
  { value: "7", label: "7 days", title: "Last 7 days" },
  { value: "30", label: "30 days", title: "Last 30 days" },
  { value: "90", label: "90 days", title: "Last 90 days" },
  { value: "365", label: "12 months", title: "Last 365 days" },
  { value: "all", label: "All time", title: "Entire history" },
  { value: "custom", label: "Custom", title: "Choose your own range" },
];

const PRESET_DAYS: Record<Exclude<Preset, "all" | "custom">, number> = {
  "7": 7,
  "30": 30,
  "90": 90,
  "365": 365,
};

const CHART_COLORS = [
  "#6366f1",
  "#f59e0b",
  "#10b981",
  "#ec4899",
  "#3b82f6",
  "#8b5cf6",
  "#14b8a6",
  "#ef4444",
  "#f97316",
  "#84cc16",
];
const ACCENT = "#6366f1";
const MUTED_BAR = "#a3a8bd";
const AMBER = "#f59e0b";
const AXIS_COLOR = "#8a909c";
const GRID_COLOR = "rgba(136, 136, 150, 0.22)";

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/* ---------- Tooltip helpers ---------- */
interface TooltipItem {
  value?: number | string | null;
  payload?: Record<string, unknown>;
  color?: string;
}

function RateTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  const datum = (item?.payload ?? {}) as {
    fullLabel?: string;
    completed?: number;
    scheduled?: number;
    rate?: number | null;
  };
  return (
    <div className="chart-tooltip">
      <strong>{datum.fullLabel ?? "—"}</strong>
      <div>
        {datum.completed ?? 0} of {datum.scheduled ?? 0} completed
      </div>
      <div style={{ color: "var(--text-muted)" }}>
        {datum.rate === null || datum.rate === undefined
          ? "No tasks scheduled"
          : `${Math.round(datum.rate)}% completion`}
      </div>
    </div>
  );
}

function TrendTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const datum = (payload[0]?.payload ?? {}) as { fullLabel?: string; rate?: number | null };
  return (
    <div className="chart-tooltip">
      <strong>{datum.fullLabel ?? "—"}</strong>
      <div>
        {datum.rate === null || datum.rate === undefined
          ? "No tasks in the previous 7 days"
          : `${Math.round(datum.rate)}% rolling 7-day rate`}
      </div>
    </div>
  );
}

function CategoryTooltip({ active, payload }: { active?: boolean; payload?: TooltipItem[] }) {
  if (!active || !payload || payload.length === 0) return null;
  const datum = (payload[0]?.payload ?? {}) as {
    name?: string;
    value?: number;
    scheduled?: number;
    rate?: number | null;
  };
  return (
    <div className="chart-tooltip">
      <strong>{datum.name ?? "Category"}</strong>
      <div>
        {datum.value ?? 0} of {datum.scheduled ?? 0} completed
      </div>
      <div style={{ color: "var(--text-muted)" }}>{percentText(datum.rate)} completion</div>
    </div>
  );
}

/* ---------- Milestones ---------- */
const MILESTONE_LABELS: Record<number, string> = {
  7: "Week warrior",
  30: "Month master",
  100: "Century club",
  365: "Year of consistency",
};

function Milestones({
  report,
  justEarned,
}: {
  report: AnalyticsReport;
  justEarned: Set<number>;
}) {
  return (
    <div className="milestone-row">
      {report.milestones.map((milestone) => {
        const pct = Math.min(1, report.streak.longestStreak / milestone.days);
        const celebrating = justEarned.has(milestone.days);
        const colors = ["#6366f1", "#f59e0b", "#ec4899", "#10b981", "#3b82f6", "#f97316", "#8b5cf6", "#14b8a6"];
        return (
          <div
            key={milestone.days}
            className={`milestone ${milestone.earned ? "earned" : ""} ${celebrating ? "just-earned" : ""}`}
          >
            {celebrating ? (
              <div className="celebrate-burst" aria-hidden="true">
                {Array.from({ length: 16 }).map((_, index) => {
                  const angle = (index / 16) * Math.PI * 2;
                  const distance = 46 + (index % 3) * 16;
                  const style = {
                    "--dx": `${Math.cos(angle) * distance}px`,
                    "--dy": `${Math.sin(angle) * distance}px`,
                    background: colors[index % colors.length],
                    animationDelay: `${(index % 4) * 40}ms`,
                  } as CSSProperties;
                  return <span key={index} className="confetti-dot" style={style} />;
                })}
              </div>
            ) : null}
            <div className="milestone-icon">
              {milestone.earned ? <FlameIcon size={22} /> : <Icon name="trophy" size={20} />}
            </div>
            <div className="milestone-title">{milestone.days} days</div>
            <div className="milestone-sub">
              {milestone.earned ? MILESTONE_LABELS[milestone.days] ?? "Earned" : MILESTONE_LABELS[milestone.days] ?? "Locked"}
            </div>
            <div className="milestone-sub" style={{ fontSize: 11.5 }}>
              {milestone.earned
                ? "Unlocked"
                : `${Math.min(report.streak.longestStreak, milestone.days)} / ${milestone.days} best streak`}
            </div>
            <div className="milestone-progress" aria-hidden="true">
              <span
                style={{
                  width: `${pct * 100}%`,
                  background: milestone.earned ? "var(--flame)" : "var(--accent)",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Habit table ---------- */
type HabitSortKey = "title" | "currentStreak" | "longestStreak" | "rate" | "totalCompleted" | "startDate";

function sortHabits(habits: HabitStat[], key: HabitSortKey, dir: "asc" | "desc"): HabitStat[] {
  const factor = dir === "asc" ? 1 : -1;
  return [...habits].sort((a, b) => {
    switch (key) {
      case "title":
        return a.title.localeCompare(b.title) * factor;
      case "currentStreak":
        return (a.currentStreak - b.currentStreak) * factor || a.title.localeCompare(b.title);
      case "longestStreak":
        return (a.longestStreak - b.longestStreak) * factor || a.title.localeCompare(b.title);
      case "rate":
        return ((a.rate ?? -1) - (b.rate ?? -1)) * factor;
      case "totalCompleted":
        return (a.totalCompleted - b.totalCompleted) * factor;
      case "startDate":
        return (a.startDate ?? "").localeCompare(b.startDate ?? "") * factor;
      default:
        return 0;
    }
  });
}

function HabitTable({ habits }: { habits: HabitStat[] }) {
  const [sortKey, setSortKey] = useState<HabitSortKey>("currentStreak");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const sorted = useMemo(() => sortHabits(habits, sortKey, sortDir), [habits, sortKey, sortDir]);

  const toggleSort = (key: HabitSortKey) => {
    if (sortKey === key) {
      setSortDir((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "title" || key === "startDate" ? "asc" : "desc");
    }
  };

  const header = (key: HabitSortKey, label: string, numeric = false) => (
    <th
      className="sortable"
      scope="col"
      aria-sort={sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
      style={numeric ? { textAlign: "right" } : undefined}
      onClick={() => toggleSort(key)}
    >
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          toggleSort(key);
        }}
        style={{
          border: 0,
          background: "transparent",
          padding: 0,
          font: "inherit",
          color: "inherit",
          textTransform: "inherit",
          letterSpacing: "inherit",
          cursor: "pointer",
        }}
      >
        {label}
        {sortKey === key ? <span className="sort-arrow">{sortDir === "asc" ? "▲" : "▼"}</span> : null}
      </button>
    </th>
  );

  if (habits.length === 0) {
    return (
      <EmptyState
        icon="repeat"
        title="No habits yet"
        text="Habits are tasks that repeat (daily, weekdays, specific days, every N days, or monthly). Create one from Quick add with “every day”, or in the task editor under Repeat."
      />
    );
  }

  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {header("title", "Habit")}
            {header("currentStreak", "Current streak", true)}
            {header("longestStreak", "Longest streak", true)}
            {header("rate", "Completion (range)", true)}
            {header("totalCompleted", "Total done", true)}
            {header("startDate", "Started")}
          </tr>
        </thead>
        <tbody>
          {sorted.map((habit) => (
            <tr key={habit.id}>
              <td>
                <div className="habit-title-cell">
                  <span className="cell-strong">{habit.title}</span>
                  <small>{habit.category ? `#${habit.category}` : "No category"}</small>
                </div>
              </td>
              <td className="cell-num" style={{ textAlign: "right" }}>
                <span className="mini-streak" title="Current streak">
                  <FlameIcon size={13} />
                  {habit.currentStreak}
                </span>
              </td>
              <td className="cell-num" style={{ textAlign: "right" }}>
                {habit.longestStreak}
              </td>
              <td className="cell-num" style={{ textAlign: "right" }}>
                <span className="rate-bar" style={{ justifyContent: "flex-end" }}>
                  <span className="subtask-bar">
                    <span
                      style={{
                        width: `${Math.max(0, Math.min(100, habit.rate ?? 0))}%`,
                        background: (habit.rate ?? 0) >= 75 ? "var(--success)" : "var(--accent)",
                      }}
                    />
                  </span>
                  <span style={{ minWidth: 36, textAlign: "right" }}>{percentText(habit.rate)}</span>
                </span>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  {habit.completed}/{habit.scheduled} in range
                </div>
              </td>
              <td className="cell-num" style={{ textAlign: "right" }}>
                {habit.totalCompleted}
              </td>
              <td className="cell-num" style={{ color: "var(--text-muted)" }}>
                {habit.startDate ? shortDate(habit.startDate) + ", " + habit.startDate.slice(0, 4) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Page ---------- */
export function AnalyticsPage() {
  const { today, showToast } = useApp();
  const [preset, setPreset] = useState<Preset>("365");
  const [customFrom, setCustomFrom] = useState(() => addDays(today, -29));
  const [customTo, setCustomTo] = useState(today);
  const [allFrom, setAllFrom] = useState<string | null>(null);

  const range = useMemo(() => {
    if (preset === "custom") {
      const from = customFrom || addDays(today, -29);
      const to = customTo || today;
      return from <= to ? { from, to } : { from: to, to: from };
    }
    if (preset === "all") {
      return { from: allFrom, to: today };
    }
    return { from: addDays(today, -(PRESET_DAYS[preset] - 1)), to: today };
  }, [preset, customFrom, customTo, allFrom, today]);

  const { report, loading, error, reload } = useAnalytics(range.from, range.to);

  // For "All time", learn the earliest relevant date from the report, then request that full range.
  useEffect(() => {
    if (preset === "all" && report && report.earliestDate && report.earliestDate !== allFrom) {
      setAllFrom(report.earliestDate);
    }
  }, [preset, report, allFrom]);

  // Milestone celebration: detect milestones that became earned while the window is open.
  const earnedRef = useRef<Set<number> | null>(null);
  const [justEarned, setJustEarned] = useState<Set<number>>(new Set());
  const celebrateTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!report) return;
    const earned = new Set(
      report.milestones.filter((milestone) => milestone.earned).map((milestone) => milestone.days),
    );
    const previous = earnedRef.current;
    earnedRef.current = earned;
    if (!previous) return;
    const newly = [...earned].filter((days) => !previous.has(days));
    if (newly.length === 0) return;
    setJustEarned(new Set(newly));
    showToast({
      kind: "success",
      message: `Milestone unlocked: ${newly[0]}-day streak!`,
    });
    if (celebrateTimer.current) window.clearTimeout(celebrateTimer.current);
    celebrateTimer.current = window.setTimeout(() => setJustEarned(new Set()), 1600);
  }, [report, showToast]);
  useEffect(
    () => () => {
      if (celebrateTimer.current) window.clearTimeout(celebrateTimer.current);
    },
    [],
  );

  const chooseCustom = () => {
    if (preset !== "custom") {
      setCustomFrom(range.from ?? addDays(today, -29));
      setCustomTo(range.to ?? today);
    }
    setPreset("custom");
  };

  // Chart datasets.
  const data = useMemo(() => {
    if (!report) return null;
    const weekly = report.weekly.map((bucket) => ({
      name: bucket.label,
      fullLabel: `Week of ${shortDate(bucket.start)} – ${shortDate(bucket.end)}`,
      completed: bucket.completed,
      scheduled: bucket.scheduled,
      rate: bucket.completionRate,
      value: bucket.completionRate ?? 0,
    }));
    const monthly = report.monthly.map((bucket) => ({
      name: bucket.label,
      fullLabel: `${bucket.label} (${shortDate(bucket.start)} – ${shortDate(bucket.end)})`,
      completed: bucket.completed,
      scheduled: bucket.scheduled,
      rate: bucket.completionRate,
      value: bucket.completionRate ?? 0,
    }));
    const trend = report.trend.map((point) => ({
      name: point.label,
      fullLabel: longDate(point.date),
      rate: point.rate,
      value: point.rate,
    }));
    const weekdays = report.weekdayStats.map((stat) => ({
      name: WEEKDAY_SHORT[stat.weekday] ?? stat.label.slice(0, 3),
      fullLabel: stat.label,
      completed: stat.completed,
      scheduled: stat.scheduled,
      rate: stat.rate,
      value: stat.rate ?? 0,
    }));
    const pie = report.categories
      .filter((category) => category.completed > 0)
      .map((category) => ({
        name: category.category,
        value: category.completed,
        scheduled: category.scheduled,
        rate: category.rate,
      }));
    const hasTrend = trend.some((point) => point.rate !== null);
    return { weekly, monthly, trend, weekdays, pie, hasTrend };
  }, [report]);

  const rangeText = report
    ? `${shortDate(report.from)}, ${report.from.slice(0, 4)} – ${shortDate(report.to)}, ${report.to.slice(0, 4)}`
    : "";

  const topHabit = useMemo(() => {
    if (!report) return null;
    return [...report.habits].sort((a, b) => b.currentStreak - a.currentStreak)[0] ?? null;
  }, [report]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Analytics</h1>
          <p className="page-subtitle">
            Streaks, completion rates and patterns — all calculated locally from your history.
          </p>
        </div>
        {loading ? (
          <span className="range-label" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <span className="spinner" /> Updating…
          </span>
        ) : null}
      </div>

      <div className="card card-pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="analytics-toolbar">
          <Segmented
            ariaLabel="Date range"
            value={preset}
            onChange={(value) => {
              if (value === "custom") chooseCustom();
              else {
                setAllFrom(null);
                setPreset(value);
              }
            }}
            options={PRESET_OPTIONS}
          />
          {preset === "custom" ? (
            <>
              <input
                type="date"
                className="input date-input"
                aria-label="Range start date"
                value={customFrom}
                max={today}
                onChange={(event) => setCustomFrom(event.target.value)}
              />
              <span className="sep">to</span>
              <input
                type="date"
                className="input date-input"
                aria-label="Range end date"
                value={customTo}
                max={today}
                onChange={(event) => setCustomTo(event.target.value)}
              />
            </>
          ) : null}
        </div>
        {report ? (
          <div className="range-label">
            Showing <strong style={{ color: "var(--text)" }}>{rangeText}</strong> · {report.daysInRange}{" "}
            day{report.daysInRange === 1 ? "" : "s"} · every chart and rate below uses this range.
            {preset === "custom" && customFrom > customTo
              ? " The dates were swapped because the start was after the end."
              : ""}
          </div>
        ) : null}
      </div>

      {error ? (
        <Banner
          kind="danger"
          title="Could not load analytics"
          actions={
            <button type="button" className="btn btn-sm" onClick={() => void reload()}>
              <Icon name="refresh" size={14} />
              Try again
            </button>
          }
        >
          {error}
        </Banner>
      ) : null}

      {!report ? (
        loading ? (
          <div className="card">
            <div className="loading-stack" style={{ padding: 48 }}>
              <span className="spinner spinner-lg" />
              <span>Crunching your history…</span>
            </div>
          </div>
        ) : null
      ) : data ? (
        <>
          {/* Overview: today's ring, streaks, completion rates */}
          <div className="overview-grid">
            <section className="card card-pad" aria-label="Today's ring" style={{ display: "flex", alignItems: "center", gap: 16 }}>
              <Ring
                value={report.todayRate === null ? null : report.todayRate / 100}
                size={88}
                stroke={8}
                label="Today"
                complete={report.todayScheduled > 0 && report.todayCompleted >= report.todayScheduled}
              />
              <div style={{ minWidth: 0 }}>
                <div className="stat-label">Today's ring</div>
                <div className="stat-value" style={{ fontSize: 22 }}>
                  {report.todayCompleted} <small>of {report.todayScheduled} done</small>
                </div>
                <div className="stat-foot">
                  {report.todayScheduled === 0
                    ? "Nothing scheduled today."
                    : report.todayCompleted >= report.todayScheduled
                      ? "Perfect day — everything checked off."
                      : "Complete today's list to protect your streak."}
                </div>
              </div>
            </section>

            <section className="card card-pad" aria-label="Streak summary" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="stat-label">
                <FlameIcon size={13} style={{ color: "var(--flame)" }} /> Streaks
              </div>
              <div style={{ display: "flex", gap: 22, alignItems: "baseline", flexWrap: "wrap" }}>
                <div>
                  <div className="stat-value">{report.streak.currentStreak}</div>
                  <div className="stat-foot">Current streak</div>
                </div>
                <div>
                  <div className="stat-value" style={{ color: "var(--text-secondary)" }}>
                    {report.streak.longestStreak}
                  </div>
                  <div className="stat-foot">Longest streak</div>
                </div>
              </div>
              <div className="stat-foot">
                {report.streak.longestStart && report.streak.longestEnd
                  ? `Longest run: ${shortDate(report.streak.longestStart)} – ${shortDate(report.streak.longestEnd)}`
                  : "No completed streak yet."}
                {report.streak.freezesUsed > 0 ? ` · ${report.streak.freezesUsed} freeze day${report.streak.freezesUsed === 1 ? "" : "s"} used` : ""}
              </div>
            </section>

            <section className="card card-pad" aria-label="Completion rates" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              <div className="stat-label">Completion rates</div>
              {(
                [
                  ["Last 7 days", report.completionRates.last7],
                  ["Last 30 days", report.completionRates.last30],
                  ["Last 90 days", report.completionRates.last90],
                  ["All time", report.completionRates.allTime],
                ] as const
              ).map(([label, value]) => (
                <div key={label} style={{ display: "grid", gridTemplateColumns: "92px 1fr 44px", alignItems: "center", gap: 10, fontSize: 12.5 }}>
                  <span style={{ color: "var(--text-secondary)", fontWeight: 550 }}>{label}</span>
                  <span className="subtask-bar" style={{ width: "100%", height: 7 }}>
                    <span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
                  </span>
                  <span style={{ textAlign: "right", fontWeight: 650, fontVariantNumeric: "tabular-nums" }}>{percentText(value)}</span>
                </div>
              ))}
            </section>
          </div>

          {/* Stat tiles */}
          <div className="stat-grid">
            <div className="stat-tile">
              <div className="stat-label">
                <Icon name="sparkles" size={13} /> Perfect days
              </div>
              <div className="stat-value">
                {report.perfectDays} <small>of {report.daysInRange}</small>
              </div>
              <div className="stat-foot">Days where every scheduled task was completed.</div>
            </div>
            <div className="stat-tile">
              <div className="stat-label">
                <Icon name="check-circle" size={13} /> Total completed
              </div>
              <div className="stat-value">{report.totalCompleted}</div>
              <div className="stat-foot">Tasks and habit check-ins in this range.</div>
            </div>
            <div className="stat-tile">
              <div className="stat-label">
                <Icon name="chart" size={13} /> Average per day
              </div>
              <div className="stat-value">
                {report.averageTasksPerDay.toFixed(1)} <small>tasks</small>
              </div>
              <div className="stat-foot">Completed per calendar day in range.</div>
            </div>
            <div className="stat-tile">
              <div className="stat-label">
                <Icon name="target" size={13} /> Best weekday
              </div>
              <div className="stat-value" style={{ fontSize: 21 }}>
                {report.bestWeekday ?? "—"}
              </div>
              <div className="stat-foot">
                {report.worstWeekday ? `Toughest: ${report.worstWeekday}` : "Not enough data for a toughest day yet."}
                {topHabit && topHabit.currentStreak > 0 ? ` · Top habit: ${topHabit.title} (${topHabit.currentStreak}d)` : ""}
              </div>
            </div>
          </div>

          {/* Milestones */}
          <section className="card" aria-label="Milestones">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Icon name="trophy" size={16} style={{ color: "var(--flame)" }} />
                  Streak milestones
                </div>
                <div className="card-subtitle">
                  Badges are earned from your best streak ever. Keep a {report.streak.longestStreak}-day best going!
                </div>
              </div>
              <span className="chip chip-flame">
                <FlameIcon size={12} /> Best {report.streak.longestStreak} days
              </span>
            </div>
            <div className="card-body">
              <Milestones report={report} justEarned={justEarned} />
            </div>
          </section>

          {/* Heatmap */}
          <section className="card" aria-label="Completion heatmap">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Icon name="grid" size={16} /> Completion heatmap
                </div>
                <div className="card-subtitle">
                  Each square is one day. Hover or focus a day for details. Weeks run Monday to Sunday.
                </div>
              </div>
            </div>
            <div className="card-body">
              <Heatmap cells={report.heatmap} from={report.from} to={report.to} />
            </div>
          </section>

          {/* Weekly + monthly */}
          <div className="analytics-grid">
            <section className="card" aria-label="Weekly completion chart">
              <div className="card-header">
                <div>
                  <div className="card-title">Weekly completion</div>
                  <div className="card-subtitle">Completion rate per week in the selected range.</div>
                </div>
              </div>
              <div className="card-body">
                <div className="chart-wrap">
                  {data.weekly.length === 0 ? (
                    <div className="chart-empty">No weeks to show.</div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.weekly} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                        <CartesianGrid stroke={GRID_COLOR} vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fontSize: 11, fill: AXIS_COLOR }}
                          tickLine={false}
                          axisLine={false}
                          minTickGap={18}
                        />
                        <YAxis
                          domain={[0, 100]}
                          ticks={[0, 25, 50, 75, 100]}
                          tickFormatter={(value: number) => `${value}%`}
                          tick={{ fontSize: 11, fill: AXIS_COLOR }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip content={<RateTooltip />} cursor={{ fill: "rgba(136,136,150,0.08)" }} />
                        <Bar dataKey="value" fill={ACCENT} radius={[5, 5, 0, 0]} maxBarSize={34} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            </section>

            <section className="card" aria-label="Monthly completion chart">
              <div className="card-header">
                <div>
                  <div className="card-title">Monthly completion</div>
                  <div className="card-subtitle">Completion rate per month in the selected range.</div>
                </div>
              </div>
              <div className="card-body">
                <div className="chart-wrap">
                  {data.monthly.length === 0 ? (
                    <div className="chart-empty">No months to show.</div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.monthly} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                        <CartesianGrid stroke={GRID_COLOR} vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fontSize: 11, fill: AXIS_COLOR }}
                          tickLine={false}
                          axisLine={false}
                          minTickGap={10}
                        />
                        <YAxis
                          domain={[0, 100]}
                          ticks={[0, 25, 50, 75, 100]}
                          tickFormatter={(value: number) => `${value}%`}
                          tick={{ fontSize: 11, fill: AXIS_COLOR }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip content={<RateTooltip />} cursor={{ fill: "rgba(136,136,150,0.08)" }} />
                        <Bar dataKey="value" fill="#818cf8" radius={[5, 5, 0, 0]} maxBarSize={40} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* 7-day rolling trend */}
          <section className="card" aria-label="7-day rolling trend">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Icon name="trending" size={16} /> 7-day rolling trend
                </div>
                <div className="card-subtitle">
                  Each point is the combined completion rate of that day and the six days before it.
                </div>
              </div>
            </div>
            <div className="card-body">
              <div className="chart-wrap">
                {!data.hasTrend ? (
                  <div className="chart-empty">Not enough history yet — complete a few tasks to see a trend.</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.trend} margin={{ top: 8, right: 10, left: -18, bottom: 0 }}>
                      <defs>
                        <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#6366f1" stopOpacity={0.32} />
                          <stop offset="100%" stopColor="#6366f1" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke={GRID_COLOR} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: AXIS_COLOR }}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={34}
                      />
                      <YAxis
                        domain={[0, 100]}
                        ticks={[0, 25, 50, 75, 100]}
                        tickFormatter={(value: number) => `${value}%`}
                        tick={{ fontSize: 11, fill: AXIS_COLOR }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip content={<TrendTooltip />} cursor={{ stroke: "rgba(136,136,150,0.4)", strokeDasharray: "4 4" }} />
                      <Area
                        type="monotone"
                        dataKey="value"
                        stroke="#6366f1"
                        strokeWidth={2.4}
                        fill="url(#trendFill)"
                        dot={false}
                        activeDot={{ r: 4, fill: "#6366f1", stroke: "#fff", strokeWidth: 2 }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </section>

          {/* Weekday + time of day */}
          <div className="analytics-grid">
            <section className="card" aria-label="Completion by weekday">
              <div className="card-header">
                <div>
                  <div className="card-title">
                    <Icon name="calendar" size={16} /> Best and toughest weekdays
                  </div>
                  <div className="card-subtitle">
                    {report.bestWeekday
                      ? `Strongest on ${report.bestWeekday}${report.worstWeekday ? `, toughest on ${report.worstWeekday}` : ""}.`
                      : "Complete some tasks to see weekday patterns."}
                  </div>
                </div>
              </div>
              <div className="card-body">
                <div className="chart-wrap chart-wrap-sm">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.weekdays} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                      <CartesianGrid stroke={GRID_COLOR} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: AXIS_COLOR }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        domain={[0, 100]}
                        ticks={[0, 50, 100]}
                        tickFormatter={(value: number) => `${value}%`}
                        tick={{ fontSize: 11, fill: AXIS_COLOR }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip content={<RateTooltip />} cursor={{ fill: "rgba(136,136,150,0.08)" }} />
                      <Bar dataKey="value" radius={[5, 5, 0, 0]} maxBarSize={34} isAnimationActive={false}>
                        {data.weekdays.map((entry) => (
                          <Cell
                            key={entry.fullLabel}
                            fill={
                              entry.fullLabel === report.bestWeekday
                                ? ACCENT
                                : entry.fullLabel === report.worstWeekday
                                  ? AMBER
                                  : MUTED_BAR
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="chart-legend" style={{ padding: 0 }}>
                  <span>
                    <span className="legend-dot" style={{ background: ACCENT }} />
                    Best weekday
                  </span>
                  <span>
                    <span className="legend-dot" style={{ background: AMBER }} />
                    Toughest weekday
                  </span>
                </div>
              </div>
            </section>

            <section className="card" aria-label="Time of day">
              <div className="card-header">
                <div>
                  <div className="card-title">
                    <Icon name="clock" size={16} /> Best time of day
                  </div>
                  <div className="card-subtitle">
                    {report.bestTimeOfDay
                      ? `You get most done in the ${report.bestTimeOfDay.toLowerCase()}.`
                      : "Complete tasks to see when you are most productive."}
                  </div>
                </div>
              </div>
              <div className="card-body">
                <div className="time-bars">
                  {report.timeOfDay.map((bucket) => {
                    const max = Math.max(1, ...report.timeOfDay.map((b) => b.count));
                    return (
                      <div className="time-bar-row" key={bucket.label}>
                        <span className="label">{bucket.label}</span>
                        <span className="track">
                          <span className="fill" style={{ width: `${(bucket.count / max) * 100}%` }} />
                        </span>
                        <span className="value" title={`${bucket.count} completions`}>
                          {Math.round(bucket.percent)}%
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="stat-foot" style={{ marginTop: 12 }}>
                  Based on the completion timestamps of tasks finished inside the selected range.
                </div>
              </div>
            </section>
          </div>

          {/* Habit table */}
          <section className="card" aria-label="Per-habit statistics">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Icon name="repeat" size={16} /> Habit statistics
                </div>
                <div className="card-subtitle">
                  Click a column heading to sort. Completion rates use the selected date range; streaks
                  use full history and your streak settings.
                </div>
              </div>
              <span className="chip">{report.habits.length} habit{report.habits.length === 1 ? "" : "s"}</span>
            </div>
            <div className="card-body" style={{ paddingLeft: 8, paddingRight: 8 }}>
              <HabitTable habits={report.habits} />
            </div>
          </section>

          {/* Category donut */}
          <section className="card" aria-label="Category breakdown">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Icon name="tag" size={16} /> Category breakdown
                </div>
                <div className="card-subtitle">
                  Share of completed tasks in the selected range, grouped by category.
                </div>
              </div>
            </div>
            <div className="card-body">
              {report.categories.length === 0 || data.pie.length === 0 ? (
                <EmptyState
                  icon="tag"
                  title="No completions in this range"
                  text="Assign categories to tasks and complete a few of them to see the breakdown here."
                />
              ) : (
                <div className="donut-layout">
                  <div className="donut-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={data.pie}
                          dataKey="value"
                          nameKey="name"
                          innerRadius="62%"
                          outerRadius="88%"
                          paddingAngle={2}
                          stroke="none"
                          isAnimationActive={false}
                        >
                          {data.pie.map((entry, index) => (
                            <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip content={<CategoryTooltip />} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="donut-center">
                      <strong>{report.totalCompleted}</strong>
                      <span>completed</span>
                    </div>
                  </div>
                  <ul className="donut-legend">
                    {report.categories.map((category, index) => {
                      const totalCompleted = report.categories.reduce((sum, c) => sum + c.completed, 0);
                      const share = totalCompleted > 0 ? (category.completed / totalCompleted) * 100 : 0;
                      return (
                        <li key={category.category}>
                          <span
                            className="legend-dot"
                            style={{ background: CHART_COLORS[index % CHART_COLORS.length] }}
                          />
                          <span className="donut-name">{category.category}</span>
                          <span className="donut-share">{Math.round(share)}%</span>
                          <span className="donut-count">
                            {category.completed}/{category.scheduled} · {percentText(category.rate)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
