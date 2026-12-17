import { Boundary, Help, Legacy } from "../Extras";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlameIcon, Icon } from "./icons";
import { ShortcutsModal } from "./ShortcutsModal";
import { TaskEditor } from "./TaskEditor";
import { addDays, datesBetween, longDate } from "../lib/dates";
import {
  categoryColor,
  parseRoute,
  routeHash,
  routeKey,
  type Route,
  type SimplePage,
} from "../lib/routes";
import {
  categoriesOf,
  isCompletedOn,
  isRecurring,
  missedOccurrences,
  occursOn,
} from "../lib/tasks";
import type { Task } from "../lib/types";
import { useApp } from "../state/context";
import { AnalyticsPage } from "../pages/AnalyticsPage";
import { AllTasksPage, CategoryPage, CompletedPage, OverduePage, UpcomingPage } from "../pages/ListPages";
import { SettingsPage } from "../pages/SettingsPage";
import { TodayPage } from "../pages/TodayPage";

const NAV_ITEMS: { page: SimplePage; label: string; icon: string }[] = [
  { page: "today", label: "Today", icon: "sun" },
  { page: "upcoming", label: "Upcoming", icon: "calendar" },
  { page: "overdue", label: "Overdue", icon: "alert" },
  { page: "all", label: "All tasks", icon: "inbox" },
  { page: "completed", label: "Completed", icon: "check-circle" },
  { page: "analytics", label: "Analytics", icon: "chart" },
  { page:"help", label:"Help", icon:"info" },
];

interface NavCounts {
  todayPending: number;
  upcoming: number;
  overdue: number;
  all: number;
  completed: number;
}

function computeCounts(tasks: Task[], today: string): NavCounts {
  const upcomingDays = datesBetween(addDays(today, 1), addDays(today, 7));
  const completedFrom = addDays(today, -13);
  const overdueFrom = addDays(today, -14);
  let todayPending = 0;
  let upcoming = 0;
  let overdue = 0;
  let all = 0;
  let completed = 0;

  for (const task of tasks) {
    all += 1;
    if (isRecurring(task)) {
      if (occursOn(task.recurrence, today) && !isCompletedOn(task, today)) todayPending += 1;
      for (const day of upcomingDays) {
        if (occursOn(task.recurrence, day)) upcoming += 1;
      }
      overdue += missedOccurrences(task, overdueFrom, addDays(today, -1)).length;
      for (const c of task.completions) {
        if (c.occurrenceDate >= completedFrom && c.occurrenceDate <= today) completed += 1;
      }
    } else {
      if (task.dueDate === today && task.completedAt === null) todayPending += 1;
      if (task.dueDate && task.dueDate > today && task.dueDate <= addDays(today, 7)) upcoming += 1;
      if (task.dueDate && task.dueDate < today && task.completedAt === null) overdue += 1;
      if (task.completedAt !== null) completed += 1;
    }
  }
  return { todayPending, upcoming, overdue, all, completed };
}

function pageHeading(route: Route): string {
  switch (route.page) {
    case "help": return "Help";
    case "today":
      return "Today";
    case "upcoming":
      return "Upcoming";
    case "overdue":
      return "Overdue";
    case "all":
      return "All tasks";
    case "completed":
      return "Completed";
    case "analytics":
      return "Analytics";
    case "settings":
      return "Settings";
    case "category":
      return `#${route.name || "Uncategorised"}`;
  }
}

export function AppShell() {
  const { settings, tasks, today, applySettings, undoLast, showToast } = useApp();

  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editor, setEditor] = useState<{ open: boolean; initialDate: string | null }>({
    open: false,
    initialDate: null,
  });
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Keep the route in sync with the hash (sidebar links, redirects, back/forward).
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    if (!window.location.hash || window.location.hash === "#/" || window.location.hash === "#") {
      window.history.replaceState(null, "", "#/today");
    }
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Scroll to the top when switching pages.
  const activeCategoryName = route.page === "category" ? route.name : "";
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [route.page, activeCategoryName]);

  const navigate = useCallback((next: Route) => {
    const hash = routeHash(next);
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    } else {
      setRoute(next);
    }
  }, []);

  const go = useCallback((page: SimplePage) => navigate({ page }), [navigate]);

  const counts = useMemo(() => computeCounts(tasks, today), [tasks, today]);
  const categories = useMemo(() => categoriesOf(tasks), [tasks]);

  const collapsed = settings?.sidebarCollapsed ?? false;
  const widgetVisible = settings?.widget.visible ?? false;

  const openCreate = useCallback(() => {
    setEditor({ open: true, initialDate: route.page === "today" ? today : null });
  }, [route, today]);

  const focusQuickAdd = useCallback(() => {
    const tryFocus = () => {
      const el = document.getElementById("quick-add-input");
      if (el instanceof HTMLInputElement) {
        el.focus();
        el.select();
        return true;
      }
      return false;
    };
    if (tryFocus()) return;
    window.location.hash = "#/today";
    window.requestAnimationFrame(() => {
      if (!tryFocus()) window.setTimeout(() => void tryFocus(), 80);
    });
  }, []);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const modalOpen = document.querySelector(".modal-backdrop") !== null;
      const mod = event.ctrlKey || event.metaKey;

      if (mod && !event.altKey && event.key === ",") {
        event.preventDefault();
        go("settings");
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z") {
        if (typing) return;
        event.preventDefault();
        void undoLast().then((done) => {
          if (!done) showToast({ kind: "info", message: "Nothing to undo." });
        });
        return;
      }
      if (typing || modalOpen || mod || event.altKey) return;

      if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        openCreate();
      } else if (event.key === "/") {
        event.preventDefault();
        focusQuickAdd();
      } else if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusQuickAdd, go, openCreate, showToast, undoLast]);

  const toggleSidebar = () => {
    void applySettings({ sidebarCollapsed: !collapsed });
  };

  const toggleWidget = () => {
    if (!settings) return;
    void applySettings({ widgetVisible: !settings.widget.visible });
  };

  const badgeFor = (page: SimplePage): { count: number; className: string } | null => {
    switch (page) {
      case "today":
        return counts.todayPending > 0
          ? { count: counts.todayPending, className: "nav-count today" }
          : { count: 0, className: "nav-count" };
      case "upcoming":
        return counts.upcoming > 0 ? { count: counts.upcoming, className: "nav-count" } : null;
      case "overdue":
        return counts.overdue > 0
          ? { count: counts.overdue, className: "nav-count alert" }
          : null;
      case "all":
        return counts.all > 0 ? { count: counts.all, className: "nav-count" } : null;
      case "completed":
        return counts.completed > 0 ? { count: counts.completed, className: "nav-count" } : null;
      default:
        return null;
    }
  };

  const isActive = (page: SimplePage) => route.page === page;
  const isCategoryActive = (name: string) => route.page === "category" && route.name === name;

  let content: ReactNode;
  switch (route.page) {
    case "today":
      content = <TodayPage />;
      break;
    case "upcoming":
      content = <UpcomingPage />;
      break;
    case "overdue":
      content = <OverduePage />;
      break;
    case "all":
      content = <AllTasksPage />;
      break;
    case "completed":
      content = <CompletedPage />;
      break;
    case "category":
      content = <CategoryPage name={route.name} />;
      break;
    case "analytics":
      content = <AnalyticsPage />;
      break;
    case "settings":
      content = <SettingsPage />;
      break;
    case "help": content=<Help/>;
      break;
    default:
      content = <TodayPage />;
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${collapsed ? "collapsed" : ""}`} aria-label="Main navigation">
        <div className="sidebar-brand">
          <div className="sidebar-logo" aria-hidden="true">
            <FlameIcon size={19} />
          </div>
          <div className="sidebar-brand-text">
            <span className="sidebar-brand-title">Daily Consistency</span>
            <span className="sidebar-brand-sub">Tracker</span>
          </div>
        </div>

        <nav className="sidebar-scroll" aria-label="Views" style={{ flex: 1 }}>
          <div className="sidebar-section-label">Overview</div>
          {NAV_ITEMS.slice(0, 2).map((item) => {
            const badge = badgeFor(item.page);
            return (
              <button
                key={item.page}
                type="button"
                className={`nav-item ${isActive(item.page) ? "active" : ""}`}
                aria-current={isActive(item.page) ? "page" : undefined}
                aria-label={item.label} title={item.label}
                onClick={() => go(item.page)}
              >
                <span className="nav-icon">
                  <Icon name={item.icon} size={17} />
                </span>
                <span className="nav-label">{item.label}</span>
                {badge ? <span className={badge.className}>{badge.count}</span> : null}
              </button>
            );
          })}

          <div className="sidebar-section-label">Tasks</div>
          {NAV_ITEMS.slice(2).map((item) => {
            const badge = badgeFor(item.page);
            return (
              <button
                key={item.page}
                type="button"
                className={`nav-item ${isActive(item.page) ? "active" : ""}`}
                aria-current={isActive(item.page) ? "page" : undefined}
                aria-label={item.label} title={item.label}
                onClick={() => go(item.page)}
              >
                <span className="nav-icon">
                  <Icon name={item.icon} size={17} />
                </span>
                <span className="nav-label">{item.label}</span>
                {badge ? <span className={badge.className}>{badge.count}</span> : null}
              </button>
            );
          })}

          <div className="sidebar-section-label">Categories</div>
          {categories.length === 0 ? (
            <div
              className="nav-add"
              style={{ color: "var(--text-faint)", fontWeight: 500, whiteSpace: "normal", cursor: "default" }}
            >
              Categories appear here when you tag tasks with #name.
            </div>
          ) : (
            categories.map((cat) => (
              <button
                key={cat.name}
                type="button"
                className={`nav-item ${isCategoryActive(cat.name) ? "active" : ""}`}
                aria-current={isCategoryActive(cat.name) ? "page" : undefined}
                title={collapsed ? `#${cat.name}` : `#${cat.name}`}
                onClick={() => navigate({ page: "category", name: cat.name })}
              >
                <span className="nav-icon">
                  <span className="cat-dot" style={{ background: categoryColor(cat.name) }} />
                </span>
                <span className="nav-label">{cat.name}</span>
                <span className="nav-count">{cat.count}</span>
              </button>
            ))
          )}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className={`nav-item ${isActive("settings") ? "active" : ""}`}
            aria-current={isActive("settings") ? "page" : undefined}
            aria-label="Settings" title="Settings"
            onClick={() => go("settings")}
          >
            <span className="nav-icon">
              <Icon name="settings" size={17} />
            </span>
            <span className="nav-label">Settings</span>
          </button>
          <button
            type="button"
            className="nav-item"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-pressed={collapsed}
            onClick={toggleSidebar}
          >
            <span className="nav-icon">
              <Icon name={collapsed ? "chevrons-right" : "chevrons-left"} size={17} />
            </span>
            <span className="nav-label">Collapse sidebar</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-title">
            <span>{pageHeading(route)}</span>
          </div>
          <div className="topbar-spacer" />
          <span className="topbar-date">{longDate(today)}</span>
          <button
            type="button"
            className={`btn btn-sm ${widgetVisible ? "btn-soft" : ""}`}
            aria-pressed={widgetVisible}
            title={widgetVisible ? "Hide the floating widget" : "Show the floating widget"}
            disabled={!settings}
            onClick={toggleWidget}
          >
            <Icon name="grid" size={14} />
            {widgetVisible ? "Widget on" : "Widget"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            onClick={() => setShortcutsOpen(true)}
          >
            <kbd>?</kbd>
          </button>
          <button type="button" className="btn btn-sm btn-primary" title="New task (N)" onClick={openCreate}>
            <Icon name="plus" size={15} />
            New task
          </button>
        </header>

        <main className="page-scroll" ref={scrollRef} key={routeKey(route)}>
          <Boundary>{route.page==="today" && <Legacy auto/>}{content}</Boundary>
        </main>
      </div>

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <TaskEditor
        open={editor.open}
        task={null}
        initialDate={editor.initialDate}
        initialCategory={route.page === "category" ? route.name : undefined}
        onClose={() => setEditor((current) => ({ ...current, open: false }))}
      />
    </div>
  );
}
