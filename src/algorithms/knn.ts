import { dist, minDist, type Pt } from './geom';
import type { RTree } from './rtree';

export interface QItem {
  /** `n12` for node 12, or the item label for data. */
  ref: string;
  d: number;
  isNode: boolean;
}

export interface KnnStep {
  line: number;
  note: string;
  popped: QItem | null;
  queue: QItem[];
  results: Array<{ item: string; d: number }>;
}

/**
 * Best-first KNN (Hjaltason & Samet) as GiST runs `ORDER BY geom <-> p LIMIT k`.
 *
 * Index keys only give a lower bound (box distance), so data items are queued
 * with their exact distance before being emitted ("recheck").
 *
 * Args:
 *   t: R-Tree whose leaf entries are points (zero-area boxes).
 *   q: Query point.
 *   k: Number of neighbours.
 *   points: Exact geometry per item label.
 *
 * Returns:
 *   The k nearest items in order, and a trace.
 */
export function knn(t: RTree, q: Pt, k: number, points: Record<string, Pt>): { results: Array<{ item: string; d: number }>; steps: KnnStep[] } {
  const queue: QItem[] = [{ ref: `n${t.root}`, d: 0, isNode: true }];
  const results: Array<{ item: string; d: number }> = [];
  const steps: KnnStep[] = [];
  const snap = (line: number, note: string, popped: QItem | null): void => {
    steps.push({ line, note, popped, queue: [...queue].sort((a, b) => a.d - b.d), results: [...results] });
  };
  snap(1, '把 root 放入 priority queue（距離 0）', null);
  while (queue.length > 0 && results.length < k) {
    queue.sort((a, b) => a.d - b.d);
    const top = queue.shift() as QItem;
    if (!top.isNode) {
      results.push({ item: top.ref, d: top.d });
      snap(5, `取出 ${top.ref}（${top.d.toFixed(1)}）：佇列中沒有更近的東西 → 輸出第 ${results.length} 名`, top);
      continue;
    }
    const n = t.nodes[Number(top.ref.slice(1))];
    if (!n) throw new Error(`node ${top.ref} missing`);
    for (const e of n.entries) {
      if (n.leaf) {
        const p = points[e.item as string];
        if (!p) throw new Error(`point ${e.item} missing`);
        queue.push({ ref: e.item as string, d: dist(q, p), isNode: false });
      } else {
        queue.push({ ref: `n${e.child}`, d: minDist(q, e.mbr), isNode: true });
      }
    }
    snap(n.leaf ? 8 : 7, n.leaf
      ? `展開葉節點 #${n.id}：${n.entries.length} 筆資料以精確距離入列`
      : `展開節點 #${n.id}：${n.entries.length} 個子節點以 MBR 最小距離（下界）入列`, top);
  }
  snap(9, `已取得 ${results.length} 筆 → LIMIT 滿足，停止（其餘子樹完全不讀）`, null);
  return { results, steps };
}
