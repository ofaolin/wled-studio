// Roofline accuracy against ground truth lines.
//   evaluate(segments, gt, { distTol, angTol }) → { recall, precision, missed, falseSel }
// recall: fraction of ground-truth length covered by selected segments (within distTol px
// and angTol degrees). precision: fraction of selected length lying on some ground-truth line.

const angOf = (x1, y1, x2, y2) => { let a = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI; if (a < 0) a += 180; if (a >= 180) a -= 180; return a; };
const angDiff = (a, b) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };
function distPS(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / L2));
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
}

export function evaluate(segments, gt, { distTol = 6, angTol = 5 } = {}) {
  const sel = segments.filter(s => s.selected).map(s => [s.a[0], s.a[1], s.b[0], s.b[1]]);
  const cover = (line, pool) => {
    const [x1, y1, x2, y2] = line, L = Math.hypot(x2 - x1, y2 - y1), a = angOf(...line);
    const cands = pool.filter(o => angDiff(angOf(...o), a) <= angTol);
    let hit = 0, n = 0;
    for (let t = 0; t <= L; t += 2) {
      const px = x1 + (x2 - x1) * t / L, py = y1 + (y2 - y1) * t / L;
      n++;
      if (cands.some(o => distPS(px, py, ...o) <= distTol)) hit++;
    }
    return { frac: n ? hit / n : 0, len: L };
  };
  let gl = 0, gh = 0;
  const missed = [];
  for (const g of gt) { const c = cover(g, sel); gl += c.len; gh += c.len * c.frac; if (c.frac < 0.7) missed.push({ line: g, frac: +c.frac.toFixed(2) }); }
  let sl = 0, sh = 0;
  const falseSel = [];
  for (const s of sel) { const c = cover(s, gt); sl += c.len; sh += c.len * c.frac; if (c.frac < 0.5) falseSel.push({ line: s.map(Math.round), frac: +c.frac.toFixed(2) }); }
  return { recall: gl ? gh / gl : 1, precision: sl ? sh / sl : 1, missed, falseSel, selected: sel.length };
}
