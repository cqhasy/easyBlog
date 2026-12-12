import { getStroke } from "perfect-freehand";

/* Brush strokes for the whole UI. Every shape is a real variable-width stroke
   from perfect-freehand (pressure rises at the press, wanders, and lifts off
   dry), filled with a colour from CSS so hover and state changes stay in the
   stylesheet. */

export type BrushShape = "frame" | "outline" | "swipe" | "dab" | "blot" | "enso" | "dot" | "underline";

type Point = [number, number, number];
type Random = () => number;

type StrokeOptions = {
  size: number;
  thinning?: number;
  taperStart?: number;
  taperEnd?: number;
};

const SVG_NS = "http://www.w3.org/2000/svg";

export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFrom(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

const r1 = (value: number) => Math.round(value * 10) / 10;

function outlineToPath(outline: number[][]): string {
  if (outline.length < 3) return "";
  const parts = [`M${r1(outline[0][0])} ${r1(outline[0][1])} Q`];
  for (let i = 0; i < outline.length; i += 1) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    parts.push(`${r1(x0)} ${r1(y0)} ${r1((x0 + x1) / 2)} ${r1((y0 + y1) / 2)}`);
  }
  return `${parts.join(" ")} Z`;
}

export function stroke(points: Point[], options: StrokeOptions): string {
  return outlineToPath(getStroke(points, {
    size: options.size,
    thinning: options.thinning ?? .6,
    smoothing: .62,
    streamline: .35,
    simulatePressure: false,
    start: { taper: options.taperStart ?? 0, cap: true },
    end: { taper: options.taperEnd ?? 0, cap: true },
    last: true,
  }));
}

/* Press, wander, lift: the pressure curve of one unhurried stroke. */
function pressure(t: number, random: Random, phase: number): number {
  const press = Math.min(1, t / .06);
  const lift = Math.min(1, (1 - t) / .18);
  const wander = .12 * Math.sin(t * 9 + phase) + (random() - .5) * .06;
  return Math.max(.08, Math.min(1, (.62 + wander) * (.35 + .65 * press) * (.25 + .75 * lift)));
}

/* Points round a rounded rectangle, clockwise from just after the top-left
   corner, overshooting the start so the stroke closes like a real one. */
function roundedRect(width: number, height: number, radius: number, inset: number, random: Random): Point[] {
  const left = inset;
  const top = inset;
  const right = width - inset;
  const bottom = height - inset;
  const r = Math.max(0, Math.min(radius, (right - left) / 2, (bottom - top) / 2));
  const path: [number, number][] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const steps = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 7));
    for (let i = 0; i < steps; i += 1) path.push([x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]);
  };
  const arc = (cx: number, cy: number, from: number) => {
    const steps = Math.max(3, Math.round(r / 3));
    for (let i = 0; i < steps; i += 1) {
      const angle = from + (Math.PI / 2) * i / steps;
      path.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }
  };
  line(left + r, top, right - r, top);
  arc(right - r, top + r, -Math.PI / 2);
  line(right, top + r, right, bottom - r);
  arc(right - r, bottom - r, 0);
  line(right - r, bottom, left + r, bottom);
  arc(left + r, bottom - r, Math.PI / 2);
  line(left, bottom - r, left, top + r);
  arc(left + r, top + r, Math.PI);
  const overshoot = Math.max(3, Math.round(path.length * .04));
  const loop = [...path, ...path.slice(0, overshoot)];
  const phase = random() * 6;
  const sway = .5 + random() * .5;
  return loop.map(([x, y], i) => {
    const t = i / (loop.length - 1);
    const drift = Math.sin(t * Math.PI * 6 + phase) * sway;
    const inward = i >= path.length ? 1.2 * ((i - path.length) / overshoot) : 0;
    return [x + drift * .6, y + drift * .4 + inward, pressure(t, random, phase)];
  });
}

const shapes: Record<BrushShape, (width: number, height: number, random: Random, radius: number) => string[]> = {
  frame: (width, height, random, radius) => [stroke(roundedRect(width, height, radius, 1.4, random), { size: 2.4, thinning: .55, taperStart: 6, taperEnd: 40 })],
  outline: (width, height, random) => [stroke(roundedRect(width, height, height / 2, 1.2, random), { size: 2, thinning: .5, taperStart: 4, taperEnd: 24 })],
  swipe: (width, height, random) => {
    const size = height * .94;
    const start = size * .5;
    const end = width - size * .22;
    const phase = random() * 6;
    const points: Point[] = Array.from({ length: 18 }, (_, i) => {
      const t = i / 17;
      return [start + (end - start) * t, height / 2 + Math.sin(t * 3 + phase) * height * .03, .82 + .14 * Math.sin(t * Math.PI) - .3 * t * t];
    });
    return [stroke(points, { size, thinning: .32, taperStart: 2, taperEnd: size * 1.3 })];
  },
  dab: (width, height, random) => {
    const size = height * .96;
    const start = Math.min(size * .5, width / 2);
    const end = Math.max(width - size * .35, start + 1);
    const points: Point[] = Array.from({ length: 10 }, (_, i) => {
      const t = i / 9;
      return [start + (end - start) * t, height / 2 + (random() - .5) * height * .05, .8 - .25 * t];
    });
    return [stroke(points, { size, thinning: .28, taperEnd: size * .9 })];
  },
  blot: (width, height, random) => {
    const radius = Math.min(width, height) / 2;
    const cx = width / 2;
    const cy = height / 2;
    const phase = random() * 6;
    const points: Point[] = Array.from({ length: 22 }, (_, i) => {
      const angle = phase + (i / 21) * Math.PI * 2.1;
      return [cx + Math.cos(angle) * radius * .42, cy + Math.sin(angle) * radius * .42, .7 + .2 * Math.sin(i * .9)];
    });
    return [stroke(points, { size: radius * 1.12, thinning: .2 })];
  },
  enso: (width, height, random) => {
    const size = Math.max(3, Math.min(width, height) * .08);
    const radius = Math.min(width, height) / 2 - size;
    const cx = width / 2;
    const cy = height / 2;
    const from = -Math.PI * .62 + (random() - .5) * .3;
    const sweep = Math.PI * 1.82;
    const points: Point[] = Array.from({ length: 48 }, (_, i) => {
      const t = i / 47;
      const angle = from + sweep * t;
      const wobble = 1 + Math.sin(t * 7 + from) * .025;
      return [cx + Math.cos(angle) * radius * wobble, cy + Math.sin(angle) * radius * wobble, .95 - .55 * t];
    });
    return [stroke(points, { size, thinning: .7, taperStart: size, taperEnd: radius * 2.2 })];
  },
  dot: (width, height, random) => {
    const size = Math.min(width, height) * .82;
    const tilt = (random() - .5) * .3;
    return [stroke([
      [width * .38, height * (.46 - tilt), .7],
      [width * .5, height * .5, .95],
      [width * .62, height * (.54 + tilt), .6],
    ], { size, thinning: .4 })];
  },
  underline: (width, height, random) => {
    const points: Point[] = Array.from({ length: 12 }, (_, i) => {
      const t = i / 11;
      return [3 + (width - 6) * t, height * .62 - t * height * .25 + (random() - .5) * .4, .9 - .45 * t];
    });
    return [stroke(points, { size: height * .72, thinning: .65, taperStart: 2, taperEnd: width * .5 })];
  },
};

export function renderBrush(shape: BrushShape, width: number, height: number, seed: number, radius = 16): string {
  return shapes[shape](width, height, seededRandom(seed), radius).map((d) => `<path d="${d}"/>`).join("");
}

/* Elements drawn the same way everywhere. Buttons are not listed: each
   button variant names its own shape in CSS through --ink-shape. */
const FIXED_SHAPES: [string, BrushShape][] = [
  [[
    ".dashboard-overview", ".dashboard-source-row", ".settings-list", ".settings-rows", ".account-identity", ".account-rows",
    ".workbench-status", ".changes-toolbar", ".resource-overview", ".editor-section", ".focused-advanced",
    ".history-event-content", ".history-action-menu", ".initialization-preview", ".sources-error", ".editor-error",
    ".changes-message", ".dashboard-message", ".startup-screen > section", "dialog.resource-action-dialog",
    "dialog[data-publish-dialog]", "dialog[data-rollback-dialog]",
  ].join(", "), "frame"],
  [[
    ".change-kind", ".history-change-kind", ".publication-state", ".resource-list-state", ".resource-scope-state", ".resource-fact-status",
  ].join(", "), "dab"],
  [".resource-list-icon, .resource-dialog-icon", "blot"],
  [".dashboard-summary-ring", "enso"],
  [".dashboard-source-mark", "dot"],
  ["h1", "underline"],
];
const UNDERLINE_BOX: [number, number] = [56, 8];
const CANDIDATES = ["button", ...FIXED_SHAPES.map(([selector]) => selector)].join(", ");
const SHAPES = new Set<string>(Object.keys(shapes));

function shapeOf(element: HTMLElement): BrushShape | null {
  for (const [selector, shape] of FIXED_SHAPES) {
    if (element.matches(selector)) return shape;
  }
  if (element.tagName !== "BUTTON") return null;
  const declared = getComputedStyle(element).getPropertyValue("--ink-shape").trim();
  return SHAPES.has(declared) ? declared as BrushShape : null;
}

function paint(element: HTMLElement, force = false): void {
  const shape = shapeOf(element);
  let svg = element.querySelector<SVGSVGElement>(":scope > svg.ink-stroke");
  if (!shape) {
    svg?.remove();
    delete element.dataset.ink;
    delete element.dataset.inkKey;
    return;
  }
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (!width || !height) return;
  const key = `${shape}:${width}x${height}`;
  if (svg && !force && element.dataset.inkKey === key) return;
  const [boxWidth, boxHeight] = shape === "underline" ? UNDERLINE_BOX : [width, height];
  if (!svg) {
    svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "ink-stroke");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    element.prepend(svg);
  }
  svg.setAttribute("viewBox", `0 0 ${boxWidth} ${boxHeight}`);
  const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 16;
  svg.innerHTML = renderBrush(shape, boxWidth, boxHeight, seedFrom(`${element.className}|${(element.textContent ?? "").slice(0, 32)}`), radius);
  element.dataset.ink = shape;
  element.dataset.inkKey = key;
}

/* Watches the app: new elements get a stroke once they have a size, resizes
   redraw it, and state attributes that can change a button's variant
   re-evaluate its shape. */
export function mountBrush(root: HTMLElement): () => void {
  const observed = new Set<HTMLElement>();
  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) paint(entry.target as HTMLElement);
  });
  let queued = false;
  const scan = () => {
    queued = false;
    for (const element of observed) {
      if (!element.isConnected) {
        resize.unobserve(element);
        observed.delete(element);
      }
    }
    root.querySelectorAll<HTMLElement>(CANDIDATES).forEach((element) => {
      if (observed.has(element)) return;
      observed.add(element);
      resize.observe(element);
    });
  };
  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof HTMLElement && observed.has(record.target)) {
        paint(record.target, true);
      } else if (record.type === "childList") {
        const target = record.target;
        if (target instanceof HTMLElement && observed.has(target) && !target.querySelector(":scope > svg.ink-stroke")) paint(target, true);
      }
    }
    if (!queued) {
      queued = true;
      requestAnimationFrame(scan);
    }
  });
  mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-current", "aria-selected", "aria-expanded", "open", "disabled"] });
  scan();
  return () => {
    mutations.disconnect();
    resize.disconnect();
  };
}
