import { getStroke } from "perfect-freehand";

/* Brush work for the whole UI, in two media.
   Lines are fine pen-and-brush strokes from perfect-freehand: pressed at the
   start, swelling and thinning, lifted at the end, with a faint halo where
   the ink soaks into the paper.
   Washes are transparent watercolour: several slightly different deformed
   copies of one shape (Tyler Hobbs' layering) so the edge is soft and the
   middle builds up, run through a filter that bleeds the edge and pools a
   little darker pigment just inside it. No grain, no speckle.
   Colour comes from CSS (--ink-fill, --ink-stain), so state stays in CSS. */

export type BrushShape = "frame" | "outline" | "wash" | "dab" | "blot" | "enso" | "dot" | "underline";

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
    smoothing: .7,
    streamline: .4,
    simulatePressure: false,
    start: { taper: options.taperStart ?? 0, cap: true },
    end: { taper: options.taperEnd ?? 0, cap: true },
    last: true,
  }));
}

/* Press, swell, lift: the pressure curve of one unhurried stroke. */
function pressure(t: number, phase: number): number {
  const press = Math.min(1, t / .08);
  const lift = Math.min(1, (1 - t) / .25);
  const swell = .14 * Math.sin(t * 5 + phase) + .06 * Math.sin(t * 13 + phase * 2);
  return Math.max(.12, (.62 + swell) * (.4 + .6 * press) * (.25 + .75 * lift));
}

function normals(points: Flat[]): Flat[] {
  return points.map((_, i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    return [-(by - ay) / length, (bx - ax) / length];
  });
}

/* One hand-held line: drifts gently off the guide path. */
function handLine(path: Flat[], random: Random, drift: number): Point[] {
  const phase = random() * 6;
  const nn = normals(path);
  return path.map(([x, y], i) => {
    const t = i / Math.max(1, path.length - 1);
    const offset = drift * Math.sin(t * 3.4 + phase);
    return [x + nn[i][0] * offset, y + nn[i][1] * offset, pressure(t, phase)];
  });
}

/* A stroke whose tail thins into a few fine hairs as the brush runs dry. */
function hairTail(points: Point[], size: number, random: Random, bodyEnd: number, count: number): string[] {
  const split = Math.max(2, Math.floor(points.length * bodyEnd));
  const out = [stroke(points.slice(0, split + 1), { size, thinning: .55, taperStart: size, taperEnd: size * .8 })];
  const nn = normals(points.map(([x, y]) => [x, y] as Flat));
  for (let i = 0; i < count; i += 1) {
    const offset = ((i + .5) / count - .5) * size * .55;
    const end = split + Math.max(2, Math.floor((points.length - 1 - split) * (.6 + random() * .4)));
    const hair = points.slice(split - 3, end + 1).map(([x, y, p], j, all): Point => {
      const k = split - 3 + j;
      return [x + nn[k][0] * offset, y + nn[k][1] * offset, p * (1 - .5 * j / all.length)];
    });
    const width = size * (.16 + random() * .08);
    out.push(stroke(hair, { size: width, thinning: .4, taperEnd: width * 12 }));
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
      const at = Math.min(.75, Math.max(.25, .5 + gauss(random) * .1));
      const mx = a[0] + (b[0] - a[0]) * at;
      const my = a[1] + (b[1] - a[1]) * at;
      let nx = -(b[1] - a[1]) / (length || 1);
      let ny = (b[0] - a[0]) / (length || 1);
      if (nx * (mx - cx) + ny * (my - cy) < 0) { nx = -nx; ny = -ny; }
      const turn = gauss(random) * .3;
      const push = gauss(random) * length * spread;
      next.push(a, [mx + (nx * Math.cos(turn) - ny * Math.sin(turn)) * push, my + (nx * Math.sin(turn) + ny * Math.cos(turn)) * push]);
    });
    current = next;
  }
  return current;
}

/* Closed smooth path through the points (quadratic curves between midpoints). */
function smoothPath(points: Flat[]): string {
  const mid = (a: Flat, b: Flat) => `${r1((a[0] + b[0]) / 2)} ${r1((a[1] + b[1]) / 2)}`;
  let d = `M${mid(points[points.length - 1], points[0])}`;
  points.forEach((point, i) => {
    d += ` Q${r1(point[0])} ${r1(point[1])} ${mid(point, points[(i + 1) % points.length])}`;
  });
  return `${d} Z`;
}

function layered(base: Flat[], layers: number, opacity: number, spread: number, random: Random, className?: string): string {
  const cls = className ? ` class="${className}"` : "";
  return Array.from({ length: layers }, () => `<path${cls} fill-opacity="${opacity}" d="${smoothPath(deform(base, 2, spread, random))}"/>`).join("");
}

/* A pale watercolour stain round a centre. */
export function stain(cx: number, cy: number, rx: number, ry: number, random: Random, layers = 5, className = "ink-stain"): string {
  const sides = 8;
  const base = deform(Array.from({ length: sides }, (_, i): Flat => {
    const angle = (i / sides) * Math.PI * 2 + random();
    return [cx + Math.cos(angle) * rx * .86, cy + Math.sin(angle) * ry * .86];
  }), 2, .12, random);
  return layered(base, layers, r1(1.6 / layers), .08, random, className);
}

/* Points round a rounded rectangle, clockwise from just after the top-left
   corner, plus where each corner arc starts and ends. */
function roundedRect(width: number, height: number, radius: number, inset: number, spacing = 6): { path: Flat[]; marks: number[] } {
  const left = inset;
  const top = inset;
  const right = width - inset;
  const bottom = height - inset;
  const r = Math.max(0, Math.min(radius, (right - left) / 2, (bottom - top) / 2));
  const path: Flat[] = [];
  const marks: number[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const steps = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / spacing));
    for (let i = 0; i < steps; i += 1) path.push([x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]);
  };
  const arc = (cx: number, cy: number, from: number) => {
    marks.push(path.length);
    const steps = Math.max(2, Math.round(r * 1.57 / spacing));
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
   and down the right, and a bottom stroke that just overruns the corner. */
function boxStrokes(width: number, height: number, radius: number, size: number, random: Random): string[] {
  const { path, marks } = roundedRect(width, height, radius, size);
  const mid = (from: number, to: number) => Math.round((from + to) / 2);
  const brMid = mid(marks[2], marks[3]);
  const blMid = mid(marks[4], marks[5]);
  const tlMid = mid(marks[6], marks[7]);
  const fold = [...path.slice(tlMid - 1), ...path.slice(0, brMid + 1)];
  const bottomLine = extend(path.slice(brMid - 1, blMid + 1).reverse(), 1 + random() * 2);
  const leftLine = path.slice(blMid, tlMid + 2).reverse();
  const options = { size, thinning: .55, taperStart: size * 4, taperEnd: size * 14 };
  return [leftLine, fold, bottomLine].map((line) => stroke(handLine(line, random, .45), options));
}

/* A watercolour wash filling a rounded box: its outline loosened a little,
   laid down in a few transparent passes. */
function boxWash(width: number, height: number, radius: number, random: Random, layers: number, opacity: number): string {
  const spacing = Math.max(4, Math.min(width, height) / 3);
  const base = deform(roundedRect(width, height, radius, 1.5, spacing).path, 1, .05, random);
  return layered(base, layers, opacity, .035, random);
}

function lineGroup(paths: string[]): string {
  return `<g filter="url(#ink-line)">${paths.map((d) => `<path d="${d}"/>`).join("")}</g>`;
}

function washGroup(content: string, height: number): string {
  return `<g filter="url(#${height < 28 ? "ink-wash-sm" : "ink-wash"})">${content}</g>`;
}

const shapes: Record<BrushShape, (width: number, height: number, random: Random, radius: number) => string> = {
  frame: (width, height, random, radius) => lineGroup(boxStrokes(width, height, radius, 1.7, random)),
  outline: (width, height, random) => lineGroup(boxStrokes(width, height, height / 2, 1.5, random)),
  wash: (width, height, random) => washGroup(boxWash(width, height, height / 2, random, 3, .6), height),
  dab: (width, height, random) => washGroup(boxWash(width, height, height / 2, random, 4, .42), height),
  blot: (width, height, random) => washGroup(stain(width / 2, height / 2, width * .5, height * .5, random, 5, "ink-blot"), height),
  enso: (width, height, random) => {
    const size = Math.max(2.4, Math.min(width, height) * .07);
    const radius = Math.min(width, height) / 2 - size;
    const cx = width / 2;
    const cy = height / 2;
    const from = -Math.PI * .62 + (random() - .5) * .3;
    const sweep = Math.PI * 1.84;
    const points: Point[] = Array.from({ length: 56 }, (_, i) => {
      const t = i / 55;
      const angle = from + sweep * t;
      const wobble = 1 + Math.sin(t * 6 + from) * .02;
      return [cx + Math.cos(angle) * radius * wobble, cy + Math.sin(angle) * radius * wobble, Math.max(.25, .95 - .45 * t)];
    });
    return washGroup(stain(cx + radius * .08, cy + radius * .06, radius * 1.02, radius * .94, random, 5), height)
      + lineGroup(hairTail(points, size, random, .74, 3));
  },
  dot: (width, height, random) => washGroup(stain(width / 2, height / 2, width * .55, height * .5, random, 3, "ink-blot"), height),
  underline: (width, height, random) => {
    const phase = random() * 6;
    const points: Point[] = Array.from({ length: 18 }, (_, i) => {
      const t = i / 17;
      return [2 + (width + 2) * t, height * .6 - t * height * .24 + Math.sin(t * 4 + phase) * .3, Math.max(.3, .95 - .4 * t)];
    });
    return lineGroup(hairTail(points, height * .7, random, .66, 3));
  },
};

export function renderBrush(shape: BrushShape, width: number, height: number, seed: number, radius = 16): string {
  return shapes[shape](width, height, seededRandom(seed), radius);
}

/* Shared filters.
   ink-line: the crisp stroke over a faint blurred copy of itself, the halo
   wet ink leaves as it soaks into paper.
   ink-wash: a slow, smooth warp so the edge drifts like wet paint, a soft
   edge, and slightly denser pigment pooled just inside the edge (the shape
   minus its own blur), present along some stretches and not others. */
export const BRUSH_FILTERS = `<svg id="${DEFS_ID}" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>`
  + `<filter id="ink-line" x="-10%" y="-40%" width="120%" height="180%" color-interpolation-filters="sRGB">`
  + `<feGaussianBlur in="SourceGraphic" stdDeviation="1.2" result="halo"/>`
  + `<feComponentTransfer in="halo" result="soak"><feFuncA type="linear" slope=".35"/></feComponentTransfer>`
  + `<feMerge><feMergeNode in="soak"/><feMergeNode in="SourceGraphic"/></feMerge>`
  + `</filter>`
  + washFilter("ink-wash", .022, 5, .9, 4)
  + washFilter("ink-wash-sm", .05, 2, .5, 1.8)
  + `</defs></svg>`;

function washFilter(id: string, drift: number, warp: number, wet: number, rim: number): string {
  return `<filter id="${id}" x="-20%" y="-40%" width="140%" height="180%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency="${drift}" numOctaves="2" seed="4" result="flow"/>`
    + `<feDisplacementMap in="SourceGraphic" in2="flow" scale="${warp}" xChannelSelector="R" yChannelSelector="G" result="drifted"/>`
    + `<feGaussianBlur in="drifted" stdDeviation="${wet}" result="wet"/>`
    + `<feGaussianBlur in="wet" stdDeviation="${rim}" result="spread"/>`
    + `<feComposite in="wet" in2="spread" operator="arithmetic" k2="1" k3="-1" result="rim"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency="${drift * .6}" numOctaves="1" seed="9" result="slow"/>`
    + `<feColorMatrix in="slow" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.8 0 0 0 -.3" result="slowAlpha"/>`
    + `<feComposite in="rim" in2="slowAlpha" operator="in" result="pool"/>`
    + `<feColorMatrix in="pool" type="matrix" values=".86 0 0 0 0  0 .86 0 0 0  0 0 .86 0 0  0 0 0 1.5 0" result="pooled"/>`
    + `<feMerge><feMergeNode in="wet"/><feMergeNode in="pooled"/></feMerge>`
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
