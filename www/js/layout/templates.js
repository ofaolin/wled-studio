// Starting points for new layouts (and shapes to add to an existing one).
// Each template returns { canvas, runs } in a 1600×900 canvas; the caller sets controllerId/start.
import { archPoints, spiralConePoints, rectPoints, suggestCount } from "./model.js";

const W = 1600, H = 900;

export const TEMPLATES = [
  {
    id: "roofline", name: "Roofline", hint: "House outline with a gable and garage",
    build: () => {
      // main house gable + lower garage roof, eaves first: one continuous string
      const pts = [[180, 520], [520, 250], [860, 520], [880, 520], [880, 600], [1420, 600]];
      return { runs: [{ name: "Roofline", points: pts, count: suggestCount(pts, false, 10), bulbSize: 10 }] };
    },
  },
  {
    id: "tree", name: "Tree", hint: "Spiral wrapped around a cone",
    build: () => {
      const pts = spiralConePoints(800, 800, 120, 300, 7, 28).map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]);
      return { runs: [{ name: "Tree", points: pts, count: 200, bulbSize: 9 }] };
    },
  },
  {
    id: "window", name: "Window frame", hint: "A closed rectangle",
    build: () => {
      const pts = rectPoints(560, 200, 1040, 720);
      return { runs: [{ name: "Window", points: pts, closed: true, count: 100, bulbSize: 10 }] };
    },
  },
  {
    id: "arch", name: "Arch", hint: "Door or garden arch",
    build: () => {
      const pts = archPoints(520, 140, 1080, 800, 32).map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]);
      return { runs: [{ name: "Arch", points: pts, count: 120, bulbSize: 10 }] };
    },
  },
  {
    id: "straight", name: "Straight run", hint: "Railing, fence or shelf",
    build: () => ({ runs: [{ name: "Strip", points: [[200, 450], [1400, 450]], count: 60, bulbSize: 12 }] }),
  },
  {
    id: "matrix", name: "Matrix 16×16", hint: "Panel, serpentine wiring",
    build: () => ({ runs: [{ name: "Matrix", shape: "matrix", count: 256, bulbSize: 18, matrix: { x: 480, y: 130, w: 640, h: 640, cols: 16, rows: 16, serpentine: true, origin: "tl", vertical: false } }] }),
  },
];

export const BLANK = { id: "blank", name: "Blank", hint: "Start from nothing", build: () => ({ runs: [] }) };

/** Small SVG preview of a template (for the picker). */
export function templateSvg(t) {
  const { runs } = t.build();
  let body = "";
  for (const r of runs) {
    if (r.shape === "matrix") {
      const m = r.matrix;
      for (let y = 0; y < m.rows; y += 1) for (let x = 0; x < m.cols; x += 1)
        body += `<rect x="${m.x + (x + 0.3) * (m.w / m.cols)}" y="${m.y + (y + 0.3) * (m.h / m.rows)}" width="${(m.w / m.cols) * 0.4}" height="${(m.h / m.rows) * 0.4}"/>`;
    } else {
      body += `<polyline points="${r.points.map(p => p.join(",")).join(" ")}${r.closed ? " " + r.points[0].join(",") : ""}" fill="none" stroke="currentColor" stroke-width="22" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1 40"/>`;
    }
  }
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true" fill="currentColor">${body}</svg>`;
}
