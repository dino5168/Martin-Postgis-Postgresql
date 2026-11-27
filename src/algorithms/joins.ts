export interface Row {
  id: string;
  key: number;
}

export interface JoinStep {
  line: number;
  note: string;
  /** Outer / inner row ids currently compared. */
  outer?: string;
  inner?: string;
  match?: boolean;
  /** Hash table contents: bucket → row ids (hash join only). */
  buckets?: string[][];
  bucket?: number;
  output: Array<[string, string]>;
  /** Comparisons so far, to contrast costs. */
  cmp: number;
}

export type JoinMethod = 'nested' | 'hash' | 'merge';

/**
 * Nested loop join: for every outer row scan the whole inner relation.
 *
 * Returns:
 *   Output pairs and trace; O(N·M) comparisons.
 */
export function nestedLoop(outer: readonly Row[], inner: readonly Row[]): { output: Array<[string, string]>; steps: JoinStep[] } {
  const output: Array<[string, string]> = [];
  const steps: JoinStep[] = [];
  let cmp = 0;
  for (const o of outer) {
    for (const i of inner) {
      cmp++;
      const match = o.key === i.key;
      if (match) output.push([o.id, i.id]);
      steps.push({ line: match ? 3 : 2, outer: o.id, inner: i.id, match, output: [...output], cmp, note: `比較 ${o.id}.key=${o.key} 與 ${i.id}.key=${i.key}${match ? ' → 相等，輸出' : ''}` });
    }
  }
  steps.push({ line: 4, output: [...output], cmp, note: `完成：共比較 ${cmp} 次（N × M）` });
  return { output, steps };
}

/**
 * Hash join: build a hash table on the inner (smaller) side, then probe with each outer row.
 *
 * Args:
 *   nBuckets: Bucket count; PostgreSQL sizes this from work_mem and estimated rows.
 */
export function hashJoin(outer: readonly Row[], inner: readonly Row[], nBuckets = 4): { output: Array<[string, string]>; steps: JoinStep[] } {
  const buckets: string[][] = Array.from({ length: nBuckets }, () => []);
  const byId = new Map(inner.map((r) => [r.id, r]));
  const output: Array<[string, string]> = [];
  const steps: JoinStep[] = [];
  const snap = (): string[][] => buckets.map((b) => [...b]);
  let cmp = 0;
  for (const i of inner) {
    const b = i.key % nBuckets;
    (buckets[b] as string[]).push(i.id);
    steps.push({ line: 1, inner: i.id, bucket: b, buckets: snap(), output: [], cmp, note: `Build：${i.id}.key=${i.key} → hash % ${nBuckets} = bucket ${b}` });
  }
  for (const o of outer) {
    const b = o.key % nBuckets;
    steps.push({ line: 3, outer: o.id, bucket: b, buckets: snap(), output: [...output], cmp, note: `Probe：${o.id}.key=${o.key} → 只看 bucket ${b}` });
    for (const id of buckets[b] as string[]) {
      cmp++;
      const r = byId.get(id) as Row;
      const match = r.key === o.key;
      if (match) output.push([o.id, r.id]);
      steps.push({ line: match ? 5 : 4, outer: o.id, inner: r.id, match, bucket: b, buckets: snap(), output: [...output], cmp, note: `bucket ${b} 內比對 ${r.id}.key=${r.key}${match ? ' → 相等，輸出' : '（同 bucket 不同鍵）'}` });
    }
  }
  steps.push({ line: 6, buckets: snap(), output: [...output], cmp, note: `完成：比較 ${cmp} 次，約 O(N + M)；代價是要先建表（需 work_mem）` });
  return { output, steps };
}

/**
 * Merge join on inputs sorted by key; handles duplicate keys by rescanning the inner run.
 */
export function mergeJoin(outerIn: readonly Row[], innerIn: readonly Row[]): { output: Array<[string, string]>; steps: JoinStep[] } {
  const outer = [...outerIn].sort((a, b) => a.key - b.key);
  const inner = [...innerIn].sort((a, b) => a.key - b.key);
  const output: Array<[string, string]> = [];
  const steps: JoinStep[] = [];
  let cmp = 0;
  let i = 0;
  let j = 0;
  steps.push({ line: 1, output: [], cmp, note: '兩邊先依 key 排序（或直接用 B-Tree index 的順序，免排序）' });
  while (i < outer.length && j < inner.length) {
    const o = outer[i] as Row;
    const r = inner[j] as Row;
    cmp++;
    if (o.key < r.key) { steps.push({ line: 3, outer: o.id, inner: r.id, match: false, output: [...output], cmp, note: `${o.key} < ${r.key} → 外側前進` }); i++; continue; }
    if (o.key > r.key) { steps.push({ line: 4, outer: o.id, inner: r.id, match: false, output: [...output], cmp, note: `${o.key} > ${r.key} → 內側前進` }); j++; continue; }
    // Equal keys: emit the cross product of the two equal runs.
    let jEnd = j;
    while (jEnd < inner.length && (inner[jEnd] as Row).key === o.key) {
      const rr = inner[jEnd] as Row;
      if (jEnd > j) cmp++;
      output.push([o.id, rr.id]);
      steps.push({ line: 5, outer: o.id, inner: rr.id, match: true, output: [...output], cmp, note: `${o.key} = ${rr.key} → 輸出（相同鍵的一段要全部配對）` });
      jEnd++;
    }
    i++;
    // Next outer row with the same key must re-read the same inner run (mark/restore).
    if (i < outer.length && (outer[i] as Row).key === o.key) continue;
    j = jEnd;
  }
  steps.push({ line: 6, output: [...output], cmp, note: `完成：任一側走到底就結束，比較 ${cmp} 次（排序 O(N log N) 另計）` });
  return { output, steps };
}

export const runJoin = (m: JoinMethod, outer: readonly Row[], inner: readonly Row[]): { output: Array<[string, string]>; steps: JoinStep[] } =>
  ({ nested: nestedLoop, hash: hashJoin, merge: mergeJoin })[m](outer, inner);
