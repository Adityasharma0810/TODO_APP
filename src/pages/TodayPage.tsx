import { FlameIcon, Icon } from "../components/icons";
import { QuickAddBar } from "../components/QuickAddBar";
import { Ring } from "../components/ui";
import { useAnalytics } from "../hooks/useAnalytics";
import { longDate, percentText } from "../lib/dates";
import { useApp } from "../state/context";
import { TaskListView } from "./TaskListView";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return "Still up?";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function TodayPage() {
  const { today } = useApp();
  const { report } = useAnalytics(null, null);

  const scheduled = report?.todayScheduled ?? 0;
  const completed = report?.todayCompleted ?? 0;
  const remaining = Math.max(0, scheduled - completed);
  const todayRate = scheduled > 0 ? completed / scheduled : null;
  const streak = report?.streak.currentStreak ?? 0;
  const longest = report?.streak.longestStreak ?? 0;
  const freezes = report?.streak.freezesUsed ?? 0;

  let headline: string;
  let subtext: string;
  if (!report || scheduled === 0) {
    headline = "A fresh page for today";
    subtext = "Nothing is scheduled yet. Add a one-off task or a daily habit below to start your streak.";
  } else if (remaining === 0) {
    headline = "Everything done for today";
    subtext = "All of today's tasks and habits are complete. Anything extra is a bonus.";
  } else if (completed === 0) {
    headline = `${remaining} ${remaining === 1 ? "task" : "tasks"} on today's list`;
    subtext = "Start with the smallest one — momentum counts more than intensity.";
  } else {
    headline = `${remaining} to go — you're ${percentText((completed / scheduled) * 100)} there`;
    subtext = "Keep going. Every checked box feeds today's consistency ring.";
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Today</h1>
          <p className="page-subtitle">{longDate(today)}</p>
        </div>
      </div>

      <div className="hero-grid">
        <section className="hero-card" aria-label="Today's progress">
          <div className="hero-copy">
            <span className="hero-greeting">{greeting()}</span>
            <h2 className="hero-title">{headline}</h2>
            <p className="hero-text">{subtext}</p>
            <div className="hero-stats">
              <span className="chip chip-accent">
                <Icon name="check-circle" size={12} strokeWidth={2.3} />
                {completed} of {scheduled} done today
              </span>
              {report ? (
                <span className="chip">
                  <Icon name="trending" size={12} strokeWidth={2.3} />
                  7-day {percentText(report.completionRates.last7)}
                </span>
              ) : null}
              {report ? (
                <span className="chip">
                  <Icon name="chart" size={12} strokeWidth={2.3} />
                  30-day {percentText(report.completionRates.last30)}
                </span>
              ) : null}
            </div>
          </div>
          <Ring
            value={todayRate}
            size={112}
            stroke={10}
            label="Today"
            complete={scheduled > 0 && completed >= scheduled}
          />
        </section>

        <section className="streak-card" aria-label="Streak summary">
          <div className="streak-top">
            <div className={`flame-badge ${streak === 0 ? "dim" : ""}`}>
              <FlameIcon size={26} />
            </div>
            <div>
              <div className="streak-number">
                {streak} <span style={{ fontSize: 15, fontWeight: 600, color: "var(--text-muted)" }}>day{streak === 1 ? "" : "s"}</span>
              </div>
              <div className="streak-caption">
                {streak > 0 ? "Current consistency streak" : "Complete today's list to start a streak"}
              </div>
            </div>
          </div>
          <div className="streak-meta">
            <span>
              Longest <strong>{longest} day{longest === 1 ? "" : "s"}</strong>
            </span>
            <span>
              Freezes used <strong>{freezes}</strong>
            </span>
            {report?.bestWeekday ? (
              <span>
                Best day <strong>{report.bestWeekday}</strong>
              </span>
            ) : null}
          </div>
        </section>
      </div>

      <QuickAddBar />

      <TaskListView view="today" />
    </div>
  );
}
