export interface WalRecord {
  lsn: number;
  xid: number;
  page: string;
  value: string;
  kind: 'update' | 'commit' | 'checkpoint';
}

export interface PageImage {
  value: string;
  /** pd_lsn: LSN of the last WAL record applied to this page. */
  lsn: number;
}

export interface WalState {
  buffers: Record<string, PageImage & { dirty: boolean }>;
  disk: Record<string, PageImage>;
  wal: WalRecord[];
  /** Records with lsn <= flushed are durable on disk. */
  flushed: number;
  redo: number;
  crashed: boolean;
}

export type WalOp =
  | { op: 'update'; xid: number; page: string; value: string }
  | { op: 'commit'; xid: number }
  | { op: 'checkpoint' }
  | { op: 'bgwrite'; page: string }
  | { op: 'crash' }
  | { op: 'recover' };

export interface WalStep {
  state: WalState;
  line: number;
  note: string;
  focus?: { page?: string; lsn?: number };
}

const clone = (s: WalState): WalState => ({
  ...s,
  buffers: Object.fromEntries(Object.entries(s.buffers).map(([k, v]) => [k, { ...v }])),
  disk: Object.fromEntries(Object.entries(s.disk).map(([k, v]) => [k, { ...v }])),
  wal: s.wal.map((r) => ({ ...r })),
});

export const initialWal = (pages: Record<string, string>): WalState => ({
  buffers: {},
  disk: Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, { value: v, lsn: 0 }])),
  wal: [],
  flushed: 0,
  redo: 0,
  crashed: false,
});

/**
 * Run a script of operations under the write-ahead rule and ARIES-style redo.
 *
 * Args:
 *   init: Initial on-disk pages.
 *   ops: Operations to execute in order.
 *
 * Returns:
 *   Final state and a trace for animation.
 */
export function runWal(init: WalState, ops: readonly WalOp[]): { state: WalState; steps: WalStep[] } {
  const s = clone(init);
  const steps: WalStep[] = [];
  const emit = (line: number, note: string, focus?: WalStep['focus']): void => { steps.push({ state: clone(s), line, note, ...(focus ? { focus } : {}) }); };
  const nextLsn = (): number => (s.wal.at(-1)?.lsn ?? 0) + 1;
  const load = (page: string): PageImage & { dirty: boolean } => {
    let b = s.buffers[page];
    if (!b) {
      const d = s.disk[page];
      if (!d) throw new Error(`page ${page} missing`);
      b = { ...d, dirty: false };
      s.buffers[page] = b;
    }
    return b;
  };
  /** Write-ahead rule: WAL up to a page's LSN must be durable before that page is. */
  const flushPage = (page: string): void => {
    const b = s.buffers[page];
    if (!b || !b.dirty) return;
    s.flushed = Math.max(s.flushed, b.lsn);
    s.disk[page] = { value: b.value, lsn: b.lsn };
    b.dirty = false;
  };

  emit(0, '初始狀態：資料頁都在磁碟上，shared_buffers 為空');
  for (const o of ops) {
    switch (o.op) {
      case 'update': {
        const b = load(o.page);
        const lsn = nextLsn();
        s.wal.push({ lsn, xid: o.xid, page: o.page, value: o.value, kind: 'update' });
        b.value = o.value;
        b.lsn = lsn;
        b.dirty = true;
        emit(2, `xid ${o.xid} 更新 ${o.page} = ${o.value}：先在 WAL buffer 寫一筆紀錄（LSN ${lsn}），再改記憶體中的頁並設 pd_lsn = ${lsn}；頁變 dirty，<b>不立刻寫磁碟</b>`, { page: o.page, lsn });
        break;
      }
      case 'commit': {
        const lsn = nextLsn();
        s.wal.push({ lsn, xid: o.xid, page: '-', value: '-', kind: 'commit' });
        s.flushed = lsn;
        emit(4, `xid ${o.xid} COMMIT：寫 commit 紀錄並 <b>fsync WAL 到 LSN ${lsn}</b> 才回應成功（durability 只靠循序寫 WAL，資料頁可以晚點寫）`, { lsn });
        break;
      }
      case 'bgwrite': {
        const b = s.buffers[o.page];
        const had = b?.lsn ?? 0;
        flushPage(o.page);
        emit(5, `background writer 寫回 ${o.page}：先確認 WAL 已 flush 到 pd_lsn ${had}（write-ahead rule），再寫資料頁`, { page: o.page });
        break;
      }
      case 'checkpoint': {
        const lsn = nextLsn();
        s.redo = lsn;
        s.wal.push({ lsn, xid: 0, page: '-', value: '-', kind: 'checkpoint' });
        Object.keys(s.buffers).forEach(flushPage);
        s.flushed = lsn;
        emit(6, `CHECKPOINT：記下 REDO 點 LSN ${lsn}，把所有 dirty 頁寫回磁碟 → 之前的 WAL 不再需要重播`, { lsn });
        break;
      }
      case 'crash': {
        s.buffers = {};
        s.wal = s.wal.filter((r) => r.lsn <= s.flushed);
        s.crashed = true;
        emit(7, `💥 當機：shared_buffers 全部消失，WAL buffer 中未 flush 的紀錄（LSN > ${s.flushed}）遺失`);
        break;
      }
      case 'recover': {
        emit(8, `重啟 → 從 pg_control 讀到 REDO 點 LSN ${s.redo}，開始重播`);
        for (const r of s.wal) {
          if (r.lsn < s.redo || r.kind !== 'update') continue;
          const b = load(r.page);
          if (b.lsn < r.lsn) {
            const before = b.lsn;
            b.value = r.value;
            b.lsn = r.lsn;
            b.dirty = true;
            emit(10, `重播 LSN ${r.lsn}：${r.page} 的 pd_lsn ${before} < ${r.lsn} → 套用，${r.page} = ${r.value}`, { page: r.page, lsn: r.lsn });
          } else {
            emit(11, `LSN ${r.lsn}：${r.page} 的 pd_lsn = ${b.lsn} ≥ ${r.lsn} → 已含此變更，跳過（重播具冪等性）`, { page: r.page, lsn: r.lsn });
          }
        }
        s.crashed = false;
        emit(12, '恢復完成：所有已 commit 的變更都回來了');
        break;
      }
    }
  }
  return { state: s, steps };
}
