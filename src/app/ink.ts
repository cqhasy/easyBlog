import { seededRandom, stain, stroke } from "./brush";

type Point = [number, number];
type Random = () => number;

export type InkIllustration = "publish" | "clear" | "history";

const n = (value: number) => String(Math.round(value * 10) / 10);

/* An irregular closed wash shape: jittered radii joined by quadratic curves. */
function blobPath(cx: number, cy: number, radius: number, random: Random, squash = .8): string {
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

/* The backdrop is a quiet desk: xuan paper, two faint washes of pale ink at
   the far edges, and grain. Anything with meaning belongs in the content. */
export function renderInkScene(): string {
  const random = seededRandom(17);
  const washes = [blobPath(1500, 990, 420, random, .6), blobPath(-60, 1020, 300, random, .55)];
  return `<svg viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><defs>`
    + `<linearGradient id="scene-paper-tone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3efe7"/><stop offset="1" stop-color="#ece6db"/></linearGradient>`
    + `<filter id="scene-bleed" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".006" numOctaves="3" seed="3" result="warp"/><feDisplacementMap in="SourceGraphic" in2="warp" scale="36" xChannelSelector="R" yChannelSelector="G" result="shape"/><feGaussianBlur in="shape" stdDeviation="14"/></filter>`
    + `<filter id="scene-grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="8" result="fine"/>`
    + `<feColorMatrix in="fine" type="matrix" values="0 0 0 0 .17  0 0 0 0 .17  0 0 0 0 .17  .12 0 0 0 -.045"/>`
    + `</filter></defs>`
    + `<rect width="1600" height="1000" fill="url(#scene-paper-tone)"/>`
    + washes.map((d) => `<path d="${d}" fill="#d9d3c8" opacity=".55" filter="url(#scene-bleed)"/>`).join("")
    + `<rect width="1600" height="1000" filter="url(#scene-grain)"/>`
    + `</svg>`;
}

function inkLine(points: Point[], random: Random, size: number, className = "ink-ill-ink"): string {
  const phase = random() * 6;
  const pressured = points.map(([x, y], i) => {
    const t = i / Math.max(1, points.length - 1);
    return [x, y, Math.max(.15, .75 + .15 * Math.sin(t * 5 + phase) - .4 * t * t)] as [number, number, number];
  });
  return `<path class="${className}" d="${stroke(pressured, { size, thinning: .6, taperStart: size, taperEnd: size * 6 })}"/>`;
}

function segment(from: Point, to: Point, random: Random, size: number, className?: string): string {
  const steps = Math.max(3, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 8));
  const points = Array.from({ length: steps + 1 }, (_, i): Point => {
    const t = i / steps;
    return [from[0] + (to[0] - from[0]) * t + (random() - .5) * .5, from[1] + (to[1] - from[1]) * t + (random() - .5) * .5];
  });
  return inkLine(points, random, size, className);
}

function ring(cx: number, cy: number, radius: number, random: Random, className = "ink-ill-ink"): string {
  const from = random() * Math.PI * 2;
  const points = Array.from({ length: 20 }, (_, i): Point => {
    const angle = from + (i / 19) * Math.PI * 2.08;
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
  });
  return `<circle class="ink-ill-paper" cx="${cx}" cy="${cy}" r="${radius}"/>${inkLine(points, random, 2, className)}`;
}

function seal(cx: number, cy: number, radius: number, random: Random): string {
  const points = Array.from({ length: 14 }, (_, i): [number, number, number] => {
    const angle = random() + (i / 13) * Math.PI * 2.1;
    return [cx + Math.cos(angle) * radius * .4, cy + Math.sin(angle) * radius * .4, .8];
  });
  return `<path class="ink-ill-seal" d="${stroke(points, { size: radius * 1.15, thinning: .2 })}"/>`;
}

/* A sheet of manuscript, tilted, outlined in one brush stroke. */
function manuscript(x: number, y: number, random: Random): string {
  const corners: Point[] = [[x, y], [x + 40, y], [x + 52, y + 12], [x + 52, y + 66], [x, y + 66], [x, y + 1]];
  const outline = `M${corners.map(([px, py]) => `${px} ${py}`).join(" L")} Z`;
  const edge: Point[] = [];
  corners.forEach((corner, i) => {
    const next = corners[(i + 1) % corners.length];
    for (let step = 0; step < 6; step += 1) edge.push([corner[0] + (next[0] - corner[0]) * step / 6, corner[1] + (next[1] - corner[1]) * step / 6]);
  });
  const rows = [16, 26, 34, 42, 50].map((offset, i) => {
    const length = i === 0 ? 20 : 26 + random() * 10;
    return segment([x + 8, y + offset], [x + 8 + length, y + offset], random, i === 0 ? 2.6 : 1.6, i === 0 ? "ink-ill-accent" : "ink-ill-pale");
  });
  return `<g transform="rotate(-5 ${x + 26} ${y + 33})"><path class="ink-ill-paper" d="${outline}"/>`
    + inkLine(edge, random, 2.2)
    + segment([x + 40, y + 1], [x + 40, y + 12], random, 1.6)
    + segment([x + 40, y + 12], [x + 52, y + 12], random, 1.6)
    + rows.join("")
    + `</g>`;
}

/* Dry-brush dots along a curve: the path a manuscript takes to the repo. */
function trail(from: Point, control: Point, to: Point, random: Random): string {
  return Array.from({ length: 8 }, (_, i) => {
    const t = (i + .5) / 8;
    const x = (1 - t) ** 2 * from[0] + 2 * (1 - t) * t * control[0] + t ** 2 * to[0];
    const y = (1 - t) ** 2 * from[1] + 2 * (1 - t) * t * control[1] + t ** 2 * to[1];
    return `<path class="ink-ill-ink" d="${stroke([[x - 1.6, y, .8], [x + 1.6, y + .4, .5]], { size: 2.6 + random(), thinning: .5 })}"/>`;
  }).join("");
}

const illustrations: Record<InkIllustration, () => [wash: string, ink: string]> = {
  /* A manuscript travels along an ink trail and lands as a commit. */
  publish: () => {
    const random = seededRandom(71);
    return [stain(64, 72, 56, 44, random, 5, "ink-ill-wash"), manuscript(36, 36, random)

      + trail([100, 68], [132, 44], [176, 64], random)
      + segment([190, 14], [190, 118], random, 2.2)
      + inkLine([[190, 98], [204, 94], [211, 82], [212, 70], [210, 54], [200, 40], [190, 34]], random, 1.8)
      + ring(190, 34, 5, random) + ring(190, 98, 5, random) + ring(211, 70, 4, random)
      + seal(190, 66, 8, random)];
  },
  /* Everything is already published: a manuscript with a check. */
  clear: () => {
    const random = seededRandom(73);
    return [stain(120, 72, 64, 48, random, 5, "ink-ill-wash"), manuscript(94, 34, random)
      + inkLine([[132, 86], [137, 91], [142, 96], [150, 87], [158, 78], [165, 70]], random, 3.4, "ink-ill-check")];
  },
  /* No releases yet: an empty commit line waiting for its first entry. */
  history: () => {
    const random = seededRandom(79);
    return [stain(64, 70, 44, 34, random, 5, "ink-ill-wash"), segment([24, 68], [216, 68], random, 2.2)
      + seal(64, 68, 9, random)
      + ring(124, 68, 5, random, "ink-ill-pale") + ring(180, 68, 5, random, "ink-ill-pale")];
  },
};

export function renderInkIllustration(kind: InkIllustration): string {
  const [wash, ink] = illustrations[kind]();
  return `<svg class="ink-illustration" viewBox="0 0 240 132" aria-hidden="true" focusable="false"><g filter="url(#ink-wash)">${wash}</g><g filter="url(#ink-line)">${ink}</g></svg>`;
}

export function mountInkLayer(host: HTMLElement): void {
  if (host.querySelector(":scope > .ink-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "ink-backdrop";
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.innerHTML = renderInkScene();
  host.prepend(backdrop);
}
