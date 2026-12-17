import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { AnalyticsReport } from "../lib/types";
import { useApp } from "../state/context";

/** Loads the Rust-computed analytics report and refreshes it whenever tasks or
 * streak-related settings change. */
export function useAnalytics(from: string | null, to: string | null) {
  const { tasks, today, settings, bootstrap, tasksLoading } = useApp();
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const ready = bootstrap?.status === "ready" && !!settings && !tasksLoading;

  const reload = useCallback(async () => {
    if (!ready) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    try {
      const result = await api.getAnalytics(from, to);
      if (requestRef.current === requestId) {
        setReport(result);
        setError(null);
      }
    } catch (err) {
      if (requestRef.current === requestId) {
        setError(errorMessage(err));
      }
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [from, to, ready]);

  useEffect(() => {
    void reload();
  }, [
    reload,
    tasks,
    today,
    settings?.streakThreshold,
    settings?.zeroTaskDayBreaks,
    settings?.freezeDaysPerMonth,
  ]);

  return { report, loading, error, reload };
}
