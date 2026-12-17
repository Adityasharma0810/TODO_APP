import { useMemo, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import {
  addDays,
  datesBetween,
  longDate,
  monthShort,
  parseISODate,
  weekdayOf,
  type ISODate,
} from "../../lib/dates";
import type { HeatCell } from "../../lib/types";

const OUTCOME_TEXT: Record<string, string> = {
  passed: "Goal met",
  failed: "Missed the daily goal",
  neutral: "No tasks scheduled — neutral day",
  frozen: "Freeze day — streak protected",
  pending: "Today — still in progress",
  break: "Rest day",
};

function cellClass(cell: HeatCell | undefined, outside: boolean): string {
  if (outside) return "heat-cell outside";
  if (!cell) return "heat-cell";
  if (cell.level === -1) {
    if (cell.outcome === "frozen") return "heat-cell frozen";
    if (cell.outcome === "neutral") return "heat-cell neutral";
    return "heat-cell";
  }
  if (cell.outcome === "frozen") return "heat-cell frozen";
  if (cell.level === 0) return cell.outcome === "failed" ? "heat-cell failed" : "heat-cell failed";
  if (cell.level === 1) return "heat-cell l1";
  if (cell.level === 2) return "heat-cell l2";
  if (cell.level === 3) return "heat-cell l3";
  return "heat-cell l4";
}

interface TooltipState {
  cell: HeatCell;
  x: number;
  y: number;
}

function tooltipText(cell: HeatCell): string[] {
  const lines: string[] = [];
  if (cell.scheduled === 0) {
    lines.push("No tasks scheduled");
  } else {
    lines.push(`${cell.completed} of ${cell.scheduled} completed · ${Math.round(cell.percent)}%`);
  }
  const outcome = OUTCOME_TEXT[cell.outcome];
  if (outcome) lines.push(outcome);
  return lines;
}

export function Heatmap({ cells, from, to }: { cells: HeatCell[]; from: ISODate; to: ISODate }) {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const { columns, monthLabels } = useMemo(() => {
    const byDate = new Map<string, HeatCell>();
    for (const cell of cells) byDate.set(cell.date, cell);
    // Start on the Monday of the week containing `from`.
    const fromWeekday = (weekdayOf(from) + 6) % 7; // 0 = Monday
    const start = addDays(from, -fromWeekday);
    const toWeekday = (weekdayOf(to) + 6) % 7;
    const end = addDays(to, 6 - toWeekday);
    const all = datesBetween(start, end);
    const cols: { days: { date: ISODate; cell: HeatCell | undefined; outside: boolean }[] }[] = [];
    const labels: { col: number; text: string }[] = [];
    let lastLabelMonth = -1;
    for (let i = 0; i < all.length; i += 7) {
      const days = all.slice(i, i + 7).map((date) => ({
        date,
        cell: byDate.get(date),
        outside: date < from || date > to,
      }));
      const colIndex = cols.length;
      // Label a column when it is the first column or when its first in-range day starts a new month.
      const firstInRange = days.find((d) => !d.outside) ?? days[0];
      if (firstInRange && !firstInRange.outside) {
        const d = parseISODate(firstInRange.date);
        const month = d.getMonth();
        const isFirstColumnOfRange = colIndex === 0;
        const isEarlyInMonth = d.getDate() <= 7;
        if (month !== lastLabelMonth && (isFirstColumnOfRange || isEarlyInMonth || lastLabelMonth === -1)) {
          labels.push({ col: colIndex, text: monthShort(month) });
          lastLabelMonth = month;
        }
      }
      cols.push({ days });
    }
    return { columns: cols, monthLabels: labels };
  }, [cells, from, to]);

  const showFromEvent = (cell: HeatCell, target: HTMLElement | null, clientX?: number, clientY?: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = (target ?? wrap).getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const x = clientX ?? rect.left + rect.width / 2;
    const y = clientY ?? rect.top;
    setTip({
      cell,
      x: Math.max(12, Math.min(window.innerWidth - 250, x - wrapRect.left + 6)),
      y: Math.max(12, y - 12),
    });
  };

  const onEnter = (event: MouseEvent<HTMLButtonElement>, cell: HeatCell) => {
    showFromEvent(cell, event.currentTarget, event.clientX, event.clientY);
  };
  const onMove = (event: MouseEvent<HTMLButtonElement>, cell: HeatCell) => {
    showFromEvent(cell, event.currentTarget, event.clientX, event.clientY);
  };
  const onFocus = (event: FocusEvent<HTMLButtonElement>, cell: HeatCell) => {
    showFromEvent(cell, event.currentTarget);
  };

  const tipLines = tip ? tooltipText(tip.cell) : [];

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <div className="heatmap-scroll">
        <div className="heatmap-months" aria-hidden="true">
          {columns.map((_, index) => {
            const label = monthLabels.find((m) => m.col === index);
            return (
              <span
                key={index}
                className="heatmap-month"
                style={{ width: 13, flex: "0 0 13px", overflow: "visible" }}
              >
                {label ? label.text : ""}
              </span>
            );
          })}
        </div>
        <div className="heatmap" role="grid" aria-label="Daily completion heatmap">
          {columns.map((column, colIndex) => (
            <div className="heatmap-col" key={colIndex} role="row">
              {column.days.map((day) => {
                const label = day.outside
                  ? `${day.date}: outside selected range`
                  : day.cell
                    ? `${longDate(day.date)}: ${tooltipText(day.cell).join(", ")}`
                    : `${longDate(day.date)}`;
                return (
                  <button
                    key={day.date}
                    type="button"
                    role="gridcell"
                    className={cellClass(day.cell, day.outside)}
                    aria-label={label}
                    tabIndex={day.cell ? 0 : -1}
                    disabled={day.outside}
                    onMouseEnter={(event) => {
                      if (day.cell) onEnter(event, day.cell);
                    }}
                    onMouseMove={(event) => {
                      if (day.cell) onMove(event, day.cell);
                    }}
                    onMouseLeave={() => setTip(null)}
                    onFocus={(event) => {
                      if (day.cell) onFocus(event, day.cell);
                    }}
                    onBlur={() => setTip(null)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="heat-legend" aria-hidden="true">
        <span>Less</span>
        <span className="heat-cell" />
        <span className="heat-cell l1" />
        <span className="heat-cell l2" />
        <span className="heat-cell l3" />
        <span className="heat-cell l4" />
        <span>More</span>
        <span style={{ width: 10 }} />
        <span className="heat-cell frozen" />
        <span>Freeze day</span>
        <span className="heat-cell failed" />
        <span>Missed goal</span>
        <span className="heat-cell neutral" />
        <span>No tasks</span>
      </div>

      {tip ? (
        <div
          className="heatmap-tooltip"
          style={{
            left: (wrapRef.current?.getBoundingClientRect().left ?? 0) + tip.x,
            top: tip.y,
          }}
          role="tooltip"
        >
          <strong>{longDate(tip.cell.date)}</strong>
          {tipLines.map((line, index) => (
            <div key={index} style={{ color: index === 0 ? "var(--text)" : "var(--text-muted)" }}>
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
