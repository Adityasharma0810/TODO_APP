import { useMemo, useState, type FormEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { parseQuickAdd } from "../lib/quickAdd";
import { useApp } from "../state/context";
import { Icon } from "./icons";

export function QuickAddBar({
  placeholder = "Add a task…  try \"Finish essay tomorrow !high #study\"",
  defaultCategory,
  inputId = "quick-add-input",
  compact = false,
}: {
  placeholder?: string;
  defaultCategory?: string;
  inputId?: string;
  compact?: boolean;
}) {
  const { today, showToast } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(() => parseQuickAdd(text, today), [text, today]);
  const hints = text.trim() ? parsed.hints : [];

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const raw = text.trim();
    if (!raw || busy) return;
    if (!parsed.input.title) {
      showToast({
        kind: "error",
        message: "Add a task title — tags like #study or !high are optional.",
      });
      return;
    }
    const input = { ...parsed.input };
    if (defaultCategory && !input.category) input.category = defaultCategory;
    setBusy(true);
    try {
      await api.createTask(input);
      setText("");
    } catch (error) {
      showToast({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="quick-add" onSubmit={submit}>
      <div className="quick-add-row">
        <span className="quick-add-icon">
          <Icon name={busy ? "refresh" : "plus"} size={18} />
        </span>
        <input
          id={inputId}
          className="quick-add-input"
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={placeholder}
          aria-label="Quick add task"
          maxLength={240}
          autoComplete="off"
          spellCheck={false}
        />
        {text.trim() ? (
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            Add
          </button>
        ) : null}
      </div>
      {!compact ? (
        <div className="quick-add-hints">
          {hints.length > 0 ? (
            <>
              <span>Detected:</span>
              {hints.map((hint, index) => (
                <span className="chip chip-accent" key={`${hint}-${index}`}>
                  {hint}
                </span>
              ))}
            </>
          ) : (
            <>
              <span>Try</span>
              <span className="chip">tomorrow</span>
              <span className="chip">!high</span>
              <span className="chip">#study</span>
              <span className="chip">every day</span>
              <span className="quick-add-tip">
                <kbd>Enter</kbd> to add
              </span>
            </>
          )}
        </div>
      ) : null}
    </form>
  );
}
