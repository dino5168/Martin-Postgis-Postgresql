/** BM_MAX_USAGE_COUNT in bufmgr: usage_count saturates at 5. */
export const MAX_USAGE = 5;

export interface Buffer {
  page: string | null;
  usage: number;
  pinned: boolean;
}

export interface ClockState {
  buffers: Buffer[];
  hand: number;
}

export interface ClockStep {
  state: ClockState;
  line: number;
  note: string;
  request: string;
  /** Slot under inspection. */
  slot: number;
  hit: boolean | null;
}

export const createClock = (n: number): ClockState => ({ buffers: Array.from({ length: n }, () => ({ page: null, usage: 0, pinned: false })), hand: 0 });

const clone = (s: ClockState): ClockState => ({ hand: s.hand, buffers: s.buffers.map((b) => ({ ...b })) });

/**
 * Serve one page request with PostgreSQL's clock-sweep replacement (StrategyGetBuffer).
 *
 * Args:
 *   s: Buffer pool state, mutated.
 *   page: Requested page id.
 *   pinnedPages: Pages held pinned by other backends (cannot be evicted).
 *   record: Animation sink.
 *
 * Returns:
 *   Slot index now holding the page.
 */
export function request(s: ClockState, page: string, pinnedPages: ReadonlySet<string> = new Set(), record?: (st: ClockStep) => void): number {
  const emit = (line: number, note: string, slot: number, hit: boolean | null): void =>
    record?.({ state: clone(s), line, note, request: page, slot, hit });
  s.buffers.forEach((b) => { b.pinned = b.page !== null && pinnedPages.has(b.page); });

  const found = s.buffers.findIndex((b) => b.page === page);
  if (found >= 0) {
    const b = s.buffers[found] as Buffer;
    b.usage = Math.min(MAX_USAGE, b.usage + 1);
    emit(2, `命中：${page} 已在 slot ${found}（查 buffer mapping hash table）→ usage_count +1 = ${b.usage}`, found, true);
    return found;
  }
  emit(3, `未命中：${page} 不在 shared_buffers → 從時針位置 ${s.hand} 開始找犧牲者`, s.hand, false);
  const free = s.buffers.findIndex((b) => b.page === null);
  if (free >= 0) {
    // Startup case: the freelist hands out never-used buffers before the clock runs.
    const b = s.buffers[free] as Buffer;
    b.page = page;
    b.usage = 1;
    emit(4, `freelist 還有空 slot ${free} → 直接載入 ${page}`, free, false);
    return free;
  }
  // Bounded: after MAX_USAGE full rotations every unpinned buffer reaches 0.
  for (let guard = 0; guard < s.buffers.length * (MAX_USAGE + 1) + 1; guard++) {
    const i = s.hand;
    const b = s.buffers[i] as Buffer;
    s.hand = (s.hand + 1) % s.buffers.length;
    if (b.pinned) { emit(7, `slot ${i}（${b.page}）被 pin 住 → 跳過`, i, false); continue; }
    if (b.usage > 0) {
      b.usage--;
      emit(8, `slot ${i}（${b.page}）usage_count ${b.usage + 1} → ${b.usage}，給它第二次機會`, i, false);
      continue;
    }
    const old = b.page;
    b.page = page;
    b.usage = 1;
    emit(9, `slot ${i}（${old}）usage_count = 0 → 驅逐（若 dirty 先寫回），載入 ${page}`, i, false);
    return i;
  }
  throw new Error('all buffers pinned');
}
