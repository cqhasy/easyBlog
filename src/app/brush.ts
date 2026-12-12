import { getStroke } from "perfect-freehand";

/* Brush strokes for the whole UI. Lines are real variable-width strokes from
   perfect-freehand: pressed at the start, wandering, lifted dry, the tail
   splitting into bristles (飞白). Stains are deformed polygons layered at low
   opacity (Tyler Hobbs' watercolor method) and run through a filter that
   pools pigment at the rim. A dry-brush filter gives every line paper tooth.
   Colour comes from CSS (--ink-fill, --ink-stain), so state stays in CSS. */

export type BrushShape = "frame" | "outline" | "swipe" | "dab" | "blot" | "enso" | "dot" | "underline";

type Point = [number, number, number];
type Flat = [number, number];
type Random = () => number;

type StrokeOptions = {
  size: number;
  thinning?: number;
  taperStart?: number;
  taperEnd?: number;
};

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFS_ID = "ink-brush-defs";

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

function gauss(random: Random): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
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
  const press = t < .05 ? 1.15 - t * 2 : 1;
  const lift = Math.min(1, (1 - t) / .22);
  const wander = .16 * Math.sin(t * 7 + phase) + .08 * Math.sin(t * 23 + phase * 2) + (random() - .5) * .08;
  return Math.max(.1, Math.min(1, (.6 + wander) * press * (.3 + .7 * lift)));
}

function normals(points: Flat[]): Flat[] {
  return points.map((_, i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    return [-(by - ay) / length, (bx - ax) / length];
  });
}

/* One hand-held line: drifts off the guide path a little and gets a
   press-wander-lift pressure curve. */
function handLine(path: Flat[], random: Random, drift: number): Point[] {
  const phase = random() * 6;
  const nn = normals(path);
  return path.map(([x, y], i) => {
    const t = i / Math.max(1, path.length - 1);
    const offset = drift * (Math.sin(t * 5 + phase) * .7 + Math.sin(t * 13 + phase * 1.7) * .3);
    return [x + nn[i][0] * offset, y + nn[i][1] * offset, pressure(t, random, phase)];
  });
}

/* A stroke whose tail splits into separate bristles that run out of ink at
   different lengths. */
function bristleStroke(points: Point[], size: number, random: Random, bodyEnd = .72, count = 6): string[] {
  const split = Math.max(2, Math.floor(points.length * bodyEnd));
  const out = [stroke(points.slice(0, split + 1), { size, thinning: .45, taperStart: size * .2, taperEnd: size * .35 })];
  const nn = normals(points.map(([x, y]) => [x, y] as Flat));
  for (let i = 0; i < count; i += 1) {
    const offset = ((i + .5) / count - .5) * size * .8 + gauss(random) * size * .04;
    const end = split + Math.max(2, Math.floor((points.length - 1 - split) * (.45 + random() * .55)));
    const bristle = points.slice(split - 2, end + 1).map(([x, y, p], j, all): Point => {
      const k = split - 2 + j;
      return [x + nn[k][0] * offset, y + nn[k][1] * offset, p * (1 - .6 * j / all.length)];
    });
    const width = size * (.1 + random() * .1);
    out.push(stroke(bristle, { size: width, thinning: .5, taperEnd: width * 8 }));
  }
  return out;
}

/* Hobbs deformation: split every edge at a jittered midpoint and push it
   outwards by a Gaussian amount scaled to the edge length. */
function deform(polygon: Flat[], depth: number, spread: number, random: Random): Flat[] {
  let current = polygon;
  for (let round = 0; round < depth; round += 1) {
    const cx = current.reduce((sum, p) => sum + p[0], 0) / current.length;
    const cy = current.reduce((sum, p) => sum + p[1], 0) / current.length;
    const next: Flat[] = [];
    current.forEach((a, i) => {
      const b = current[(i + 1) % current.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const at = Math.min(.8, Math.max(.2, .5 + gauss(random) * .12));
      const mx = a[0] + (b[0] - a[0]) * at;
      const my = a[1] + (b[1] - a[1]) * at;
      let nx = -(b[1] - a[1]) / (length || 1);
      let ny = (b[0] - a[0]) / (length || 1);
      if (nx * (mx - cx) + ny * (my - cy) < 0) { nx = -nx; ny = -ny; }
      const turn = gauss(random) * .35;
      const push = Math.abs(gauss(random)) * length * spread;
      next.push(a, [mx + (nx * Math.cos(turn) - ny * Math.sin(turn)) * push, my + (nx * Math.sin(turn) + ny * Math.cos(turn)) * push]);
    });
    current = next;
  }
  return current;
}

function polygonPath(points: Flat[]): string {
  return `M${points.map(([x, y]) => `${r1(x)} ${r1(y)}`).join(" L")} Z`;
}

/* A pale stain: a few deformed copies of one base shape, so the edge is soft
   where they disagree and the middle builds up. */
export function stain(cx: number, cy: number, rx: number, ry: number, random: Random, layers = 4, className = "ink-stain"): string {
  const sides = 9;
  const shrink = .78;
  const base = deform(Array.from({ length: sides }, (_, i): Flat => {
    const angle = (i / sides) * Math.PI * 2 + random();
    return [cx + Math.cos(angle) * rx * shrink, cy + Math.sin(angle) * ry * shrink];
  }), 3, .16, random);
  return Array.from({ length: layers }, () => `<path class="${className}" fill-opacity="${r1(.9 / layers + .12)}" d="${polygonPath(deform(base, 2, .1, random))}"/>`).join("");
}

/* Points round a rounded rectangle, clockwise from just after the top-left
   corner, plus where each corner arc starts. */
function roundedRect(width: number, height: number, radius: number, inset: number): { path: Flat[]; marks: number[] } {
  const left = inset;
  const top = inset;
  const right = width - inset;
  const bottom = height - inset;
  const r = Math.max(0, Math.min(radius, (right - left) / 2, (bottom - top) / 2));
  const path: Flat[] = [];
  const marks: number[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const steps = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 6));
    for (let i = 0; i < steps; i += 1) path.push([x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]);
  };
  const arc = (cx: number, cy: number, from: number) => {
    marks.push(path.length);
    const steps = Math.max(3, Math.round(r / 2.5));
    for (let i = 0; i < steps; i += 1) {
      const angle = from + (Math.PI / 2) * i / steps;
      path.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }
    marks.push(path.length);
  };
  line(left + r, top, right - r, top);
  arc(right - r, top + r, -Math.PI / 2);
  line(right, top + r, right, bottom - r);
  arc(right - r, bottom - r, 0);
  line(right - r, bottom, left + r, bottom);
  arc(left + r, bottom - r, Math.PI / 2);
  line(left, bottom - r, left, top + r);
  arc(left + r, top + r, Math.PI);
  return { path, marks };
}

function extend(path: Flat[], by: number): Flat[] {
  if (path.length < 2 || by <= 0) return path;
  const [ax, ay] = path[path.length - 2];
  const [bx, by2] = path[path.length - 1];
  const length = Math.hypot(bx - ax, by2 - ay) || 1;
  return [...path, [bx + (bx - ax) / length * by, by2 + (by2 - ay) / length * by]];
}

/* A box drawn the way a painter draws one: a left stroke, a 横折 over the top
   and down the right, and a bottom stroke that overruns the corner. */
function boxStrokes(width: number, height: number, radius: number, size: number, random: Random): string[] {
  const { path, marks } = roundedRect(width, height, radius, size * .7);
  const mid = (from: number, to: number) => Math.round((from + to) / 2);
  const brMid = mid(marks[2], marks[3]);
  const blMid = mid(marks[4], marks[5]);
  const tlMid = mid(marks[6], marks[7]);
  const fold = [...path.slice(tlMid - 1), ...path.slice(0, brMid + 1)];
  const bottomLine = extend(path.slice(brMid - 1, blMid + 1).reverse(), 2 + random() * 4);
  const leftLine = extend(path.slice(blMid, tlMid + 2).reverse(), random() * 3);
  const options = { size, thinning: .62, taperStart: size * 2, taperEnd: size * 10 };
  return [leftLine, fold, bottomLine].map((line) => stroke(handLine(line, random, .8), options));
}

function dryGroup(paths: string[]): string {
  return `<g filter="url(#ink-dry)">${paths.map((d) => `<path d="${d}"/>`).join("")}</g>`;
}

function poolGroup(content: string, height: number): string {
  return `<g filter="url(#${height < 28 ? "ink-pool-sm" : "ink-pool"})">${content}</g>`;
}

const shapes: Record<BrushShape, (width: number, height: number, random: Random, radius: number) => string> = {
  frame: (width, height, random, radius) => dryGroup(boxStrokes(width, height, radius, 2.6, random)),
  outline: (width, height, random) => dryGroup(boxStrokes(width, height, height / 2, 2.1, random)),
  swipe: (width, height, random) => {
    const size = height * .9;
    const start = size * .42;
    const end = width + size * .3;
    const phase = random() * 6;
    const points: Point[] = Array.from({ length: 26 }, (_, i) => {
      const t = i / 25;
      const y = height / 2 + Math.sin(t * 2.6 + phase) * height * .04 - (t < .06 ? (.06 - t) * height * .8 : 0);
      return [start + (end - start) * t, y, Math.min(1, .95 - .15 * t + .06 * Math.sin(t * 9 + phase))];
    });
    return dryGroup(bristleStroke(points, size, random, .82, 7));
  },
  dab: (width, height, random) => {
    const size = height * .92;
    const start = Math.min(size * .5, width / 2);
    const end = Math.max(width - size * .4, start + 1);
    const points: Point[] = Array.from({ length: 12 }, (_, i) => {
      const t = i / 11;
      return [start + (end - start) * t, height / 2 + gauss(random) * height * .03, .85 - .2 * t];
    });
    return poolGroup(`<path d="${stroke(points, { size, thinning: .25, taperEnd: size * .8 })}"/>`, height);
  },
  blot: (width, height, random) => poolGroup(stain(width / 2, height / 2, width * .5, height * .5, random, 4, "ink-blot"), height),
  enso: (width, height, random) => {
    const size = Math.max(3, Math.min(width, height) * .09);
    const radius = Math.min(width, height) / 2 - size * .8;
    const cx = width / 2;
    const cy = height / 2;
    const from = -Math.PI * .62 + (random() - .5) * .3;
    const sweep = Math.PI * 1.86;
    const points: Point[] = Array.from({ length: 56 }, (_, i) => {
      const t = i / 55;
      const angle = from + sweep * t;
      const wobble = 1 + Math.sin(t * 7 + from) * .03;
      return [cx + Math.cos(angle) * radius * wobble, cy + Math.sin(angle) * radius * wobble, Math.max(.2, 1 - .5 * t)];
    });
    return poolGroup(stain(cx + radius * .1, cy + radius * .08, radius * 1.05, radius * .95, random, 4), height)
      + dryGroup(bristleStroke(points, size, random, .7, 5));
  },
  dot: (width, height, random) => {
    const size = Math.min(width, height) * .9;
    const tilt = (random() - .5) * .3;
    return dryGroup([stroke([
      [width * .36, height * (.44 - tilt), .7],
      [width * .5, height * .5, 1],
      [width * .64, height * (.56 + tilt), .55],
    ], { size, thinning: .4 })]);
  },
  underline: (width, height, random) => {
    const points: Point[] = Array.from({ length: 16 }, (_, i) => {
      const t = i / 15;
      return [2 + (width + 4) * t, height * .62 - t * height * .28 + gauss(random) * .2, Math.max(.3, 1 - .35 * t)];
    });
    return dryGroup(bristleStroke(points, height * .78, random, .62, 4));
  },
};

export function renderBrush(shape: BrushShape, width: number, height: number, seed: number, radius = 16): string {
  return shapes[shape](width, height, seededRandom(seed), radius);
}

/* Shared filters. ink-dry roughens edges along paper fibres and lets the
   paper's tooth break the ink. ink-pool bleeds a stain's edge, pools darker
   pigment just inside it (the shape minus its own blur, gated by slow noise
   so it comes and goes) and granulates the body. */
export const BRUSH_FILTERS = `<svg id="${DEFS_ID}" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>`
  + `<filter id="ink-dry" x="-10%" y="-30%" width="120%" height="160%" color-interpolation-filters="sRGB">`
  + `<feTurbulence type="fractalNoise" baseFrequency=".09" numOctaves="2" seed="5" result="fibre"/>`
  + `<feDisplacementMap in="SourceGraphic" in2="fibre" scale="2.6" xChannelSelector="R" yChannelSelector="G" result="rough"/>`
  + `<feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="2" seed="2" result="tooth"/>`
  + `<feColorMatrix in="tooth" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  2.8 0 0 0 -.62" result="toothAlpha"/>`
  + `<feComposite in="rough" in2="toothAlpha" operator="in"/>`
  + `</filter>`
  + poolFilter("ink-pool", 6, .05, .7, 3.2)
  + poolFilter("ink-pool-sm", 2.4, .12, .35, 1.4)
  + `</defs></svg>`;

function poolFilter(id: string, bleed: number, fibre: number, wet: number, rim: number): string {
  return `<filter id="${id}" x="-20%" y="-30%" width="140%" height="160%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency="${fibre}" numOctaves="3" seed="4" result="fibre"/>`
    + `<feDisplacementMap in="SourceGraphic" in2="fibre" scale="${bleed}" xChannelSelector="R" yChannelSelector="G" result="bled"/>`
    + `<feGaussianBlur in="bled" stdDeviation="${wet}" result="wet"/>`
    + `<feGaussianBlur in="wet" stdDeviation="${rim}" result="spread"/>`
    + `<feComposite in="wet" in2="spread" operator="arithmetic" k2="1" k3="-1" result="rim"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".02" numOctaves="2" seed="9" result="slow"/>`
    + `<feColorMatrix in="slow" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  3 0 0 0 -.7" result="slowAlpha"/>`
    + `<feComposite in="rim" in2="slowAlpha" operator="in" result="pool"/>`
    + `<feColorMatrix in="pool" type="matrix" values=".8 0 0 0 0  0 .8 0 0 0  0 0 .8 0 0  0 0 0 2.4 0" result="darkPool"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="3" result="grain"/>`
    + `<feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 .4" result="grainAlpha"/>`
    + `<feComposite in="wet" in2="grainAlpha" operator="in" result="body"/>`
    + `<feMerge><feMergeNode in="body"/><feMergeNode in="darkPool"/></feMerge>`
    + `</filter>`;
}

export function mountBrushFilters(doc: Document = document): void {
  if (doc.getElementById(DEFS_ID)) return;
  const holder = doc.createElement("div");
  holder.innerHTML = BRUSH_FILTERS;
  if (holder.firstElementChild) doc.body.append(holder.firstElementChild);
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
const UNDERLINE_BOX: [number, number] = [60, 9];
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
  mountBrushFilters(root.ownerDocument);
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
