import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { useApp } from "../state/context";
import { hologram } from "./hologram";
import "./jarvis.css";

type Message = { caption: string; duration: number; levels: number[] };

export function Jarvis({ mini = false, done, total }: { mini?: boolean; done: number; total: number }) {
  const { settings, applySettings } = useApp();
  const voice = settings?.widget.voice ?? true;
  const [message, setMessage] = useState<Message | null>(null);
  const [listening, setListening] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const intensity = useRef<() => number>(() => 0);
  const list = useRef<HTMLDivElement>(null);
  const left = total - done;

  useEffect(() => {
    if (canvas.current) return hologram(canvas.current, () => intensity.current());
  }, []);

  useEffect(() => {
    const stop = listen<Message>("jarvis-message", ({ payload }) => setMessage(payload));
    return () => { void stop.then((unlisten) => unlisten()); };
  }, []);

  useEffect(() => {
    const start = performance.now();
    intensity.current = () => {
      if (listening) return 1;
      if (!message) return 0;
      if (!message.levels.length || !voice) return .4;
      const index = Math.floor((performance.now() - start) / 40);
      return .35 + (message.levels[index] ?? 0) / 200;
    };
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(null), message.duration);
    return () => window.clearTimeout(timeout);
  }, [message, listening, voice]);

  const info = (caption: string) => setMessage({ caption, duration: 3800, levels: [] });
  const report = () => api.jarvisStatus().catch((e) => info(errorMessage(e)));
  const mute = async (enabled: boolean) => {
    if (await applySettings({ widgetVoice: enabled })) info(enabled ? "Voice on" : "Voice muted");
  };
  const listenOnce = async () => {
    if (listening) return;
    setMessage(null);
    setListening(true);
    try {
      const id = await api.jarvisListen();
      if (!list.current) return;
      switch (id) {
        case 1: case 2: case 3: await report(); break;
        case 4: await api.showMainWindow(); break;
        case 5: {
          const tasks = list.current.parentElement?.querySelector(".widget-list");
          if (tasks) tasks.scrollIntoView({ block: "nearest" });
          else info("Nothing scheduled today");
          break;
        }
        case 6: await api.setWidgetMini(true); break;
        case 7: case 8: await mute(id === 8); break;
        case -3: break;
        case -2: info("Check microphone access"); break;
        case -1: info("Install US English speech in Windows"); break;
        default: info("Try saying “status report”");
      }
    } catch (error) {
      info(errorMessage(error));
    } finally {
      setListening(false);
    }
  };

  const caption = listening ? "Listening…" : message?.caption ??
    (total ? done + " of " + total + " complete" : "No tasks due today");
  const status = voice ? "Speak today’s status" : "Show today’s status";
  const volume = voice ? "Mute voice" : "Unmute voice";

  return (
    <div ref={list} className={mini ? "jarvis jarvis-mini" : "jarvis"} data-tauri-drag-region>
      <button className="orb" title={status} aria-label={status} type="button"
        onClick={() => void report()} disabled={listening}>
        <canvas ref={canvas} aria-hidden="true" />
      </button>
      <div className="jarvis-count" data-tauri-drag-region aria-label={left + " tasks remaining today"}>
        <strong>{left}</strong>
        <span>left</span>
      </div>
      {mini ? (
        <button type="button" className="jarvis-control" aria-label="Expand widget"
          title="Show tasks" onClick={() => void api.setWidgetMini(false)}>
          <Icon name="expand" size={15} />
        </button>
      ) : (
        <div className="jarvis-controls">
          <button className="jarvis-control" type="button" title={volume} aria-label={volume}
            onClick={() => void mute(!voice)}>
            <Icon name={voice ? "voice" : "quiet"} size={15} />
          </button>
          <button className="jarvis-control" type="button" aria-label="Listen for a command"
            title="Listen once · Try “status report”, “open tracker”, “show tasks”, “mini mode” or “mute voice”"
            aria-pressed={listening} disabled={listening} onClick={() => void listenOnce()}>
            <Icon name="mic" size={16} />
          </button>
        </div>
      )}
      <div className="jarvis-caption" role="status" title={caption}>
        {(listening || (!!message?.levels.length && voice)) && <span aria-hidden="true" className="jarvis-wave"><i /><i /><i /><i /><i /></span>}
        {caption}
      </div>
    </div>
  );
}
