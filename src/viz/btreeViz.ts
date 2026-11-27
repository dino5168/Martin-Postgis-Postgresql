import { createBTree, insert, search, type BStep, type BTree } from '../algorithms/btree';
import { rng } from '../algorithms/geom';
import { buttonTool, createPlayer, selectTool, type Frame } from '../core/player';
import { line, rect, text, type Shape } from '../core/scene';
import { layoutTree } from './treeLayout';

const W = 860;
const H = 340;
const SLOT = 30;

const PSEUDO = [
  'INSERT(tree, key):',
  '  node ← root',
  '  while node 不是葉節點:',
  '    node ← 第一個「分隔鍵 > key」左側的子節點',
  '  依序把 key 放進 node',
  '  while node.keys 數量 > MAX:',
  '    分裂 node → (left, right)，分隔鍵往上送',
  '    把分隔鍵插入 parent；node ← parent',
  '    若 node 是 root：建立新 root(left, right)',
  '  return',
];

function draw(t: BTree, s: BStep): Shape[] {
  const pos = layoutTree(t.root, (id) => (t.nodes[id]?.leaf ? [] : t.nodes[id]?.children ?? []), W - 20, 40, 95);
  const shapes: Shape[] = [];
  const nodeW = (t.maxKeys + 1) * SLOT;
  const ev = s.ev;
  // Edges first so boxes paint over them.
  for (const n of Object.values(t.nodes)) {
    const p = pos.get(n.id);
    if (!p || n.leaf) continue;
    n.children.forEach((c, i) => {
      const q = pos.get(c);
      if (!q) return;
      const x1 = p.x - nodeW / 2 + i * (nodeW / Math.max(1, n.children.length)) + nodeW / Math.max(1, n.children.length) / 2;
      shapes.push(line(`e${n.id}-${c}`, x1 + 10, p.y + 14, q.x + 10, q.y - 14, 'edge'));
    });
  }
  for (const n of Object.values(t.nodes)) {
    const p = pos.get(n.id);
    if (!p) continue;
    if (n.leaf && n.next !== null) {
      const q = pos.get(n.next);
      if (q) shapes.push(line(`l${n.id}`, p.x + nodeW / 2 + 10, p.y, q.x - nodeW / 2 + 10, q.y, 'edge link'));
    }
    const hl = ev.node === n.id || (ev.kind === 'split' && ev.right === n.id);
    const cls = `box ${hl ? (ev.kind === 'found' ? 'ok' : ev.kind === 'missing' ? 'bad' : 'hl') : ''} ${n.keys.length > t.maxKeys ? 'warn' : ''}`;
    shapes.push(rect(`n${n.id}`, p.x - nodeW / 2 + 10, p.y - 14, nodeW, 28, cls, { rx: 4 }));
    n.keys.forEach((k, i) => {
      const key = n.leaf ? `k${k}` : `s${n.id}-${k}`;
      const isNew = ev.kind === 'leaf-insert' && ev.key === k && n.leaf;
      shapes.push(text(key, p.x - nodeW / 2 + 10 + SLOT * (i + 0.5), p.y + 5, String(k), `lbl mono ${isNew ? 'hl' : ''}`, { 'text-anchor': 'middle' }));
    });
  }
  shapes.push(text('legend', 12, H - 12, `MAX = ${t.maxKeys} 鍵／節點　虛線 = 葉節點右鏈（range scan 沿它走）`, 'lbl sm dim'));
  return shapes;
}

function build(maxKeys: number, keys: number[], probe: number): Frame[] {
  const t: BTree = createBTree(maxKeys);
  const steps: BStep[] = [];
  keys.forEach((k) => insert(t, k, (s) => steps.push(s)));
  const searchSteps: BStep[] = [];
  search(t, probe, (s) => searchSteps.push(s));
  // Search pseudocode lines differ; map them onto the descent lines of INSERT.
  const searchLine: Record<number, number> = { 1: 1, 3: 3, 5: 4 };
  return [
    ...steps.map((s) => ({ shapes: draw(s.tree, s), line: s.ev.line, note: s.ev.note, vars: [['插入序列', keys.join(', ')], ['樹高', String(heightOf(s.tree))]] as Array<[string, string]> })),
    ...searchSteps.map((s) => ({ shapes: draw(s.tree, s), line: searchLine[s.ev.line], note: `<b>查詢</b>：${s.ev.note}`, vars: [['查詢鍵', String(probe)], ['讀取頁數', '= 樹高（每層一頁）']] as Array<[string, string]> })),
  ];
}

function heightOf(t: BTree): number {
  let h = 1;
  for (let n = t.nodes[t.root]; n && !n.leaf; n = t.nodes[n.children[0] as number]) h++;
  return h;
}

/** B+Tree insertion/split and point-lookup animation. */
export function btreeViz(): HTMLElement {
  let maxKeys = 3;
  let keys = [10, 20, 5, 6, 12, 30, 7, 17, 3, 25, 28, 40, 1, 14];
  const program = () => ({ pseudocode: PSEUDO, frames: build(maxKeys, keys, 17) });
  const player = createPlayer({
    title: 'B+Tree：插入、分裂與查詢', width: W, height: H, ...program(),
    tools: [
      selectTool('每節點最多', [['3', '3 鍵'], ['4', '4 鍵']], (v) => { maxKeys = Number(v); player.setProgram(program()); }, '3'),
      buttonTool('🎲 隨機序列', () => {
        const r = rng(Date.now());
        const set = new Set<number>();
        while (set.size < 14) set.add(1 + Math.floor(r() * 60));
        keys = [...set, 17].slice(0, 14);
        if (!keys.includes(17)) keys[keys.length - 1] = 17;
        player.setProgram(program());
      }),
    ],
  });
  return player.el;
}
