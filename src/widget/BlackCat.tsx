import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import idle from "./idle.webp";
import pet from "./pet.webp";
import celebrate from "./celebrate.webp";
import "./cat.css";

export type CatActions = { celebrate: () => void };
type Reaction = "pet" | "celebrate";
type Clip = "idle" | Reaction;

// Baked at 30 fps by scripts/render-cat.mjs. Only the widget needs these textures.
const frameSize = 224;
const frameTime = 1000 / 30;
const clips = {
  idle: { url: idle, columns: 20, frames: 300, still: 0 },
  pet: { url: pet, columns: 12, frames: 72, still: 34 },
  celebrate: { url: celebrate, columns: 12, frames: 72, still: 23 },
};

function load(url: string) {
  const image = new Image();
  image.src = url;
  return image;
}

// Return through the nearest resting head position before starting a reaction.
// Avoid abruptly cutting from a tilted head to a forward-facing one.
function restingFrame(frame: number) {
  const rests = [0, 17, 78, 97, 157, 215, 249, 289, 300];
  return rests.reduce((a, b) => Math.abs(frame - a) <= Math.abs(frame - b) ? a : b);
}

export const BlackCat = forwardRef<CatActions>(function BlackCat(_, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const react = useRef<(kind: Reaction) => void>(() => {});
  useImperativeHandle(ref, () => ({ celebrate: () => react.current("celebrate") }), []);

  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext("2d");
    if (!surface || !context) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const textures = { idle: load(idle), pet: load(pet), celebrate: load(celebrate) };
    let ready = false;
    let disposed = false;
    let request = 0;
    let clip: Clip = "idle";
    let pending: Reaction | null = null;
    let start = 0;
    let lastClip: Clip | null = null;
    let frame = 0;
    let transition: { from: number; to: number; at: number } | null = null;

    const paint = (index: number) => {
      if (lastClip === clip && index === frame) return;
      const columns = clips[clip].columns;
      const x = (index % columns) * frameSize;
      const y = Math.floor(index / columns) * frameSize;
      context.clearRect(0, 0, frameSize, frameSize);
      context.drawImage(textures[clip], x, y, frameSize, frameSize, 0, 0, frameSize, frameSize);
      if (lastClip !== clip) surface.dataset.mood = clip;
      frame = index;
      lastClip = clip;
    };

    function begin(now: number) {
      clip = pending ?? "idle";
      pending = null;
      start = now;
      transition = null;
    }

    function tick(now: number) {
      request = 0;
      if (disposed || !ready || document.hidden) return;
      if (!start) start = now;
      if (pending && clip === "idle") {
        if (!motion.matches && !transition) {
          transition = { from: frame, to: restingFrame(frame), at: now };
        }
        const duration = transition ? Math.min(200, Math.abs(transition.to - transition.from) * 16) : 0;
        if (transition && now - transition.at < duration) {
          const t = (now - transition.at) / duration;
          paint(Math.round(transition.from + (transition.to - transition.from) * t) % clips.idle.frames);
          request = requestAnimationFrame(tick);
          return;
        }
        begin(now);
      }
      if (clip !== "idle" && now - start >= clips[clip].frames * frameTime) begin(now);
      const current = clips[clip];
      const elapsed = Math.max(0, now - start);
      paint(motion.matches ? current.still : Math.floor(elapsed / frameTime) % current.frames);
      if (!motion.matches || clip !== "idle") request = requestAnimationFrame(tick);
    }

    function wake() {
      if (!request && ready && !disposed && !document.hidden) request = requestAnimationFrame(tick);
    }
    react.current = kind => {
      // Coalesce rapid clicks. A saved task always gets priority over petting.
      if (pending !== "celebrate") pending = kind;
      wake();
    };
    void Promise.all(Object.values(textures).map(image => image.decode())).then(() => {
      ready = true;
      wake();
    }).catch(error => {
      if (!disposed) console.error("Black cat textures could not be decoded", error);
    });
    motion.addEventListener("change", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      disposed = true;
      cancelAnimationFrame(request);
      motion.removeEventListener("change", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  return (
    <button type="button" className="cat-pet" aria-label="Pet the black cat" onClick={() => react.current("pet")}>
      <canvas ref={canvas} width={frameSize} height={frameSize} aria-hidden="true" />
    </button>
  );
});
