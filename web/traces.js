/* The drawing on the board: the printed outlines, and the copper from a line of the
   file to its bytes. Copper runs horizontal, vertical or at 45 degrees, nothing else. */

const NS = 'http://www.w3.org/2000/svg';
const shape = (name, attributes) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); return e; };
const round = n => Math.round(n * 2) / 2;

/** A path through corner points that cuts every corner at 45 degrees. */
export function route(points, cut = 9) {
  const p = points.filter((q, i) => !i || Math.hypot(q[0] - points[i - 1][0], q[1] - points[i - 1][1]) > .5);
  let d = `M${round(p[0][0])} ${round(p[0][1])}`;
  for (let i = 1; i < p.length; i++) {
    const [x, y] = p[i], after = p[i + 1];
    if (!after) { d += `L${round(x)} ${round(y)}`; break; }
    const [px, py] = p[i - 1], a = Math.hypot(x - px, y - py), b = Math.hypot(after[0] - x, after[1] - y), c = Math.min(cut, a / 2, b / 2);
    d += `L${round(x - (x - px) / a * c)} ${round(y - (y - py) / a * c)}L${round(x + (after[0] - x) / b * c)} ${round(y + (after[1] - y) / b * c)}`;
  }
  return d;
}

/** Outlines like the white print on a real board. One outline is one block with its own checksum. */
export function drawSilk(svg, { main }) {
  const m = main.getBoundingClientRect(), out = [];
  svg.setAttribute('viewBox', `0 0 ${m.width} ${m.height}`);
  const blocks = [...main.querySelectorAll('#xmp .part'), main.querySelector('#expo .grid')];
  for (const block of blocks.filter(Boolean)) {
    const r = block.getBoundingClientRect(), [l, t, x, b] = [r.left - m.left - 7, r.top - m.top, r.right - m.left + 7, r.bottom - m.top], c = 7;
    out.push(shape('path', { d: `M${l + c} ${t}H${x - c}L${x} ${t + c}V${b - c}L${x - c} ${b}H${l + c}L${l} ${b - c}V${t + c}Z` }));
  }
  svg.replaceChildren(...out);
}

/** The net of the chosen lines and bytes. */
export function drawNet(svg, { main, board, sheet, nudge, mirror, cells, rows }, { lines, changed }, still) {
  const m = main.getBoundingClientRect(), box = e => { const r = e.getBoundingClientRect(); return { l: r.left - m.left, r: r.right - m.left, t: r.top - m.top, b: r.bottom - m.top }; };
  svg.setAttribute('viewBox', `0 0 ${m.width} ${m.height}`);
  const mode = getComputedStyle(main).getPropertyValue('--mode').trim(), seam = box(board.querySelector('#top')), view = box(sheet), grids = box(main.querySelector('#grids'));
  const grid = { xmp: box(main.querySelector('#xmp .grid')), expo: box(main.querySelector('#expo .grid')) };
  const lane = mode === 'phone' ? (grid.xmp.r + m.width) / 2 : (seam.l + grid.xmp.l - 7) / 2, second = mode === 'wide' ? (grid.xmp.r + grid.expo.l) / 2 : lane;

  // One pad for each field, or for each part of it if it goes on in the next row.
  const pads = [];
  for (const row of rows) {
    const gutter = parseFloat(getComputedStyle(row.cells[0].parentElement).paddingBottom);
    for (const c of row.cells.filter(c => c.classList.contains('lit'))) {
      const at = +c.dataset.at, b = box(c), last = pads.at(-1);
      if (last?.row === row && last.next === at && last.field === c.dataset.field) { last.to = b.r; last.next++; last.moved ||= changed.has(at); }
      else pads.push({ row, grid: row.grid, field: c.dataset.field, next: at + 1, from: b.l, to: b.r, top: b.t, bottom: b.b, y: b.b + gutter / 2, moved: changed.has(at) });
    }
  }
  const frames = pads.map(p => shape('path', { class: 'frame', d: (([l, t, r, b, c]) => `M${l + c} ${t}H${r - c}L${r} ${t + c}V${b - c}L${r - c} ${b}H${l + c}L${l} ${b - c}V${t + c}Z`)([p.from - .5, p.top - 1.5, p.to + .5, p.bottom + 1.5, 4]) }));
  if (!lines.length || !pads.length) return svg.replaceChildren(...frames);
  // Copper is green ink on the paper and gold on the board. The change is where the two meet.
  const along = mode === 'phone' ? { x2: 0, y2: m.height } : { x2: m.width, y2: 0 }, at = mode === 'phone' ? seam.t / m.height : seam.l / m.width;
  const defs = shape('defs', {});
  for (const [id, a, b] of [['copper', 'ink', 'bright'], ['edge', 'none', 'under']]) {
    const g = shape('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, ...along });
    g.append(shape('stop', { offset: 0, class: a }), shape('stop', { offset: at, class: a }), shape('stop', { offset: at, class: b }), shape('stop', { offset: 1, class: b }));
    defs.append(g);
  }
  const under = [], over = [], light = [], ends = [];
  lines.forEach((line, i) => {
    const el = mirror.children[line - 1];
    if (!el) return;
    const l = box(el), first = parseFloat(getComputedStyle(el).lineHeight), y = Math.min(view.b - 6, Math.max(view.t + 6, l.t + first / 2));
    const x = (i === 0 && !nudge.hidden && nudge.offsetHeight ? box(nudge).r : l.r - 8) + 5;
    ends.push(shape('circle', { cx: x, cy: y, r: i ? 3 : 4.5, class: 'via' }));
    for (const p of pads) {
      const px = p.to - p.from > 60 ? p.from + 14 : (p.from + p.to) / 2;
      const middle = p.grid === 'expo' && mode === 'wide' ? [[lane, y], [lane, grids.t - 8], [second, grids.t - 8], [second, p.y]] : [[lane, y], [lane, p.y]];
      const d = route([[x + (i ? 3 : 4.5), y], ...middle, [px, p.y], [px, p.bottom + 1.5]]);
      under.push(shape('path', { d, class: 'under' }));
      over.push(shape('path', { d, class: i ? 'copper also' : 'copper' }));
      if (p.moved && !still) light.push(shape('path', { d, class: 'pulse', pathLength: 1 }));
    }
  });
  svg.replaceChildren(defs, ...under, ...over, ...frames, ...light, ...ends);
}
