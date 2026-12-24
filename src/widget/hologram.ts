// Geometry is in unit spheres. Each shell has its own orientation, spin and
// precession. Perspective and depth lighting are calculated for every vertex.
type Point = [number, number, number];
type Trace = { points: Point[]; weight: number; light: number };
type Shell = { traces: Trace[]; sparks: Point[]; tilt: number; roll: number; speed: number };
const { sin, cos, PI } = Math;
const tau = PI * 2;

function geometry() {
  let seed = 714;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const shells: Shell[] = [];
  const layer = (tilt: number, roll: number, speed: number) => {
    const shell: Shell = { traces: [], sparks: [], tilt, roll, speed };
    shells.push(shell);
    return shell;
  };
  const polar = (r: number, a: number, z = 0): Point => [r * cos(a), r * sin(a), z];

  // Gimbals with interrupted conducting tracks, radial graduations and contacts.
  for (const [r, tilt, roll, speed] of [
    [1.02, .36, .9, .19], [.95, 1.22, -.59, -.32], [.89, .82, 1.74, .35],
    [.75, 1.03, .22, -.44], [.55, 1.33, 2, .64], [.35, .53, .64, -.69],
    [.255, .26, -.5, 1.12], [.18, .18, .3, -1.37], [.127, .2, 2, .87],
  ] as const) {
    const shell = layer(tilt, roll, speed);
    for (let lane = 0; lane < 3; lane++) {
      const radius = r - lane * .016;
      let a = random();
      const end = a + tau;
      while (a < end) {
        const span = lane === 0 ? .9 + random() : .035 + random() ** 2 * .6;
        const finish = Math.min(end, a + span);
        const points = [polar(radius, a)];
        for (let t = a + .08; t < finish; t += .08) points.push(polar(radius, t));
        points.push(polar(radius, finish));
        const hot = random();
        shell.traces.push({ points, weight: lane === 1 ? .007 + hot ** 4 * .022 : .005,
          light: (.18 + hot ** 3 * .71) * (r < .36 ? 1.5 : 1) });
        if (hot > .65) shell.sparks.push(polar(radius, a));
        a = finish + .017 + random() ** 2 * .23;
      }
    }
    for (let i = 0; i < r * 145; i++) {
      if (i % 23 > 14) continue;
      const a = i * tau / Math.ceil(r * 145);
      shell.traces.push({ points: [polar(r, a), polar(r + (i % 8 ? .02 : .055), a)],
        weight: .006, light: .13 + random() * .52 });
    }
  }
  // Branches follow the surface at varying latitudes and step between radii.
  for (let k = 0; k < 3; k++) {
    const shell = layer(1.15 + k * .45, .28 + k * 2, k === 1 ? .26 : -.175);
    for (let i = 0; i < 64; i++) {
      let a = tau * random();
      let b = Math.asin(1.95 * random() - .975);
      let r = .62 + .37 * random();
      const pos = () => polar(r * cos(b), a, r * sin(b));
      const points = [pos()];
      for (let p = 0; p < 6; p++) {
        if (p % 2) b += (random() - .5) * .22;
        else a += .025 + random() * .13;
        if (random() < .11) r *= .74;
        points.push(pos());
      }
      shell.traces.push({ points, light: .11 + .36 * random(), weight: .0045 + .004 * random() });
      shell.sparks.push(pos());
    }
    for (let i = 0; i < 190; i++) {
      const z = 2 * random() - 1;
      shell.sparks.push(polar(Math.sqrt(1 - z * z), tau * random(), z));
    }
  }
  return shells;
}

function sprite() {
  const glow = document.createElement("canvas");
  glow.width = glow.height = 64;
  const g = glow.getContext("2d");
  if (g) {
    const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "#fffbe8");
    gradient.addColorStop(.09, "#ffe294");
    gradient.addColorStop(.2, "#ff971b96");
    gradient.addColorStop(.48, "#ff640028");
    gradient.addColorStop(1, "#ff500000");
    g.fillStyle = gradient;
    g.fillRect(0, 0, 64, 64);
  }
  return glow;
}

export function hologram(canvas: HTMLCanvasElement, intensity: () => number) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const shells = geometry();
  const glow = sprite();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0, last = 0, time = 0, energy = 0;
  const draw = (ctx: CanvasRenderingContext2D, t: number) => {
    const { width, height } = canvas;
    const radius = Math.min(width * .46, height * .432);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(radius, radius);
    ctx.globalCompositeOperation = "lighter";
    const flare = (x: number, y: number, size: number, brightness: number) => {
      ctx.globalAlpha = Math.min(1, brightness);
      ctx.drawImage(glow, x - size, y - size, size * 2, size * 2);
    };
    const pulse = 1 + .05 * cos(t * 2) + energy * (.35 + .2 * sin(t * 7));
    const haze = ctx.createRadialGradient(0, 0, .08, 0, 0, 1.19);
    haze.addColorStop(0, "#ff790040");
    haze.addColorStop(.5, "#fa680012");
    haze.addColorStop(.81, "#ff810030");
    haze.addColorStop(1, "#f4580000");
    ctx.globalAlpha = 1;
    ctx.fillStyle = haze;
    ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ff931e";
    for (const shell of shells) {
      const spin = t * shell.speed;
      const tilt = shell.tilt + .23 * sin(spin * .57 + shell.roll);
      const roll = shell.roll + spin * .34 + .24 * sin(t * .29);
      const a = cos(spin), b = sin(spin), c = cos(tilt), d = sin(tilt), e = cos(roll), f = sin(roll);
      let x = 0, y = 0, depth = 0;
      const project = ([u, v, w]: Point) => {
        const h = u * a - v * b, k = u * b + v * a;
        const j = k * c - w * d;
        depth = k * d + w * c;
        const scale = 3.9 / (3.9 - depth);
        x = (h * e - j * f) * scale;
        y = (j * e + h * f) * scale;
      };
      for (const line of shell.traces) {
        ctx.beginPath();
        for (const point of line.points) {
          project(point);
          ctx.lineTo(x, y);
        }
        ctx.lineWidth = line.weight * (1.14 + depth * .44);
        ctx.globalAlpha = Math.min(1, line.light * (.94 + depth * .73) * pulse);
        ctx.stroke();
      }
      let i = 0;
      for (const point of shell.sparks) {
        project(point);
        const light = .57 + .43 * sin(31.4 * ++i + t * 1.68 + y * 4);
        const size = i % 9 ? .009 + light * .035 : .053 + light * .085;
        flare(x, y, size * (1 + .34 * depth), (.5 + .43 * depth) * (.3 + light) * pulse);
      }
    }
    flare(0, 0, .45 * pulse, .52);
    flare(0, 0, .129 * pulse, 1);
    // Thin optical glint along the focal plane.
    ctx.scale(1, .024);
    flare(0, 0, 1.65 * pulse, .58);
  };
  function tick(now: number) {
    if (!context || document.hidden) return;
    if (!motion.matches) frame = requestAnimationFrame(tick);
    const elapsed = (now - last) * .001;
    if (last && elapsed < 1 / (energy > .1 ? 45 : 28)) return;
    const dt = Math.min(elapsed, .09);
    last = now;
    energy += (intensity() - energy) * (1 - Math.exp(-dt * 10));
    time += dt * (.86 + .26 * sin(time * .62) + 1.25 * energy);
    draw(context, time);
  }
  function restart() {
    cancelAnimationFrame(frame);
    last = 0;
    const scale = Math.min(2.5, Math.max(2, devicePixelRatio));
    canvas.width = Math.round(canvas.clientWidth * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    if (canvas.width && canvas.height) tick(performance.now());
  }
  const observer = new ResizeObserver(restart);
  observer.observe(canvas);
  document.addEventListener("visibilitychange", restart);
  motion.addEventListener("change", restart);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    document.removeEventListener("visibilitychange", restart);
    motion.removeEventListener("change", restart);
  };
}
