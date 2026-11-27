import { ringArea, signedDist, type Pt } from './geom';

export interface Cell {
  x: number;
  y: number;
  /** Half the cell size. */
  h: number;
  /** Signed distance from cell centre to the polygon boundary. */
  d: number;
  /** Upper bound of the distance any point in this cell can reach: d + h·√2. */
  max: number;
}

export interface PLStep {
  line: number;
  note: string;
  cell: Cell | null;
  best: Cell;
  queued: Cell[];
  pruned: Cell[];
}

const makeCell = (x: number, y: number, h: number, ring: readonly Pt[]): Cell => {
  const d = signedDist([x, y], ring);
  return { x, y, h, d, max: d + h * Math.SQRT2 };
};

function centroidCell(ring: readonly Pt[]): Cell {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p = ring[i] as Pt;
    const q = ring[j] as Pt;
    const f = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * f;
    cy += (p[1] + q[1]) * f;
    a += f * 3;
  }
  if (a === 0) return makeCell((ring[0] as Pt)[0], (ring[0] as Pt)[1], 0, ring);
  return makeCell(cx / a, cy / a, 0, ring);
}

/**
 * Polylabel / maximum inscribed circle via quad-tree cell refinement
 * (same scheme as GEOS MaximumInscribedCircle behind ST_MaximumInscribedCircle).
 *
 * Args:
 *   ring: Polygon exterior ring.
 *   precision: Stop refining a cell when it cannot beat the best by more than this.
 *   maxSteps: Trace cap so animations stay short.
 *
 * Returns:
 *   Best centre cell (centre + radius = d) and a trace.
 */
export function polylabel(ring: readonly Pt[], precision = 1, maxSteps = 400): { best: Cell; steps: PLStep[] } {
  if (ringArea(ring) === 0) throw new RangeError('degenerate polygon');
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX;
  const hgt = Math.max(...ys) - minY;
  const size = Math.min(w, hgt);
  const h = size / 2;
  const queue: Cell[] = [];
  for (let x = minX; x < minX + w; x += size) for (let y = minY; y < minY + hgt; y += size) queue.push(makeCell(x + h, y + h, h, ring));

  let best = centroidCell(ring);
  const bboxCell = makeCell(minX + w / 2, minY + hgt / 2, 0, ring);
  if (bboxCell.d > best.d) best = bboxCell;

  const steps: PLStep[] = [];
  const pruned: Cell[] = [];
  const snap = (line: number, note: string, cell: Cell | null): void => {
    steps.push({ line, note, cell, best: { ...best }, queued: [...queue], pruned: [...pruned] });
  };
  snap(1, `用邊長 ${size.toFixed(0)} 的格子蓋住外框（${queue.length} 格）；先以重心當目前最佳解（半徑 ${best.d.toFixed(1)}）`, null);

  while (queue.length > 0 && steps.length < maxSteps) {
    // Max-heap by upper bound; a sorted array is fine at animation scale.
    queue.sort((a, b) => b.max - a.max);
    const cell = queue.shift() as Cell;
    if (cell.d > best.d) {
      best = cell;
      snap(4, `格子中心距邊界 ${cell.d.toFixed(1)}，比目前最佳更好 → 更新最佳解`, cell);
    }
    if (cell.max - best.d <= precision) {
      pruned.push(cell);
      snap(6, `上界 ${cell.max.toFixed(1)} − 最佳 ${best.d.toFixed(1)} ≤ ${precision} → 這格不可能更好，剪枝`, cell);
      continue;
    }
    const q = cell.h / 2;
    queue.push(makeCell(cell.x - q, cell.y - q, q, ring), makeCell(cell.x + q, cell.y - q, q, ring), makeCell(cell.x - q, cell.y + q, q, ring), makeCell(cell.x + q, cell.y + q, q, ring));
    snap(8, `上界 ${cell.max.toFixed(1)} 仍可能勝出 → 切成 4 個子格入列`, cell);
  }
  snap(9, `完成：圓心 (${best.x.toFixed(0)}, ${best.y.toFixed(0)})，半徑 ${best.d.toFixed(1)}`, null);
  return { best, steps };
}
