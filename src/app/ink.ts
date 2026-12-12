type Point = [number, number];

type WashOptions = {
  id: string;
  warp: number;
  scale: number;
  rim: number;
  bloom: number;
  bloomGain: number;
  bloomBias: number;
  seed: number;
  region?: string;
};

export type InkIllustration = "publish" | "clear" | "history";

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (value: number) => String(Math.round(value * 10) / 10);

/* A watercolor wash: warp the edge, pool darker pigment along it, and let the
   body bloom unevenly. Colour-agnostic, so one filter serves every paint. */
function washFilter(options: WashOptions): string {
  const region = options.region ?? 'x="-10%" y="-10%" width="120%" height="120%"';
  return `<filter id="${options.id}" ${region} color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency="${options.warp}" numOctaves="3" seed="${options.seed}" result="warp"/>`
    + `<feDisplacementMap in="SourceGraphic" in2="warp" scale="${options.scale}" xChannelSelector="R" yChannelSelector="G" result="shape"/>`
    + `<feMorphology in="shape" operator="erode" radius="${options.rim}" result="core"/>`
    + `<feComposite in="shape" in2="core" operator="out" result="rim"/>`
    + `<feGaussianBlur in="rim" stdDeviation="${n(options.rim * .35)}" result="rimSoft"/>`
    + `<feColorMatrix in="rimSoft" type="matrix" values=".8 0 0 0 0  0 .74 0 0 0  0 0 .77 0 0  0 0 0 .85 0" result="rimInk"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency="${options.bloom}" numOctaves="3" seed="${options.seed + 7}" result="bloom"/>`
    + `<feColorMatrix in="bloom" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${options.bloomGain} 0 0 0 ${options.bloomBias}" result="bloomMask"/>`
    + `<feComposite in="shape" in2="bloomMask" operator="in" result="body"/>`
    + `<feMerge><feMergeNode in="body"/><feMergeNode in="rimInk"/></feMerge>`
    + `</filter>`;
}

/* A pencil or pen line: a slight tremor plus dry-brush gaps. */
function lineFilter(id: string, scale: number, region: string): string {
  return `<filter id="${id}" ${region} color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency=".03" numOctaves="2" seed="21" result="warp"/>`
    + `<feDisplacementMap in="SourceGraphic" in2="warp" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="shape"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="2" seed="2" result="dry"/>`
    + `<feColorMatrix in="dry" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.7 0 0 0 .2" result="dryMask"/>`
    + `<feComposite in="shape" in2="dryMask" operator="in"/>`
    + `</filter>`;
}

export function renderInkFilters(): string {
  return `<svg class="ink-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>`
    + washFilter({ id: "ink-wash", warp: .04, scale: 5, rim: 1.2, bloom: .05, bloomGain: .4, bloomBias: .8, seed: 4 })
    + washFilter({ id: "ink-sheet", warp: .009, scale: 14, rim: 2.4, bloom: .012, bloomGain: .2, bloomBias: .9, seed: 31, region: 'x="-3%" y="-3%" width="106%" height="106%"' })
    + lineFilter("ink-line", 4, 'x="-6%" y="-6%" width="112%" height="112%"')
    + lineFilter("ink-thread", 3, 'x="-500%" y="-2%" width="1100%" height="104%"')
    + `<filter id="ink-brush" x="-6%" y="-80%" width="112%" height="260%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency=".012 .35" numOctaves="2" seed="7" result="streak"/>`
    + `<feDisplacementMap in="SourceGraphic" in2="streak" scale="7" xChannelSelector="R" yChannelSelector="G" result="shape"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".015 .9" numOctaves="2" seed="5" result="bristle"/>`
    + `<feColorMatrix in="bristle" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  2.4 0 0 0 -.15" result="bristleMask"/>`
    + `<feComposite in="shape" in2="bristleMask" operator="in"/>`
    + `</filter>`
    + `</defs></svg>`;
}

/* An irregular closed wash shape: jittered radii joined by quadratic curves. */
function blobPath(cx: number, cy: number, radius: number, random: () => number, squash = .8): string {
  const points: Point[] = Array.from({ length: 9 }, (_, i) => {
    const angle = (i / 9) * Math.PI * 2;
    const r = radius * (.86 + random() * .28);
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r * squash];
  });
  const mid = (a: Point, b: Point) => `${n((a[0] + b[0]) / 2)} ${n((a[1] + b[1]) / 2)}`;
  let d = `M${mid(points[points.length - 1], points[0])}`;
  points.forEach((point, i) => {
    d += ` Q${n(point[0])} ${n(point[1])} ${mid(point, points[(i + 1) % points.length])}`;
  });
  return `${d} Z`;
}

/* Lines are plotted point by point with a small hand tremor. */
function handLine(from: Point, to: Point, random: () => number): string {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const steps = Math.max(2, Math.round(length / 24));
  const normalX = -(to[1] - from[1]) / (length || 1);
  const normalY = (to[0] - from[0]) / (length || 1);
  let d = `M${n(from[0])} ${n(from[1])}`;
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const wobble = step === steps ? 0 : (random() - .5) * .9;
    d += ` L${n(from[0] + (to[0] - from[0]) * t + normalX * wobble)} ${n(from[1] + (to[1] - from[1]) * t + normalY * wobble)}`;
  }
  return d;
}

/* The backdrop is a quiet desk: warm paper, a few pale washes pooled at the
   edges, and grain. It carries mood only; anything with meaning belongs in
   the content as an illustration. */
export function renderInkScene(): string {
  const random = seeded(17);
  const washes = [
    blobPath(1460, 980, 420, random, .7),
    blobPath(1540, 120, 220, random),
    blobPath(-40, 1010, 260, random, .6),
  ];
  const defs = `<defs>`
    + `<linearGradient id="scene-paper-tone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbf4ec"/><stop offset="1" stop-color="#f5e3d9"/></linearGradient>`
    + washFilter({ id: "scene-wash", warp: .005, scale: 30, rim: 3, bloom: .02, bloomGain: .6, bloomBias: .55, seed: 3 })
    + `<filter id="scene-grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency=".004" numOctaves="3" seed="19" result="broad"/>`
    + `<feColorMatrix in="broad" type="matrix" values="0 0 0 0 1  0 0 0 0 .97  0 0 0 0 .94  .9 0 0 0 -.36" result="bloom"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="8" result="fine"/>`
    + `<feColorMatrix in="fine" type="matrix" values="0 0 0 0 .29  0 0 0 0 .17  0 0 0 0 .22  .5 0 0 0 -.2" result="fiber"/>`
    + `<feMerge><feMergeNode in="bloom"/><feMergeNode in="fiber"/></feMerge>`
    + `</filter>`
    + `</defs>`;
  const paints = ["#f1c4b8", "#f4d2c7", "#f3cfc3"];
  const washLayer = washes.map((d, i) => `<path d="${d}" fill="${paints[i]}" opacity=".8" filter="url(#scene-wash)"/>`).join("");

  return `<svg viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">`
    + defs
    + `<rect width="1600" height="1000" fill="url(#scene-paper-tone)"/>`
    + washLayer
    + `<rect width="1600" height="1000" filter="url(#scene-grain)"/>`
    + `</svg>`;
}

function manuscript(x: number, y: number, random: () => number): string {
  const outline = `M${x} ${y} H${x + 40} L${x + 52} ${y + 12} V${y + 66} H${x} Z`;
  const rows = [16, 26, 34, 42, 50].map((offset, i) => {
    const length = i === 0 ? 22 : 30 + random() * 10;
    return { d: handLine([x + 8, y + offset], [x + 8 + Math.min(length, 36), y + offset], random), title: i === 0 };
  });
  return `<g transform="rotate(-5 ${x + 26} ${y + 33})">`
    + `<path class="ink-ill-paper" d="${outline}" filter="url(#ink-wash)"/>`
    + `<g filter="url(#ink-line)"><path class="ink-ill-line" d="${outline} M${x + 40} ${y} V${y + 12} H${x + 52}"/>`
    + rows.map((row) => `<path class="${row.title ? "ink-ill-accent" : "ink-ill-line ink-ill-fine"}" d="${row.d}"/>`).join("")
    + `</g></g>`;
}

const illustrations: Record<InkIllustration, () => string> = {
  /* A manuscript travels along an ink trail and lands as a commit. */
  publish: () => {
    const random = seeded(71);
    const trail = `M98 70 Q130 46 168 64`;
    return `<path class="ink-ill-wash" d="${blobPath(64, 70, 54, random)}" filter="url(#ink-wash)"/>`
      + `<path class="ink-ill-wash ink-ill-faint" d="${blobPath(190, 66, 30, random)}" filter="url(#ink-wash)"/>`
      + manuscript(36, 36, random)
      + `<g filter="url(#ink-line)">`
      + `<path class="ink-ill-trail" d="${trail}"/>`
      + `<path class="ink-ill-line" d="${handLine([190, 16], [190, 116], random)} M190 98 Q212 92 212 72 Q212 46 190 34"/>`
      + `<circle class="ink-ill-hollow" cx="190" cy="34" r="5"/><circle class="ink-ill-hollow" cx="190" cy="98" r="5"/><circle class="ink-ill-hollow" cx="212" cy="72" r="4"/>`
      + `<circle class="ink-ill-dot" cx="190" cy="66" r="7"/>`
      + `</g>`;
  },
  /* Everything is already published: a manuscript with a check. */
  clear: () => {
    const random = seeded(73);
    return `<path class="ink-ill-wash" d="${blobPath(120, 70, 62, random)}" filter="url(#ink-wash)"/>`
      + manuscript(94, 34, random)
      + `<g filter="url(#ink-line)"><path class="ink-ill-check" d="M134 88 L143 97 L162 74"/></g>`;
  },
  /* No releases yet: an empty commit line waiting for its first entry. */
  history: () => {
    const random = seeded(79);
    return `<path class="ink-ill-wash" d="${blobPath(60, 68, 36, random)}" filter="url(#ink-wash)"/>`
      + `<g filter="url(#ink-line)">`
      + `<path class="ink-ill-line" d="${handLine([28, 68], [212, 68], random)}"/>`
      + `<circle class="ink-ill-dot" cx="60" cy="68" r="7"/>`
      + `<circle class="ink-ill-hollow ink-ill-pending" cx="120" cy="68" r="5"/><circle class="ink-ill-hollow ink-ill-pending" cx="176" cy="68" r="5"/>`
      + `</g>`;
  },
};

export function renderInkIllustration(kind: InkIllustration): string {
  return `<svg class="ink-illustration" viewBox="0 0 240 132" aria-hidden="true" focusable="false">${illustrations[kind]()}</svg>`;
}

export function mountInkLayer(host: HTMLElement): void {
  if (host.querySelector(":scope > .ink-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "ink-backdrop";
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.innerHTML = renderInkScene() + renderInkFilters();
  host.prepend(backdrop);
}
