import { perpDist, type Pt } from './geom';

export interface DPStep {
  line: number;
  note: string;
  /** Segment under test (indices into the input). */
  seg: [number, number];
  /** Farthest vertex and its distance, if the segment has interior vertices. */
  far?: { i: number; d: number };
  kept: number[];
  discarded: number[];
  stack: Array<[number, number]>;
}

/**
 * Douglas–Peucker line simplification (what ST_Simplify does per ring/line).
 *
 * Args:
 *   pts: Input vertices.
 *   tolerance: Max allowed perpendicular deviation, in input units.
 *
 * Returns:
 *   Indices of retained vertices (sorted) and an iterative-stack trace.
 */
export function douglasPeucker(pts: readonly Pt[], tolerance: number): { kept: number[]; steps: DPStep[] } {
  const n = pts.length;
  if (n <= 2) return { kept: pts.map((_, i) => i), steps: [] };
  const keep = new Set<number>([0, n - 1]);
  const dropped = new Set<number>();
  const stack: Array<[number, number]> = [[0, n - 1]];
  const steps: DPStep[] = [];
  const snap = (line: number, note: string, seg: [number, number], far?: { i: number; d: number }): void => {
    steps.push({ line, note, seg, kept: [...keep].sort((a, b) => a - b), discarded: [...dropped], stack: stack.map((s) => [...s] as [number, number]), ...(far ? { far } : {}) });
  };
  snap(1, '保留首尾兩點，把整段 [0, n−1] 推入堆疊', [0, n - 1]);
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    if (b - a < 2) continue;
    let far = -1;
    let maxD = -1;
    for (let i = a + 1; i < b; i++) {
      const d = perpDist(pts[i] as Pt, pts[a] as Pt, pts[b] as Pt);
      if (d > maxD) { maxD = d; far = i; }
    }
    snap(4, `線段 ${a}→${b}：找離弦最遠的點 → 第 ${far} 點，距離 ${maxD.toFixed(1)}`, [a, b], { i: far, d: maxD });
    if (maxD > tolerance) {
      keep.add(far);
      stack.push([far, b], [a, far]);
      snap(6, `${maxD.toFixed(1)} > 容許值 ${tolerance} → 保留第 ${far} 點，拆成 ${a}→${far} 與 ${far}→${b} 兩段遞迴`, [a, b], { i: far, d: maxD });
    } else {
      for (let i = a + 1; i < b; i++) dropped.add(i);
      snap(8, `${maxD.toFixed(1)} ≤ ${tolerance} → 中間 ${b - a - 1} 點全部捨棄，以直線取代`, [a, b], { i: far, d: maxD });
    }
  }
  const kept = [...keep].sort((x, y) => x - y);
  steps.push({ line: 9, note: `完成：${n} 點 → ${kept.length} 點`, seg: [0, n - 1], kept, discarded: [...dropped], stack: [] });
  return { kept, steps };
}
