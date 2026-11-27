import type { Pt, Rect } from './geom';

export type Side = 'left' | 'right' | 'bottom' | 'top';

export interface ClipStep {
  line: number;
  note: string;
  side: Side | null;
  /** Current input polygon for this pass. */
  input: Pt[];
  /** Output being built in this pass. */
  output: Pt[];
  /** Edge under test, as two points. */
  edge?: [Pt, Pt];
}

const inside = (p: Pt, side: Side, r: Rect): boolean =>
  side === 'left' ? p[0] >= r.minX : side === 'right' ? p[0] <= r.maxX : side === 'bottom' ? p[1] >= r.minY : p[1] <= r.maxY;

function intersect(a: Pt, b: Pt, side: Side, r: Rect): Pt {
  if (side === 'left' || side === 'right') {
    const x = side === 'left' ? r.minX : r.maxX;
    const t = (x - a[0]) / (b[0] - a[0]);
    return [x, a[1] + t * (b[1] - a[1])];
  }
  const y = side === 'bottom' ? r.minY : r.maxY;
  const t = (y - a[1]) / (b[1] - a[1]);
  return [a[0] + t * (b[0] - a[0]), y];
}

const SIDE_NAME: Record<Side, string> = { left: '左', right: '右', bottom: '上', top: '下' };

/**
 * Sutherland–Hodgman polygon clipping against an axis-aligned rectangle
 * (the tile extent plus buffer, as in ST_AsMVTGeom).
 *
 * Args:
 *   poly: Polygon ring (open).
 *   r: Clip rectangle.
 *
 * Returns:
 *   Clipped ring and a trace with one pass per rectangle side.
 */
export function clipPolygon(poly: readonly Pt[], r: Rect): { ring: Pt[]; steps: ClipStep[] } {
  let input: Pt[] = [...poly];
  const steps: ClipStep[] = [];
  for (const side of ['left', 'right', 'bottom', 'top'] as const) {
    const output: Pt[] = [];
    steps.push({ line: 1, side, input: [...input], output: [], note: `對矩形「${SIDE_NAME[side]}」邊做一輪裁切（輸入 ${input.length} 點）` });
    for (let i = 0; i < input.length; i++) {
      const cur = input[i] as Pt;
      const prev = input[(i + input.length - 1) % input.length] as Pt;
      const ci = inside(cur, side, r);
      const pi = inside(prev, side, r);
      let note: string;
      let line: number;
      if (ci && pi) { output.push(cur); line = 4; note = '內 → 內：輸出終點'; }
      else if (ci && !pi) { output.push(intersect(prev, cur, side, r), cur); line = 5; note = '外 → 內：輸出交點與終點'; }
      else if (!ci && pi) { output.push(intersect(prev, cur, side, r)); line = 6; note = '內 → 外：只輸出交點'; }
      else { line = 7; note = '外 → 外：什麼都不輸出'; }
      steps.push({ line, side, input: [...input], output: [...output], edge: [prev, cur], note });
    }
    input = output;
    if (input.length === 0) break;
  }
  steps.push({ line: 8, side: null, input: [...input], output: [...input], note: `完成：輸出 ${input.length} 點的多邊形` });
  return { ring: input, steps };
}
