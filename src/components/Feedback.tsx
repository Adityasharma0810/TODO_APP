import { useApp } from "../state/context";
import { Icon } from "./icons";
import { ConfirmDialog } from "./ui";

/** Global toast host: bottom-centre notification with optional action (e.g. Undo). */
export function ToastHost() {
  const { toast, dismissToast, runToastAction } = useApp();
  if (!toast) return null;
  const kind = toast.kind ?? "info";
  const icon = kind === "success" ? "check-circle" : kind === "error" ? "alert" : "info";
  return (
    <div className="toast-host" aria-live="polite" aria-atomic="true">
      <div className="toast" key={toast.id} role={kind === "error" ? "alert" : "status"}>
        <span className={`toast-icon ${kind}`}>
          <Icon name={icon} size={18} />
        </span>
        <span className="toast-message">{toast.message}</span>
        {toast.actionLabel && toast.onAction ? (
          <button type="button" className="toast-action" onClick={() => void runToastAction()}>
            {toast.actionLabel}
          </button>
        ) : null}
        <button
          type="button"
          className="toast-close"
          aria-label="Dismiss notification"
          onClick={dismissToast}
        >
          <Icon name="x" size={15} />
        </button>
      </div>
    </div>
  );
}

/** Global confirm dialog driven by the `askConfirm` promise helper. */
export function ConfirmHost() {
  const { confirmState, resolveConfirm } = useApp();
  if (!confirmState) return null;
  const { options } = confirmState;
  return (
    <ConfirmDialog
      open
      title={options.title}
      message={options.message}
      confirmLabel={options.confirmLabel}
      cancelLabel={options.cancelLabel}
      danger={options.danger}
      onConfirm={() => resolveConfirm(true)}
      onCancel={() => resolveConfirm(false)}
    />
  );
}
