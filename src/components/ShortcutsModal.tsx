import { Modal } from "./ui";

const SHORTCUTS: { label: string; keys: string[][] }[] = [
  { label: "New task", keys: [["N"]] },
  { label: "Focus quick add (opens Today if needed)", keys: [["/"]] },
  { label: "Toggle completion of the focused task", keys: [["Space"]] },
  { label: "Undo the last delete (within 8 seconds)", keys: [["Ctrl", "Z"]] },
  { label: "Open Settings", keys: [["Ctrl", ","]] },
  { label: "Show this shortcut list", keys: [["?"]] },
  { label: "Close dialog / cancel editing", keys: [["Esc"]] },
  { label: "Save task in the editor", keys: [["Ctrl", "Enter"]] },
];

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      title="Keyboard shortcuts"
      onClose={onClose}
      size="sm"
      closeOnBackdrop
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Got it
        </button>
      }
    >
      <div className="kbd-grid">
        {SHORTCUTS.map((shortcut) => (
          <div className="kbd-row" key={shortcut.label}>
            <span>{shortcut.label}</span>
            <span className="kbd-keys">
              {shortcut.keys.map((combo, comboIndex) => (
                <span key={comboIndex} style={{ display: "inline-flex", gap: 4 }}>
                  {combo.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
      <p className="field-hint">
        Single-key shortcuts are ignored while you are typing in a field or a dialog is open. Quick add
        understands phrases like <code>tomorrow</code>, <code>!high</code>, <code>#study</code> and{" "}
        <code>every day</code>.
      </p>
    </Modal>
  );
}
