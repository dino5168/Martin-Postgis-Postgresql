export interface BNode {
  id: number;
  leaf: boolean;
  keys: number[];
  children: number[];
  /** Right sibling link (leaf chain); nbtree keeps one on every level (Lehman–Yao B-link). */
  next: number | null;
}

export interface BTree {
  nodes: Record<number, BNode>;
  root: number;
  nextId: number;
  maxKeys: number;
}

export type BEvent =
  | { kind: 'visit'; node: number; line: number; note: string }
  | { kind: 'leaf-insert'; node: number; key: number; line: number; note: string }
  | { kind: 'split'; node: number; right: number; sep: number; line: number; note: string }
  | { kind: 'new-root'; node: number; line: number; note: string }
  | { kind: 'found' | 'missing'; node: number; line: number; note: string };

export interface BStep {
  tree: BTree;
  ev: BEvent;
}

export function createBTree(maxKeys: number): BTree {
  if (maxKeys < 2) throw new RangeError('maxKeys must be >= 2');
  return { nodes: { 0: { id: 0, leaf: true, keys: [], children: [], next: null } }, root: 0, nextId: 1, maxKeys };
}

export const cloneTree = (t: BTree): BTree => ({
  ...t,
  nodes: Object.fromEntries(Object.values(t.nodes).map((n) => [n.id, { ...n, keys: [...n.keys], children: [...n.children] }])),
});

const node = (t: BTree, id: number): BNode => {
  const n = t.nodes[id];
  if (!n) throw new Error(`node ${id} missing`);
  return n;
};

/** Index of the child to follow: first separator greater than key (keys equal go right). */
const childIndex = (n: BNode, key: number): number => {
  let i = 0;
  while (i < n.keys.length && key >= (n.keys[i] as number)) i++;
  return i;
};

/**
 * Insert a key into a B+Tree, splitting full nodes bottom-up.
 *
 * Args:
 *   t: Tree, mutated in place.
 *   key: Key to insert (duplicates allowed, placed after equals).
 *   record: Receives a snapshot after every notable event, for animation.
 */
export function insert(t: BTree, key: number, record?: (s: BStep) => void): void {
  const emit = (ev: BEvent): void => record?.({ tree: cloneTree(t), ev });
  const path: number[] = [];
  let cur = node(t, t.root);
  emit({ kind: 'visit', node: cur.id, line: 1, note: `從 root 開始找 ${key} 應放的葉節點` });
  while (!cur.leaf) {
    path.push(cur.id);
    const i = childIndex(cur, key);
    cur = node(t, cur.children[i] as number);
    emit({ kind: 'visit', node: cur.id, line: 3, note: `${key} 與分隔鍵比較 → 往第 ${i + 1} 個子節點` });
  }
  const pos = childIndex(cur, key);
  cur.keys.splice(pos, 0, key);
  emit({ kind: 'leaf-insert', node: cur.id, key, line: 4, note: `在葉節點依序插入 ${key}` });

  let n = cur;
  while (n.keys.length > t.maxKeys) {
    const right: BNode = { id: t.nextId++, leaf: n.leaf, keys: [], children: [], next: null };
    let sep: number;
    if (n.leaf) {
      // Leaf split copies the separator up: the key stays in the right leaf.
      const mid = Math.ceil(n.keys.length / 2);
      right.keys = n.keys.splice(mid);
      sep = right.keys[0] as number;
      right.next = n.next;
      n.next = right.id;
    } else {
      // Internal split moves the middle key up; it no longer exists at this level.
      const mid = Math.floor(n.keys.length / 2);
      sep = n.keys[mid] as number;
      right.keys = n.keys.splice(mid + 1);
      n.keys.splice(mid, 1);
      right.children = n.children.splice(mid + 1);
    }
    t.nodes[right.id] = right;
    const parentId = path.pop();
    if (parentId === undefined) {
      const root: BNode = { id: t.nextId++, leaf: false, keys: [sep], children: [n.id, right.id], next: null };
      t.nodes[root.id] = root;
      t.root = root.id;
      emit({ kind: 'split', node: n.id, right: right.id, sep, line: 6, note: `節點超過 ${t.maxKeys} 個鍵 → 分裂，分隔鍵 ${sep} 上移` });
      emit({ kind: 'new-root', node: root.id, line: 8, note: '分裂到 root → 建立新 root，樹高 +1（B+Tree 只會從上方長高）' });
      return;
    }
    const parent = node(t, parentId);
    const ci = parent.children.indexOf(n.id);
    parent.keys.splice(ci, 0, sep);
    parent.children.splice(ci + 1, 0, right.id);
    emit({ kind: 'split', node: n.id, right: right.id, sep, line: 7, note: `節點超過 ${t.maxKeys} 個鍵 → 分裂，分隔鍵 ${sep} 插入父節點` });
    n = parent;
  }
  emit({ kind: 'visit', node: n.id, line: 9, note: '完成：所有葉節點仍在同一層' });
}

/**
 * Point lookup from root to leaf.
 *
 * Returns:
 *   Whether the key exists.
 */
export function search(t: BTree, key: number, record?: (s: BStep) => void): boolean {
  const emit = (ev: BEvent): void => record?.({ tree: cloneTree(t), ev });
  let cur = node(t, t.root);
  emit({ kind: 'visit', node: cur.id, line: 1, note: `從 root 開始找 ${key}` });
  while (!cur.leaf) {
    const i = childIndex(cur, key);
    cur = node(t, cur.children[i] as number);
    emit({ kind: 'visit', node: cur.id, line: 3, note: `二分比較分隔鍵 → 第 ${i + 1} 個子節點` });
  }
  const ok = cur.keys.includes(key);
  emit({ kind: ok ? 'found' : 'missing', node: cur.id, line: 5, note: ok ? `在葉節點找到 ${key} → 取出 TID 回 heap 讀列` : `葉節點沒有 ${key}` });
  return ok;
}

/** Keys in order by walking the leaf chain (what an index range scan does). */
export function leafScan(t: BTree): number[] {
  let cur = node(t, t.root);
  while (!cur.leaf) cur = node(t, cur.children[0] as number);
  const out: number[] = [];
  for (let n: BNode | undefined = cur; n; n = n.next === null ? undefined : node(t, n.next)) out.push(...n.keys);
  return out;
}

export function height(t: BTree): number {
  let h = 1;
  for (let cur = node(t, t.root); !cur.leaf; cur = node(t, cur.children[0] as number)) h++;
  return h;
}
