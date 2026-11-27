import { area, enlargement, intersects, union, unionAll, type Rect } from './geom';

export interface REntry {
  mbr: Rect;
  /** Child node id for internal entries. */
  child?: number;
  /** Data item label for leaf entries (stands in for a heap TID). */
  item?: string;
}

export interface RNode {
  id: number;
  leaf: boolean;
  entries: REntry[];
}

export interface RTree {
  nodes: Record<number, RNode>;
  root: number;
  nextId: number;
  /** Max entries per node (M); min fill m = floor(M / 2). */
  max: number;
}

export type RStepKind = 'choose' | 'place' | 'split-seeds' | 'split-assign' | 'split-done' | 'adjust' | 'new-root' | 'done';

export interface RStep {
  tree: RTree;
  kind: RStepKind;
  line: number;
  note: string;
  /** Node being worked on. */
  node: number;
  /** Candidate entry MBRs being compared (choose), or group boxes (split). */
  focus?: Rect[];
  /** Entry being inserted. */
  newEntry: Rect;
}

export function createRTree(max = 4): RTree {
  return { nodes: { 0: { id: 0, leaf: true, entries: [] } }, root: 0, nextId: 1, max };
}

export const cloneRTree = (t: RTree): RTree => ({
  ...t,
  nodes: Object.fromEntries(Object.values(t.nodes).map((n) => [n.id, { ...n, entries: n.entries.map((e) => ({ ...e })) }])),
});

const get = (t: RTree, id: number): RNode => {
  const n = t.nodes[id];
  if (!n) throw new Error(`rtree node ${id} missing`);
  return n;
};

export const nodeMbr = (n: RNode): Rect => unionAll(n.entries.map((e) => e.mbr));

/**
 * Guttman's quadratic split: pick the two most wasteful seeds, then greedily
 * assign the entry with the strongest group preference.
 *
 * Args:
 *   entries: M + 1 entries of an overflowing node.
 *   minFill: Minimum entries per group (m).
 *   onSeeds: Optional callback for animation.
 *
 * Returns:
 *   Two groups of entries.
 */
export function quadraticSplit(entries: readonly REntry[], minFill: number, onSeeds?: (a: REntry, b: REntry, waste: number) => void, onAssign?: (g1: REntry[], g2: REntry[], e: REntry, toFirst: boolean, d1: number, d2: number) => void): [REntry[], REntry[]] {
  let worst = -Infinity;
  let si = 0;
  let sj = 1;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = (entries[i] as REntry).mbr;
      const b = (entries[j] as REntry).mbr;
      const waste = area(union(a, b)) - area(a) - area(b);
      if (waste > worst) { worst = waste; si = i; sj = j; }
    }
  }
  const g1 = [entries[si] as REntry];
  const g2 = [entries[sj] as REntry];
  onSeeds?.(g1[0] as REntry, g2[0] as REntry, worst);
  const rest = entries.filter((_, k) => k !== si && k !== sj);
  while (rest.length > 0) {
    // If one group must take all remaining entries to reach m, give them all.
    if (g1.length + rest.length === minFill) { g1.push(...rest.splice(0)); break; }
    if (g2.length + rest.length === minFill) { g2.push(...rest.splice(0)); break; }
    const b1 = unionAll(g1.map((e) => e.mbr));
    const b2 = unionAll(g2.map((e) => e.mbr));
    let best = 0;
    let bestDiff = -Infinity;
    rest.forEach((e, k) => {
      const diff = Math.abs(enlargement(b1, e.mbr) - enlargement(b2, e.mbr));
      if (diff > bestDiff) { bestDiff = diff; best = k; }
    });
    const [e] = rest.splice(best, 1) as [REntry];
    const d1 = enlargement(b1, e.mbr);
    const d2 = enlargement(b2, e.mbr);
    // Tie-break: smaller area, then fewer entries (Guttman PickNext/QS3).
    const toFirst = d1 !== d2 ? d1 < d2 : area(b1) !== area(b2) ? area(b1) < area(b2) : g1.length <= g2.length;
    (toFirst ? g1 : g2).push(e);
    onAssign?.(g1, g2, e, toFirst, d1, d2);
  }
  return [g1, g2];
}

/**
 * Insert a rectangle into the R-Tree (ChooseLeaf → place → split → AdjustTree).
 *
 * Args:
 *   t: Tree, mutated.
 *   mbr: Bounding box of the new item.
 *   item: Label for the item.
 *   record: Optional animation sink.
 */
export function insertRect(t: RTree, mbr: Rect, item: string, record?: (s: RStep) => void): void {
  const emit = (kind: RStepKind, line: number, nodeId: number, note: string, focus?: Rect[]): void =>
    record?.({ tree: cloneRTree(t), kind, line, node: nodeId, note, newEntry: mbr, ...(focus ? { focus } : {}) });

  const path: number[] = [];
  let cur = get(t, t.root);
  while (!cur.leaf) {
    path.push(cur.id);
    // GiST Penalty for 2D boxes = area enlargement; tie → smaller area.
    let best = cur.entries[0] as REntry;
    let bestPen = Infinity;
    for (const e of cur.entries) {
      const pen = enlargement(e.mbr, mbr);
      if (pen < bestPen || (pen === bestPen && area(e.mbr) < area(best.mbr))) { bestPen = pen; best = e; }
    }
    emit('choose', 2, cur.id, `ChooseSubtree：比較 ${cur.entries.length} 個子節點的 penalty（面積增量），選增量最小者（${bestPen.toFixed(0)}）`, [best.mbr]);
    cur = get(t, best.child as number);
  }
  cur.entries.push({ mbr, item });
  emit('place', 3, cur.id, `放入葉節點 #${cur.id}（現有 ${cur.entries.length} / ${t.max}）`);

  let n = cur;
  let splitSibling: RNode | null = null;
  if (n.entries.length > t.max) splitSibling = splitNode(t, n, emit);

  // AdjustTree: walk up fixing parent MBRs and propagating splits.
  while (path.length > 0) {
    const parent = get(t, path.pop() as number);
    const entry = parent.entries.find((e) => e.child === n.id) as REntry;
    entry.mbr = nodeMbr(n);
    if (splitSibling) {
      parent.entries.push({ mbr: nodeMbr(splitSibling), child: splitSibling.id });
      emit('adjust', 7, parent.id, `AdjustTree：父節點 #${parent.id} 更新 MBR，並加入新節點 #${splitSibling.id}`);
      splitSibling = parent.entries.length > t.max ? splitNode(t, parent, emit) : null;
    } else {
      emit('adjust', 7, parent.id, `AdjustTree：父節點 #${parent.id} 擴大 MBR 以包住新資料`);
    }
    n = parent;
  }
  if (splitSibling) {
    const root: RNode = { id: t.nextId++, leaf: false, entries: [{ mbr: nodeMbr(n), child: n.id }, { mbr: nodeMbr(splitSibling), child: splitSibling.id }] };
    t.nodes[root.id] = root;
    t.root = root.id;
    emit('new-root', 8, root.id, 'root 分裂 → 新 root，樹高 +1');
  }
  emit('done', 9, t.root, '插入完成');
}

function splitNode(t: RTree, n: RNode, emit: (kind: RStepKind, line: number, nodeId: number, note: string, focus?: Rect[]) => void): RNode {
  const minFill = Math.floor(t.max / 2);
  const all = n.entries;
  const sibling: RNode = { id: t.nextId++, leaf: n.leaf, entries: [] };
  const [g1, g2] = quadraticSplit(all, minFill,
    (a, b, waste) => emit('split-seeds', 4, n.id, `節點 #${n.id} 溢位（${all.length} > ${t.max}）→ PickSeeds：浪費面積最大的一對（${waste.toFixed(0)}）當種子`, [a.mbr, b.mbr]),
    (a, b, e, first, d1, d2) => emit('split-assign', 5, n.id, `PickNext：此項放到 ${first ? '左' : '右'} 群（增量 ${d1.toFixed(0)} vs ${d2.toFixed(0)}）`, [unionAll(a.map((x) => x.mbr)), unionAll(b.map((x) => x.mbr)), e.mbr]));
  n.entries = g1;
  sibling.entries = g2;
  t.nodes[sibling.id] = sibling;
  emit('split-done', 6, n.id, `分裂完成：#${n.id}（${g1.length} 項）與新節點 #${sibling.id}（${g2.length} 項）`, [nodeMbr(n), nodeMbr(sibling)]);
  return sibling;
}

export interface SearchStep {
  node: number;
  entry: number;
  hit: boolean;
  line: number;
  note: string;
  results: string[];
}

/**
 * Generic GiST search: descend every subtree whose key is Consistent with the query.
 *
 * Args:
 *   t: Tree to search.
 *   q: Query box; Consistent = overlap (`&&`).
 *
 * Returns:
 *   Matching items and the per-entry trace.
 */
export function searchRect(t: RTree, q: Rect): { results: string[]; steps: SearchStep[] } {
  const results: string[] = [];
  const steps: SearchStep[] = [];
  const stack = [t.root];
  while (stack.length > 0) {
    const n = get(t, stack.pop() as number);
    n.entries.forEach((e, i) => {
      const hit = intersects(e.mbr, q);
      if (hit && n.leaf) results.push(e.item as string);
      if (hit && !n.leaf) stack.push(e.child as number);
      steps.push({
        node: n.id, entry: i, hit, results: [...results], line: n.leaf ? (hit ? 6 : 4) : hit ? 8 : 4,
        note: n.leaf
          ? hit ? `葉節點 #${n.id}：${e.item} 的 bbox 與查詢框重疊 → 候選（之後由 recheck 做精確判斷）` : `葉節點 #${n.id}：${e.item} 不重疊，略過`
          : hit ? `內部節點 #${n.id}：子樹 #${e.child} 的 MBR Consistent → 推入堆疊（可能同時走多條路徑）` : `內部節點 #${n.id}：子樹 #${e.child} 不 Consistent → 整棵子樹剪枝`,
      });
    });
  }
  return { results, steps };
}

export function allItems(t: RTree): string[] {
  return Object.values(t.nodes).filter((n) => n.leaf).flatMap((n) => n.entries.map((e) => e.item as string));
}

/** Depth of every leaf, for the balanced-tree invariant. */
export function leafDepths(t: RTree): number[] {
  const out: number[] = [];
  const walk = (id: number, d: number): void => {
    const n = get(t, id);
    if (n.leaf) out.push(d);
    else n.entries.forEach((e) => walk(e.child as number, d + 1));
  };
  walk(t.root, 0);
  return out;
}
