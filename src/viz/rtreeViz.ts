import { rng, type Pt, type Rect } from '../algorithms/geom';
import { knn } from '../algorithms/knn';
import { createRTree, insertRect, nodeMbr, searchRect, type RStep, type RTree } from '../algorithms/rtree';
import { buttonTool, createPlayer, selectTool, type Frame } from '../core/player';
import { circle, line, rect, text, type Shape } from '../core/scene';
import { layoutTree } from './treeLayout';

export const W = 860;
export const H = 380;
const OX = 20;
const OY = 20;
const PW = 400;
const PH = 340;

export interface DrawOpts {
  hlNode?: number;
  focus?: Rect[];
  newEntry?: Rect;
  query?: Rect;
  itemCls?: (label: string) => string;
  nodeCls?: (id: number) => string;
  /** Draw data items as points instead of boxes. */
  points?: boolean;
}

const depthMap = (t: RTree): Map<number, number> => {
  const m = new Map<number, number>();
  const walk = (id: number, d: number): void => {
    m.set(id, d);
    const n = t.nodes[id];
    if (n && !n.leaf) n.entries.forEach((e) => walk(e.child as number, d + 1));
  };
  walk(t.root, 0);
  return m;
};

const r2s = (key: string, r: Rect, cls: string, pad = 0): Shape =>
  rect(key, OX + r.minX - pad, OY + r.minY - pad, r.maxX - r.minX + pad * 2, r.maxY - r.minY + pad * 2, cls);

/**
 * Draw an R-Tree twice: node MBRs on the plane (left) and the node hierarchy (right).
 *
 * Args:
 *   t: Tree snapshot.
 *   o: Highlight options.
 *
 * Returns:
 *   Shapes for the scene.
 */
export function drawRTree(t: RTree, o: DrawOpts = {}): Shape[] {
  const shapes: Shape[] = [rect('plane', OX, OY, PW, PH, 'plane')];
  const depth = depthMap(t);
  const maxDepth = Math.max(...depth.values());
  if (o.query) shapes.push(r2s('query', o.query, 'qbox'));
  // Outer levels first so deeper (smaller) boxes sit on top.
  const nodes = Object.values(t.nodes).filter((n) => depth.has(n.id)).sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0));
  for (const n of nodes) {
    if (n.entries.length === 0) continue;
    const d = depth.get(n.id) ?? 0;
    const pad = (maxDepth - d) * 3 + 2;
    const extra = o.nodeCls?.(n.id) ?? '';
    shapes.push(r2s(`mbr${n.id}`, nodeMbr(n), `mbr lv${d} ${o.hlNode === n.id ? 'hl' : ''} ${extra}`, pad));
  }
  for (const n of nodes) {
    if (!n.leaf) continue;
    for (const e of n.entries) {
      const cls = `item ${o.itemCls?.(e.item as string) ?? ''}`;
      if (o.points) shapes.push(circle(`it-${e.item}`, OX + e.mbr.minX, OY + e.mbr.minY, 4, cls));
      else shapes.push(r2s(`it-${e.item}`, e.mbr, cls));
    }
  }
  o.focus?.forEach((f, i) => shapes.push(r2s(`focus${i}`, f, 'focus', 1)));
  if (o.newEntry) shapes.push(r2s('new', o.newEntry, 'newentry'));

  // Hierarchy panel.
  const pos = layoutTree(t.root, (id) => {
    const n = t.nodes[id];
    return n && !n.leaf ? n.entries.map((e) => e.child as number) : [];
  }, 400, 40, 90);
  for (const n of nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    if (!n.leaf) n.entries.forEach((e) => {
      const q = pos.get(e.child as number);
      if (q) shapes.push(line(`te${n.id}-${e.child}`, 450 + p.x, p.y + 12, 450 + q.x, q.y - 12, 'edge'));
    });
  }
  for (const n of nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    const d = depth.get(n.id) ?? 0;
    const w = Math.max(34, n.entries.length * 14 + 8);
    shapes.push(rect(`tn${n.id}`, 450 + p.x - w / 2, p.y - 12, w, 24, `box lv${d} ${o.hlNode === n.id ? 'hl' : ''} ${o.nodeCls?.(n.id) ?? ''}`, { rx: 4 }));
    shapes.push(text(`tl${n.id}`, 450 + p.x, p.y + 4, `#${n.id}`, 'lbl sm mono', { 'text-anchor': 'middle' }));
  }
  shapes.push(text('legend', 450, H - 12, '右：樹結構（同色 = 同一層）　左：各節點的 MBR', 'lbl sm dim'));
  return shapes;
}

export function randomBoxes(seed: number, n: number): Rect[] {
  const r = rng(seed);
  return Array.from({ length: n }, () => {
    const x = 10 + r() * (PW - 50);
    const y = 10 + r() * (PH - 50);
    return { minX: x, minY: y, maxX: x + 8 + r() * 28, maxY: y + 8 + r() * 28 };
  });
}

const INSERT_PSEUDO = [
  'INSERT(tree, E):',
  '  N ← root',
  '  while N 非葉：N ← penalty(子MBR, E) 最小的子節點',
  '  把 E 放入葉節點 N',
  '  if N 溢位 (> M)：PickSeeds：浪費面積最大的兩項當種子',
  '    PickNext：偏好差最大者先分配，加到增量小的群',
  '    N 拆成 N 與 NN',
  '  AdjustTree：往上更新 MBR，必要時傳遞分裂',
  '  if root 分裂：新 root(N, NN)',
  '  return',
];

/** R-Tree insertion with Guttman's quadratic split. */
export function rtreeInsertViz(): HTMLElement {
  let seed = 5;
  const program = () => {
    const boxes = randomBoxes(seed, 14);
    const t = createRTree(4);
    const steps: RStep[] = [];
    boxes.forEach((b, i) => insertRect(t, b, `r${i}`, (s) => steps.push(s)));
    const frames: Frame[] = steps.map((s) => ({
      shapes: drawRTree(s.tree, { hlNode: s.node, newEntry: s.newEntry, ...(s.focus ? { focus: s.focus } : {}) }),
      line: s.line,
      note: s.note,
      vars: [['M（最多）', '4'], ['m（最少）', '2'], ['節點數', String(Object.keys(s.tree.nodes).length)]],
    }));
    return { pseudocode: INSERT_PSEUDO, frames };
  };
  const player = createPlayer({
    title: 'R-Tree：ChooseSubtree 與 Quadratic Split', width: W, height: H, ...program(),
    tools: [buttonTool('🎲 換一組資料', () => { seed = Math.floor(Math.random() * 1e6); player.setProgram(program()); })],
  });
  return player.el;
}

const SEARCH_PSEUDO = [
  'SEARCH(node, q):  -- GiST 通用搜尋',
  '  stack ← [root]',
  '  while stack 非空：node ← pop',
  '    for each entry e in node:',
  '      if not Consistent(e.key, q): continue  -- 剪枝',
  '      if node 是葉：',
  '        輸出 e.tid（可能需 recheck）',
  '      else：',
  '        push(e.child)',
  '  return',
];

/** Generic GiST search over an R-Tree with Consistent = `&&`. */
export function gistSearchViz(): HTMLElement {
  let seed = 9;
  let qi = 0;
  const queries: Rect[] = [
    { minX: 120, minY: 90, maxX: 260, maxY: 200 },
    { minX: 20, minY: 220, maxX: 120, maxY: 320 },
    { minX: 250, minY: 20, maxX: 390, maxY: 110 },
  ];
  const program = () => {
    const t = createRTree(4);
    randomBoxes(seed, 24).forEach((b, i) => insertRect(t, b, `r${i}`));
    const q = queries[qi] as Rect;
    const { steps } = searchRect(t, q);
    const visited = new Set<number>([t.root]);
    const frames: Frame[] = [{ shapes: drawRTree(t, { query: q }), line: 1, note: '查詢框（虛線）：找出 bbox 與它重疊（<code>&&</code>）的所有資料' }];
    const hitItems = new Set<string>();
    const rejectItems = new Set<string>();
    steps.forEach((s) => {
      const n = t.nodes[s.node];
      const e = n?.entries[s.entry];
      if (!n || !e) return;
      if (!n.leaf && s.hit) visited.add(e.child as number);
      if (n.leaf) (s.hit ? hitItems : rejectItems).add(e.item as string);
      const vis = new Set(visited);
      const hits = new Set(hitItems);
      const rej = new Set(rejectItems);
      frames.push({
        shapes: drawRTree(t, {
          query: q, hlNode: s.node, focus: [e.mbr],
          itemCls: (l) => (hits.has(l) ? 'ok' : rej.has(l) ? 'bad' : ''),
          nodeCls: (id) => (vis.has(id) ? '' : 'dim'),
        }),
        line: s.line,
        note: s.note,
        vars: [['候選數', String(s.results.length)], ['已讀節點', `${vis.size} / ${Object.keys(t.nodes).length}`]],
      });
    });
    return { pseudocode: SEARCH_PSEUDO, frames };
  };
  const player = createPlayer({
    title: 'GiST 搜尋：Consistent() 決定要不要往下走', width: W, height: H, ...program(),
    tools: [
      selectTool('查詢框', [['0', '中央'], ['1', '左下'], ['2', '右上']], (v) => { qi = Number(v); player.setProgram(program()); }, '0'),
      buttonTool('🎲 換一組資料', () => { seed = Math.floor(Math.random() * 1e6); player.setProgram(program()); }),
    ],
  });
  return player.el;
}

const KNN_PSEUDO = [
  'KNN(q, k):  -- ORDER BY geom <-> q LIMIT k',
  '  PQ ← {(root, 0)}',
  '  while PQ 非空 且 結果 < k:',
  '    x ← PQ.pop_min()',
  '    if x 是資料（距離已精確）:',
  '      輸出 x',
  '    else for each entry e in x:',
  '      內部節點：PQ.push(e.child, minDist(q, e.mbr))',
  '      葉節點：PQ.push(e.tid, 精確距離)  -- recheck',
  '  return 結果',
];

/** Best-first KNN with a priority queue, as GiST executes `<->` ordering. */
export function knnViz(): HTMLElement {
  let seed = 21;
  let k = 4;
  let q: Pt = [200, 170];
  const program = () => {
    const r = rng(seed);
    const pts: Record<string, Pt> = {};
    const t = createRTree(4);
    for (let i = 0; i < 30; i++) {
      const p: Pt = [10 + r() * (PW - 20), 10 + r() * (PH - 20)];
      pts[`p${i}`] = p;
      insertRect(t, { minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] }, `p${i}`);
    }
    const { steps } = knn(t, q, k, pts);
    const frames: Frame[] = steps.map((s) => {
      const done = new Set(s.results.map((x) => x.item));
      const queued = new Map(s.queue.map((x) => [x.ref, x]));
      const radius = s.popped?.d ?? 0;
      const shapes = drawRTree(t, {
        points: true,
        itemCls: (l) => (done.has(l) ? 'ok' : queued.has(l) ? 'hl' : ''),
        nodeCls: (id) => (queued.has(`n${id}`) ? 'hl' : ''),
      }).filter((sh) => !sh.key.startsWith('t') && sh.key !== 'legend');
      shapes.push(circle('radius', OX + q[0], OY + q[1], Math.max(radius, 0.1), 'search-radius'));
      shapes.push(circle('q', OX + q[0], OY + q[1], 6, 'qpt'));
      s.results.forEach((x, i) => {
        const p = pts[x.item] as Pt;
        shapes.push(text(`rank-${x.item}`, OX + p[0] + 7, OY + p[1] - 6, String(i + 1), 'lbl sm ok'));
      });
      // Priority queue panel.
      shapes.push(text('pq-title', 450, 30, 'Priority Queue（依距離由小到大）', 'lbl'));
      s.queue.slice(0, 11).forEach((x, i) => {
        shapes.push(rect(`pq-${x.ref}`, 450, 42 + i * 27, 190, 22, `box ${x.isNode ? '' : 'data'}`, { rx: 3 }));
        shapes.push(text(`pqt-${x.ref}`, 458, 58 + i * 27, `${x.isNode ? '節點 #' + x.ref.slice(1) : '資料 ' + x.ref}`, 'lbl sm mono'));
        shapes.push(text(`pqd-${x.ref}`, 632, 58 + i * 27, x.d.toFixed(1), 'lbl sm mono', { 'text-anchor': 'end' }));
      });
      if (s.queue.length > 11) shapes.push(text('pq-more', 450, 42 + 11 * 27 + 14, `…還有 ${s.queue.length - 11} 項`, 'lbl sm dim'));
      shapes.push(text('res-title', 670, 30, `結果（k = ${k}）`, 'lbl'));
      s.results.forEach((x, i) => {
        shapes.push(rect(`res-${x.item}`, 670, 42 + i * 27, 170, 22, 'box ok', { rx: 3 }));
        shapes.push(text(`rest-${x.item}`, 678, 58 + i * 27, `${i + 1}. ${x.item}　${x.d.toFixed(1)}`, 'lbl sm mono'));
      });
      return { shapes, line: s.line, note: s.note, vars: [['佇列長度', String(s.queue.length)], ['已輸出', `${s.results.length} / ${k}`]] };
    });
    return { pseudocode: KNN_PSEUDO, frames };
  };
  const player = createPlayer({
    title: 'KNN：最佳優先搜尋（點擊左側平面可移動查詢點）', width: W, height: H, ...program(),
    tools: [
      selectTool('k =', [['1', '1'], ['3', '3'], ['4', '4'], ['6', '6']], (v) => { k = Number(v); player.setProgram(program()); }, '4'),
      buttonTool('🎲 換一組資料', () => { seed = Math.floor(Math.random() * 1e6); player.setProgram(program()); }),
    ],
    onCanvasClick: (x, y) => {
      if (x < OX || x > OX + PW || y < OY || y > OY + PH) return;
      q = [x - OX, y - OY];
      player.setProgram(program());
    },
  });
  return player.el;
}
