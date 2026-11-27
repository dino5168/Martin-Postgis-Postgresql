import { clipPolygon } from '../algorithms/clip';
import { rng, type Pt, type Rect } from '../algorithms/geom';
import { polylabel } from '../algorithms/polylabel';
import { rayCast } from '../algorithms/raycast';
import { douglasPeucker } from '../algorithms/simplify';
import { buttonTool, createPlayer, rangeTool, type Frame } from '../core/player';
import { circle, line, polygon, polyline, rect, text, type Shape } from '../core/scene';

// ------------------------------------------------------------------ Douglas–Peucker

const DP_PSEUDO = [
  'DP(pts, ε):',
  '  keep ← {0, n−1}；stack ← [(0, n−1)]',
  '  while stack 非空:',
  '    (a, b) ← stack.pop()',
  '    i, d ← a..b 之間離弦 ab 最遠的點與距離',
  '    if d > ε:',
  '      keep ← keep ∪ {i}；push (i, b), (a, i)',
  '    else:',
  '      捨棄 a 與 b 之間的所有點',
  '  return keep 對應的點',
];

function coast(seed: number): Pt[] {
  const r = rng(seed);
  const pts: Pt[] = [];
  let y = 160;
  for (let i = 0; i <= 18; i++) {
    y += (r() - 0.5) * 70 + (160 - y) * 0.25;
    pts.push([40 + i * 43, Math.max(40, Math.min(280, y))]);
  }
  return pts;
}

/** Perpendicular band of half-width eps around segment ab, drawn as a polygon. */
function band(a: Pt, b: Pt, eps: number): Pt[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * eps;
  const ny = (dx / len) * eps;
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
}

function dpFrames(pts: Pt[], eps: number): Frame[] {
  const { steps } = douglasPeucker(pts, eps);
  return steps.map((s) => {
    const shapes: Shape[] = [];
    const a = pts[s.seg[0]] as Pt;
    const b = pts[s.seg[1]] as Pt;
    shapes.push(polyline('orig', pts, 'line-orig'));
    if (s.line !== 9) shapes.push(polygon('band', band(a, b, eps), 'tol-band'));
    shapes.push(polyline('kept', s.kept.map((i) => pts[i] as Pt), 'line-kept'));
    if (s.line !== 9) shapes.push(line('chord', a[0], a[1], b[0], b[1], 'chord'));
    if (s.far && s.line !== 9) {
      const p = pts[s.far.i] as Pt;
      // Foot of the perpendicular from p onto the chord.
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
      shapes.push(line('perp', p[0], p[1], a[0] + t * dx, a[1] + t * dy, s.far.d > eps ? 'perp ok' : 'perp bad'));
    }
    const kept = new Set(s.kept);
    const dropped = new Set(s.discarded);
    pts.forEach((p, i) => {
      const cls = kept.has(i) ? 'ok' : dropped.has(i) ? 'dim' : s.far?.i === i ? 'hl' : '';
      shapes.push(circle(`p${i}`, p[0], p[1], kept.has(i) ? 5 : 4, `pt ${cls}`));
    });
    shapes.push(text('stack', 20, 310, `stack：${s.stack.map(([x, y]) => `(${x},${y})`).join(' ') || '空'}`, 'lbl sm mono dim'));
    return { shapes, line: s.line, note: s.note, vars: [['ε（容許值）', `${eps}px`], ['保留', `${s.kept.length} / ${pts.length} 點`]] };
  });
}

export function dpViz(): HTMLElement {
  let seed = 4;
  let eps = 18;
  const prog = () => ({ pseudocode: DP_PSEUDO, frames: dpFrames(coast(seed), eps) });
  const player = createPlayer({
    title: 'Douglas–Peucker：ST_Simplify 的線簡化', width: 860, height: 320, ...prog(),
    tools: [
      rangeTool('ε', 4, 60, 2, eps, (v) => { eps = v; player.setProgram(prog()); }, (v) => `${v}px`),
      buttonTool('🎲 換一條線', () => { seed = Math.floor(Math.random() * 1e6); player.setProgram(prog()); }),
    ],
  });
  return player.el;
}

// ------------------------------------------------------------------ Ray casting

const RAY_PSEUDO = [
  'INSIDE(p, ring):',
  '  inside ← false',
  '  for each 邊 (a, b):  若 a、b 都在 y = p.y 同一側 → 跳過',
  '    x ← 邊與水平線 y = p.y 的交點',
  '    if p.x < x: inside ← not inside   -- 交點在右側才算',
  '  return inside   -- 奇數個交點 = 在內部',
];

const STAR: Pt[] = [[120, 40], [200, 120], [330, 60], [300, 170], [400, 250], [250, 240], [160, 300], [150, 200], [40, 210], [110, 140]];

function rayFrames(p: Pt): Frame[] {
  const { steps } = rayCast(p, STAR);
  return steps.map((s) => {
    const shapes: Shape[] = [polygon('poly', STAR, 'area')];
    shapes.push(line('ray', p[0], p[1], 460, p[1], 'ray'));
    STAR.forEach((a, j) => {
      const b = STAR[(j + 1) % STAR.length] as Pt;
      shapes.push(line(`edge${j}`, a[0], a[1], b[0], b[1], `edge ${s.edge === j ? (s.crossX !== null && p[0] < s.crossX ? 'ok' : 'hl') : ''}`, { 'stroke-width': s.edge === j ? 4 : 2 }));
    });
    s.crossings.forEach((x, i) => shapes.push(circle(`x${i}`, x, p[1], 6, 'pt ok')));
    if (s.crossX !== null && p[0] >= s.crossX) shapes.push(circle('xl', s.crossX, p[1], 6, 'pt bad'));
    shapes.push(circle('p', p[0], p[1], 7, `qpt ${s.line === 5 ? (s.inside ? 'ok' : 'bad') : ''}`));
    shapes.push(text('cnt', 480, 60, `交點數：${s.crossings.length}`, 'lbl'));
    shapes.push(text('ins', 480, 90, `inside = ${s.inside}`, `lbl mono ${s.inside ? 'ok' : ''}`));
    shapes.push(text('hint', 480, 280, '點擊左側可移動測試點', 'lbl sm dim'));
    return { shapes, line: s.line, note: s.note, vars: [['測試點', `(${p[0].toFixed(0)}, ${p[1].toFixed(0)})`]] };
  });
}

export function rayViz(): HTMLElement {
  let p: Pt = [190, 175];
  const player = createPlayer({
    title: '射線法（Crossing Number）：點在多邊形內嗎？', width: 860, height: 320, pseudocode: RAY_PSEUDO, frames: rayFrames(p),
    onCanvasClick: (x, y) => { if (x > 460) return; p = [x, y]; player.setProgram({ pseudocode: RAY_PSEUDO, frames: rayFrames(p) }); },
  });
  return player.el;
}

// ------------------------------------------------------------------ DE-9IM

const DE9_PSEUDO = [
  'DE9IM(A, B):',
  '  for X in [Interior(A), Boundary(A), Exterior(A)]:',
  '    for Y in [Interior(B), Boundary(B), Exterior(B)]:',
  '      M[X][Y] ← dim(X ∩ Y)   -- F 空、0 點、1 線、2 面',
  '  ST_Relate(A, B) ← 9 格依列串成字串',
  '  述詞 = 比對樣式，例：Intersects ⇔ 不符合 FF*FF****',
];

type Cell = { name: string; dim: string; draw: () => Shape[]; desc: string };

const A: Rect = { minX: 80, minY: 50, maxX: 240, maxY: 210 };
const B: Rect = { minX: 160, minY: 130, maxX: 320, maxY: 290 };

const DE9: Cell[] = [
  { name: 'I(A)∩I(B)', dim: '2', desc: '兩個內部重疊成一塊面', draw: () => [rect('hl', 160, 130, 80, 80, 'hl-area')] },
  { name: 'I(A)∩B(B)', dim: '1', desc: 'B 的邊界有一段穿過 A 的內部（線）', draw: () => [polyline('hl', [[160, 210], [160, 130], [240, 130]], 'hl-line')] },
  { name: 'I(A)∩E(B)', dim: '2', desc: 'A 的內部有一塊不在 B 裡（L 形面）', draw: () => [polygon('hl', [[80, 50], [240, 50], [240, 130], [160, 130], [160, 210], [80, 210]], 'hl-area')] },
  { name: 'B(A)∩I(B)', dim: '1', desc: 'A 的邊界有一段在 B 的內部（線）', draw: () => [polyline('hl', [[160, 210], [240, 210], [240, 130]], 'hl-line')] },
  { name: 'B(A)∩B(B)', dim: '0', desc: '兩條邊界只在兩個點交叉', draw: () => [circle('hl', 240, 130, 7, 'pt hl'), circle('hl2', 160, 210, 7, 'pt hl')] },
  { name: 'B(A)∩E(B)', dim: '1', desc: 'A 的邊界其餘部分在 B 外面（線）', draw: () => [polyline('hl', [[240, 130], [240, 50], [80, 50], [80, 210], [160, 210]], 'hl-line')] },
  { name: 'E(A)∩I(B)', dim: '2', desc: 'B 的內部有一塊不在 A 裡（面）', draw: () => [polygon('hl', [[240, 130], [320, 130], [320, 290], [160, 290], [160, 210], [240, 210]], 'hl-area')] },
  { name: 'E(A)∩B(B)', dim: '1', desc: 'B 的邊界其餘部分在 A 外面（線）', draw: () => [polyline('hl', [[240, 130], [320, 130], [320, 290], [160, 290], [160, 210]], 'hl-line')] },
  { name: 'E(A)∩E(B)', dim: '2', desc: '兩者的外部永遠相交成無限大的面', draw: () => [rect('hl', 14, 14, 372, 292, 'hl-area faint')] },
];

function de9Frames(): Frame[] {
  const base = (): Shape[] => [
    rect('A', A.minX, A.minY, 160, 160, 'area'), rect('B', B.minX, B.minY, 160, 160, 'area2'),
    text('Al', 90, 72, 'A', 'lbl'), text('Bl', 300, 280, 'B', 'lbl'),
  ];
  const matrix = (upto: number, cur: number): Shape[] => {
    const s: Shape[] = [];
    const heads = ['I(B)', 'B(B)', 'E(B)'];
    const rows = ['I(A)', 'B(A)', 'E(A)'];
    heads.forEach((h, i) => s.push(text(`mh${i}`, 530 + i * 80, 60, h, 'lbl sm', { 'text-anchor': 'middle' })));
    rows.forEach((r, i) => s.push(text(`mr${i}`, 470, 104 + i * 60, r, 'lbl sm', { 'text-anchor': 'end' })));
    DE9.forEach((c, k) => {
      const x = 495 + (k % 3) * 80;
      const y = 74 + Math.floor(k / 3) * 60;
      s.push(rect(`mc${k}`, x, y, 70, 50, `box ${k === cur ? 'hl' : ''}`, { rx: 4 }));
      if (k <= upto) s.push(text(`mv${k}`, x + 35, y + 33, c.dim, 'lbl big mono', { 'text-anchor': 'middle' }));
    });
    return s;
  };
  const frames: Frame[] = [{ shapes: [...base(), ...matrix(-1, -1)], line: 0, note: '每個幾何都分成內部 I、邊界 B、外部 E 三部分；兩兩相交得 3×3 矩陣，每格記錄交集的維度。' }];
  DE9.forEach((c, k) => frames.push({ shapes: [...base(), ...c.draw(), ...matrix(k, k)], line: 3, note: `<b>${c.name}</b> = ${c.dim}：${c.desc}` }));
  frames.push({ shapes: [...base(), ...matrix(8, -1), text('rel', 495, 270, "ST_Relate(A,B) = '212101212'", 'lbl mono')], line: 4, note: "矩陣串成 <code>'212101212'</code>，就是 <code>ST_Relate(A, B)</code> 的輸出。" });
  frames.push({ shapes: [...base(), ...matrix(8, -1), text('rel', 495, 270, "Intersects ✔　Overlaps ✔　Contains ✘", 'lbl mono')], line: 5, note: "述詞就是樣式比對（T = 非空、F = 空、* = 不管）：<code>ST_Overlaps</code> 面對面 = <code>T*T***T**</code> → ✔；<code>ST_Contains(A,B)</code> = <code>T*****FF*</code>，要求 B 完全不碰 A 的外部，但 E(A)∩I(B) = 2 → ✘。" });
  return frames;
}

export function de9imViz(): HTMLElement {
  return createPlayer({ title: 'DE-9IM：空間關係的 3×3 矩陣', width: 860, height: 320, pseudocode: DE9_PSEUDO, frames: de9Frames() }).el;
}

// ------------------------------------------------------------------ Polylabel

const PL_PSEUDO = [
  'POLYLABEL(poly, precision):',
  '  用正方格蓋滿外框，全部入 max-heap（依上界 d + h√2）',
  '  best ← 重心',
  '  while heap 非空:',
  '    cell ← pop 上界最大者；if cell.d > best.d: best ← cell',
  '    -- d = 格心到邊界的帶號距離（內正外負）',
  '    if cell.max − best.d ≤ precision: continue  -- 剪枝',
  '    -- 這格裡也許有更好的點',
  '    切成 4 個子格，入 heap',
  '  return best（圓心；半徑 = best.d）',
];

// A horseshoe: its centroid falls outside, which is exactly why label points need polylabel.
const HORSESHOE: Pt[] = [[60, 40], [420, 40], [420, 290], [300, 290], [300, 130], [190, 130], [190, 290], [60, 290]];

function plFrames(precision: number): Frame[] {
  const { steps } = polylabel(HORSESHOE, precision, 300);
  return steps.map((s) => {
    const shapes: Shape[] = [polygon('poly', HORSESHOE, 'area')];
    s.pruned.forEach((c) => shapes.push(rect(`c${c.x.toFixed(2)}-${c.y.toFixed(2)}-${c.h.toFixed(3)}`, c.x - c.h, c.y - c.h, c.h * 2, c.h * 2, 'cell pruned')));
    s.queued.forEach((c) => shapes.push(rect(`c${c.x.toFixed(2)}-${c.y.toFixed(2)}-${c.h.toFixed(3)}`, c.x - c.h, c.y - c.h, c.h * 2, c.h * 2, 'cell')));
    if (s.cell) shapes.push(rect('cur', s.cell.x - s.cell.h, s.cell.y - s.cell.h, s.cell.h * 2, s.cell.h * 2, 'cell cur'));
    shapes.push(circle('best-c', s.best.x, s.best.y, Math.max(1, s.best.d), 'inscribed'));
    shapes.push(circle('best', s.best.x, s.best.y, 5, 'pt ok'));
    // Area-weighted centroid of the horseshoe (outer box minus notch) = (238.8, 154.1).
    shapes.push(circle('centroid', 238.8, 154.1, 5, 'pt bad'));
    shapes.push(text('cl', 247, 150, '重心（落在缺口外！）', 'lbl sm bad'));
    shapes.push(text('info', 600, 60, `heap：${s.queued.length} 格`, 'lbl'));
    shapes.push(text('info2', 600, 88, `已剪枝：${s.pruned.length} 格`, 'lbl'));
    shapes.push(text('info3', 600, 116, `最佳半徑：${s.best.d.toFixed(1)}`, 'lbl ok'));
    return { shapes, line: s.line, note: s.note, vars: [['precision', String(precision)]] };
  });
}

export function polylabelViz(): HTMLElement {
  let precision = 4;
  const player = createPlayer({
    title: 'Polylabel／最大內切圓：標註點放哪裡', width: 860, height: 320, pseudocode: PL_PSEUDO, frames: plFrames(precision),
    tools: [rangeTool('precision', 2, 10, 1, precision, (v) => { precision = v; player.setProgram({ pseudocode: PL_PSEUDO, frames: plFrames(precision) }); })],
  });
  return player.el;
}

// ------------------------------------------------------------------ Sutherland–Hodgman

const CLIP_PSEUDO = [
  'CLIP(poly, rect):',
  '  for side in [左, 右, 上, 下]:',
  '    out ← []',
  '    for each 邊 (prev → cur) of poly:',
  '      內 → 內：out += cur',
  '      外 → 內：out += 交點, cur',
  '      內 → 外：out += 交點',
  '      外 → 外：不輸出',
  '    poly ← out',
];

const TILE: Rect = { minX: 130, minY: 70, maxX: 370, maxY: 270 };
const BUF = 20;
const CLIP_RECT: Rect = { minX: TILE.minX - BUF, minY: TILE.minY - BUF, maxX: TILE.maxX + BUF, maxY: TILE.maxY + BUF };
const SUBJECT: Pt[] = [[60, 140], [220, 20], [300, 120], [440, 90], [420, 300], [250, 230], [170, 310]];

function clipFrames(): Frame[] {
  const { steps } = clipPolygon(SUBJECT, CLIP_RECT);
  const sideLine = (side: string | null): Shape | null => {
    const r = CLIP_RECT;
    if (side === 'left') return line('side', r.minX, 0, r.minX, 320, 'clip-side');
    if (side === 'right') return line('side', r.maxX, 0, r.maxX, 320, 'clip-side');
    if (side === 'bottom') return line('side', 0, r.minY, 500, r.minY, 'clip-side');
    if (side === 'top') return line('side', 0, r.maxY, 500, r.maxY, 'clip-side');
    return null;
  };
  return steps.map((s) => {
    const shapes: Shape[] = [
      polygon('subject', SUBJECT, 'area faint'),
      rect('tile', TILE.minX, TILE.minY, TILE.maxX - TILE.minX, TILE.maxY - TILE.minY, 'tile'),
      rect('buf', CLIP_RECT.minX, CLIP_RECT.minY, CLIP_RECT.maxX - CLIP_RECT.minX, CLIP_RECT.maxY - CLIP_RECT.minY, 'qbox'),
    ];
    if (s.input.length > 0) shapes.push(polygon('input', s.input, 'area'));
    const sl = sideLine(s.side);
    if (sl) shapes.push(sl);
    if (s.edge) shapes.push(line('edge', s.edge[0][0], s.edge[0][1], s.edge[1][0], s.edge[1][1], 'edge hl', { 'stroke-width': 4 }));
    if (s.output.length > 1) shapes.push(s.line === 8 ? polygon('out', s.output, 'area2') : polyline('out', s.output, 'line-kept'));
    s.output.forEach((p, i) => shapes.push(circle(`o${i}`, p[0], p[1], 4, 'pt ok')));
    shapes.push(text('lt', TILE.minX + 6, TILE.minY + 18, '圖磚 extent', 'lbl sm dim'));
    shapes.push(text('lb', CLIP_RECT.minX + 4, CLIP_RECT.minY - 6, 'buffer（裁切框）', 'lbl sm warn'));
    shapes.push(text('cnt', 520, 60, `輸出 ${s.output.length} 點`, 'lbl'));
    return { shapes, line: s.line, note: s.note, vars: [['目前裁切邊', s.side ?? '—']] };
  });
}

export function clipViz(): HTMLElement {
  return createPlayer({ title: 'Sutherland–Hodgman：把多邊形裁到圖磚範圍', width: 860, height: 320, pseudocode: CLIP_PSEUDO, frames: clipFrames() }).el;
}
