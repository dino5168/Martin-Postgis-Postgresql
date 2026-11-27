import type { Pt } from './geom';

export interface RayStep {
  line: number;
  note: string;
  edge: number;
  /** x of the ray crossing for this edge, when it crosses. */
  crossX: number | null;
  inside: boolean;
  crossings: number[];
}

/**
 * Crossing-number test: cast a ray to +x and count edge crossings (odd = inside).
 *
 * The half-open rule `(yi > py) != (yj > py)` counts a vertex exactly once and
 * ignores horizontal edges, so rays through vertices stay correct.
 *
 * Args:
 *   p: Query point.
 *   ring: Polygon ring (open; last vertex connects back to the first).
 *
 * Returns:
 *   Inside flag and a per-edge trace.
 */
export function rayCast(p: Pt, ring: readonly Pt[]): { inside: boolean; steps: RayStep[] } {
  const steps: RayStep[] = [];
  const crossings: number[] = [];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i] as Pt;
    const b = ring[j] as Pt;
    const straddles = (a[1] > p[1]) !== (b[1] > p[1]);
    if (!straddles) {
      steps.push({ line: 2, edge: j, crossX: null, inside, crossings: [...crossings], note: `邊 ${j}→${i}：兩端點都在射線同一側 → 不可能相交` });
      continue;
    }
    const x = ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0];
    if (p[0] < x) {
      inside = !inside;
      crossings.push(x);
      steps.push({ line: 4, edge: j, crossX: x, inside, crossings: [...crossings], note: `邊 ${j}→${i} 跨過射線高度，交點 x=${x.toFixed(0)} 在點的右邊 → 交點數 ${crossings.length}，inside = ${inside}` });
    } else {
      steps.push({ line: 3, edge: j, crossX: x, inside, crossings: [...crossings], note: `邊 ${j}→${i} 跨過射線高度，但交點 x=${x.toFixed(0)} 在點的左邊 → 不算` });
    }
  }
  steps.push({ line: 5, edge: -1, crossX: null, inside, crossings: [...crossings], note: `共 ${crossings.length} 個交點（${crossings.length % 2 === 1 ? '奇數 → 在內部' : '偶數 → 在外部'}）` });
  return { inside, steps };
}
