import { createClock, MAX_USAGE, request, type ClockStep } from '../algorithms/clockSweep';
import { runJoin, type JoinMethod, type Row } from '../algorithms/joins';
import { inSnapshot, isVisible, type Snapshot, type TupleVersion, type XidStatus } from '../algorithms/mvcc';
import { initialWal, runWal, type WalOp } from '../algorithms/wal';
import { createPlayer, selectTool, type Frame } from '../core/player';
import { circle, line, rect, text, type Shape } from '../core/scene';

// ------------------------------------------------------------------ MVCC

const MVCC_PSEUDO = [
  'VISIBLE(tuple, snapshot):',
  '  if xmin 已 abort: return false',
  '  -- xmin 在快照中仍在執行？',
  '  if XidInSnapshot(xmin): return false',
  '  -- 插入可見，接著檢查刪除',
  '  if xmax 無效 (0): return true',
  '  if xmax 已 abort: return true',
  '  if XidInSnapshot(xmax): return true',
  '  return false  -- 已被刪除／更新',
];

interface MvccScenario {
  label: string;
  snapshot: Snapshot;
  clog: Record<number, XidStatus>;
  reader: number;
}

const TUPLES: TupleVersion[] = [
  { ctid: '(0,1)', value: 'A 帳戶 = 1000', xmin: 100, xmax: 101 },
  { ctid: '(0,2)', value: 'A 帳戶 = 900', xmin: 101, xmax: 102 },
  { ctid: '(0,3)', value: 'A 帳戶 = 800', xmin: 102, xmax: 0 },
  { ctid: '(0,4)', value: 'B 帳戶 = 50', xmin: 103, xmax: 0 },
  { ctid: '(0,5)', value: 'C 帳戶 = 70', xmin: 99, xmax: 103 },
];

const SCENARIOS: MvccScenario[] = [
  { label: 'T104 讀取（T102 仍在執行）', reader: 104, snapshot: { xmin: 102, xmax: 104, xip: [102] }, clog: { 99: 'committed', 100: 'committed', 101: 'committed', 102: 'in-progress', 103: 'aborted' } },
  { label: 'T105 讀取（T102 已 commit）', reader: 105, snapshot: { xmin: 105, xmax: 105, xip: [] }, clog: { 99: 'committed', 100: 'committed', 101: 'committed', 102: 'committed', 103: 'aborted' } },
];

function mvccFrames(sc: MvccScenario): Frame[] {
  const frames: Frame[] = [];
  const decided = new Map<string, boolean>();
  const xidCls = (x: number): string => {
    if (x === 0) return 'dim';
    const st = sc.clog[x] ?? 'in-progress';
    if (st === 'aborted') return 'bad';
    return inSnapshot(x, sc.snapshot) ? 'warn' : 'ok';
  };
  const draw = (cur: number): Shape[] => {
    const s: Shape[] = [];
    const cols = [30, 110, 330, 420];
    ['ctid', 'value', 'xmin', 'xmax'].forEach((h, i) => s.push(text(`h${i}`, cols[i] as number, 34, h, 'lbl sm dim')));
    TUPLES.forEach((t, i) => {
      const y = 50 + i * 44;
      const d = decided.get(t.ctid);
      s.push(rect(`row${i}`, 20, y, 470, 36, `box ${i === cur ? 'hl' : ''} ${d === true ? 'ok' : d === false ? 'dim' : ''}`, { rx: 4 }));
      s.push(text(`c${i}`, 30, y + 23, t.ctid, 'lbl mono'));
      s.push(text(`v${i}`, 110, y + 23, t.value, 'lbl'));
      s.push(text(`xn${i}`, 330, y + 23, String(t.xmin), `lbl mono ${xidCls(t.xmin)}`));
      s.push(text(`xx${i}`, 420, y + 23, t.xmax === 0 ? '0' : String(t.xmax), `lbl mono ${xidCls(t.xmax)}`));
      if (d !== undefined) s.push(text(`r${i}`, 500, y + 23, d ? '✔ 可見' : '✘', `lbl ${d ? 'ok' : 'dim'}`));
    });
    s.push(rect('snap', 580, 30, 260, 110, 'box', { rx: 6 }));
    s.push(text('snap-t', 594, 54, `T${sc.reader} 的 snapshot`, 'lbl'));
    s.push(text('snap-1', 594, 80, `xmin = ${sc.snapshot.xmin}（更早的都已結束）`, 'lbl sm mono'));
    s.push(text('snap-2', 594, 102, `xmax = ${sc.snapshot.xmax}（之後的視為未開始）`, 'lbl sm mono'));
    s.push(text('snap-3', 594, 124, `xip  = [${sc.snapshot.xip.join(', ')}]（執行中）`, 'lbl sm mono'));
    s.push(rect('clog', 580, 160, 260, 40 + Object.keys(sc.clog).length * 20, 'box', { rx: 6 }));
    s.push(text('clog-t', 594, 182, 'pg_xact（clog）', 'lbl'));
    Object.entries(sc.clog).forEach(([x, st], i) => s.push(text(`cl${x}`, 594, 204 + i * 20, `${x}: ${st}`, `lbl sm mono ${st === 'committed' ? 'ok' : st === 'aborted' ? 'bad' : 'warn'}`)));
    s.push(text('legend', 20, 290, '顏色：綠 = 對此快照已 commit　黃 = 仍在執行　紅 = abort', 'lbl sm dim'));
    return s;
  };
  frames.push({ shapes: draw(-1), note: `同一列 A 帳戶被 T101、T102 連續 UPDATE，heap 中同時有多個版本。現在以 <b>T${sc.reader}</b> 的快照判斷每個版本是否可見。`, vars: [['讀取者', `T${sc.reader}`]] });
  TUPLES.forEach((t, i) => {
    const { visible, checks } = isVisible(t, sc.snapshot, sc.clog);
    checks.forEach((c, k) => {
      if (k === checks.length - 1) decided.set(t.ctid, visible);
      frames.push({ shapes: draw(i), line: c.line, note: `${t.ctid}：${c.note}`, vars: [['tuple', `${t.ctid} xmin=${t.xmin} xmax=${t.xmax}`]] });
    });
  });
  const vis = TUPLES.filter((t) => decided.get(t.ctid)).map((t) => t.value);
  frames.push({ shapes: draw(-1), note: `T${sc.reader} 看到：<b>${vis.join('、')}</b>。讀不擋寫、寫不擋讀；舊版本留給 VACUUM 回收。` });
  return frames;
}

export function mvccViz(): HTMLElement {
  const player = createPlayer({
    title: 'MVCC：tuple 版本對某個快照是否可見', width: 860, height: 300, pseudocode: MVCC_PSEUDO, frames: mvccFrames(SCENARIOS[0] as MvccScenario),
    tools: [selectTool('情境', SCENARIOS.map((s, i) => [String(i), s.label] as const), (v) => player.setProgram({ pseudocode: MVCC_PSEUDO, frames: mvccFrames(SCENARIOS[Number(v)] as MvccScenario) }), '0')],
  });
  return player.el;
}

// ------------------------------------------------------------------ Clock sweep

const CLOCK_PSEUDO = [
  'GET_BUFFER(page):',
  '  if page 在 buffer mapping 中:',
  '    usage_count ← min(usage_count + 1, 5); return  -- 命中',
  '  -- 未命中：找一個犧牲者',
  '  if freelist 非空: return freelist.pop()',
  '  loop:',
  '    b ← buffers[hand]; hand ← hand + 1',
  '    if b 被 pin: continue',
  '    if b.usage_count > 0: b.usage_count -= 1; continue',
  '    驅逐 b（dirty 先寫回），載入 page，usage_count ← 1',
];

function clockFrames(pinned: ReadonlySet<string>): Frame[] {
  const seq = ['A', 'B', 'C', 'D', 'E', 'F', 'A', 'A', 'B', 'G', 'A', 'C', 'H', 'D', 'A', 'I'];
  const s = createClock(6);
  const steps: ClockStep[] = [];
  seq.forEach((p) => request(s, p, pinned, (st) => steps.push(st)));
  const cx = 220;
  const cy = 185;
  const R = 130;
  let hits = 0;
  let misses = 0;
  let lastReq = '';
  return steps.map((st, idx) => {
    if (st.hit === true) hits++;
    if (st.hit === false && st.line === 3) misses++;
    if (st.request !== lastReq) lastReq = st.request;
    const shapes: Shape[] = [circle('dial', cx, cy, R + 34, 'dial')];
    st.state.buffers.forEach((b, i) => {
      const a = (i / st.state.buffers.length) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(a) * R;
      const y = cy + Math.sin(a) * R;
      const cls = `box ${i === st.slot ? (st.hit ? 'ok' : 'hl') : ''} ${b.pinned ? 'warn' : ''}`;
      shapes.push(rect(`b${i}`, x - 36, y - 26, 72, 52, cls, { rx: 6 }));
      shapes.push(text(`bp${i}`, x, y - 4, b.page ?? '—', 'lbl mono', { 'text-anchor': 'middle' }));
      for (let u = 0; u < MAX_USAGE; u++) shapes.push(rect(`bu${i}-${u}`, x - 26 + u * 11, y + 8, 9, 8, u < b.usage ? 'pip on' : 'pip'));
      shapes.push(text(`bi${i}`, x, y + 40, `slot ${i}${b.pinned ? ' 📌' : ''}`, 'lbl sm dim', { 'text-anchor': 'middle' }));
    });
    const ha = (st.state.hand / st.state.buffers.length) * Math.PI * 2 - Math.PI / 2;
    shapes.push(line('hand', cx, cy, cx + Math.cos(ha) * (R - 40), cy + Math.sin(ha) * (R - 40), 'hand'));
    shapes.push(circle('hub', cx, cy, 6, 'hub'));
    shapes.push(text('req-t', 460, 40, '請求序列', 'lbl'));
    const reqIndex = countReq(steps, idx);
    seq.forEach((p, i) => shapes.push(rect(`rq${i}`, 460 + (i % 8) * 46, 54 + Math.floor(i / 8) * 46, 38, 36, `box ${i === reqIndex ? 'hl' : i < reqIndex ? 'dim' : ''}`, { rx: 4 })));
    seq.forEach((p, i) => shapes.push(text(`rqt${i}`, 479 + (i % 8) * 46, 78 + Math.floor(i / 8) * 46, p, 'lbl mono', { 'text-anchor': 'middle' })));
    shapes.push(text('stat', 460, 180, `命中 ${hits}　未命中 ${misses}`, 'lbl'));
    shapes.push(text('pinned', 460, 206, `被 pin 的頁：${[...pinned].join(', ') || '無'}`, 'lbl sm dim'));
    shapes.push(text('legend', 460, 240, '小方格 = usage_count（上限 5）', 'lbl sm dim'));
    return { shapes, line: st.line, note: st.note, vars: [['請求', st.request], ['時針', `slot ${st.state.hand}`]] };
  });
}

/** Index of the request being served at trace step idx. */
function countReq(steps: ClockStep[], idx: number): number {
  let n = -1;
  for (let i = 0; i <= idx; i++) {
    const s = steps[i] as ClockStep;
    if (s.line === 2 || s.line === 3) n++;
  }
  return n;
}

export function clockViz(): HTMLElement {
  const player = createPlayer({
    title: 'Clock-sweep：shared_buffers 的頁面替換', width: 860, height: 370, pseudocode: CLOCK_PSEUDO, frames: clockFrames(new Set()),
    tools: [selectTool('pin', [['', '無'], ['C', 'C 被 pin'], ['A', 'A 被 pin']], (v) => player.setProgram({ pseudocode: CLOCK_PSEUDO, frames: clockFrames(new Set(v ? [v] : [])) }), '')],
  });
  return player.el;
}

// ------------------------------------------------------------------ WAL

const WAL_PSEUDO = [
  '-- 正常執行',
  'UPDATE:',
  '  寫 WAL 紀錄 (LSN) → 改 buffer 中的頁，pd_lsn ← LSN',
  'COMMIT:',
  '  寫 commit 紀錄；fsync WAL 到此 LSN',
  '寫回資料頁前：確保 WAL 已 flush 到 pd_lsn',
  'CHECKPOINT：記 REDO 點；寫回所有 dirty 頁',
  '-- 當機：記憶體內容全失',
  'RECOVERY：從 REDO 點掃描 WAL',
  '  for each 紀錄 r:',
  '    if page.pd_lsn < r.lsn: 套用 r',
  '    else: 跳過（已寫進磁碟）',
  '  完成',
];

const WAL_OPS: WalOp[] = [
  { op: 'update', xid: 1, page: 'P1', value: 'a1' },
  { op: 'commit', xid: 1 },
  { op: 'checkpoint' },
  { op: 'update', xid: 2, page: 'P2', value: 'b2' },
  { op: 'update', xid: 2, page: 'P1', value: 'a2' },
  { op: 'bgwrite', page: 'P1' },
  { op: 'commit', xid: 2 },
  { op: 'update', xid: 3, page: 'P3', value: 'c3' },
  { op: 'crash' },
  { op: 'recover' },
];

function walFrames(): Frame[] {
  const { steps } = runWal(initialWal({ P1: 'a', P2: 'b', P3: 'c' }), WAL_OPS);
  const pages = ['P1', 'P2', 'P3'];
  return steps.map((st) => {
    const s = st.state;
    const shapes: Shape[] = [];
    shapes.push(rect('mem', 10, 10, 840, 150, `zone ${s.crashed ? 'bad' : ''}`, { rx: 8 }));
    shapes.push(text('mem-t', 24, 32, '記憶體（shared memory）', 'lbl'));
    shapes.push(rect('dsk', 10, 180, 840, 150, 'zone disk', { rx: 8 }));
    shapes.push(text('dsk-t', 24, 202, '磁碟', 'lbl'));
    shapes.push(text('sb-t', 24, 58, 'shared_buffers', 'lbl sm dim'));
    pages.forEach((p, i) => {
      const b = s.buffers[p];
      const x = 24 + i * 110;
      if (b) {
        shapes.push(rect(`buf-${p}`, x, 68, 100, 70, `box ${b.dirty ? 'warn' : ''} ${st.focus?.page === p ? 'hl' : ''}`, { rx: 4 }));
        shapes.push(text(`buft-${p}`, x + 8, 90, `${p} = ${b.value}`, 'lbl mono'));
        shapes.push(text(`bufl-${p}`, x + 8, 112, `pd_lsn ${b.lsn}`, 'lbl sm mono dim'));
        shapes.push(text(`bufd-${p}`, x + 8, 130, b.dirty ? 'dirty' : 'clean', `lbl sm ${b.dirty ? 'warn' : 'dim'}`));
      }
      const d = s.disk[p];
      if (d) {
        shapes.push(rect(`disk-${p}`, x, 240, 100, 70, `box ${st.focus?.page === p && !s.buffers[p] ? 'hl' : ''}`, { rx: 4 }));
        shapes.push(text(`diskt-${p}`, x + 8, 262, `${p} = ${d.value}`, 'lbl mono'));
        shapes.push(text(`diskl-${p}`, x + 8, 284, `pd_lsn ${d.lsn}`, 'lbl sm mono dim'));
      }
    });
    shapes.push(text('wal-t', 380, 58, 'WAL buffer → pg_wal（虛線 = 尚未 fsync）', 'lbl sm dim'));
    s.wal.forEach((r, i) => {
      const x = 380 + (i % 7) * 66;
      const durable = r.lsn <= s.flushed;
      const y = durable ? 240 : 68;
      const label = r.kind === 'update' ? `${r.page}=${r.value}` : r.kind === 'commit' ? `T${r.xid} ✔` : 'CKPT';
      shapes.push(rect(`wal-${r.lsn}`, x, y, 60, 56, `box wal ${durable ? '' : 'pending'} ${st.focus?.lsn === r.lsn ? 'hl' : ''} ${r.kind === 'checkpoint' ? 'ckpt' : ''}`, { rx: 4 }));
      shapes.push(text(`walt-${r.lsn}`, x + 30, y + 22, `LSN ${r.lsn}`, 'lbl sm mono', { 'text-anchor': 'middle' }));
      shapes.push(text(`walv-${r.lsn}`, x + 30, y + 42, label, 'lbl sm mono', { 'text-anchor': 'middle' }));
    });
    shapes.push(text('redo', 380, 318, `REDO 點：LSN ${s.redo || '—'}　已 flush 到 LSN ${s.flushed}`, 'lbl sm'));
    return { shapes, line: st.line, note: st.note };
  });
}

export function walViz(): HTMLElement {
  return createPlayer({ title: 'WAL：write-ahead rule、checkpoint 與 crash recovery', width: 860, height: 340, pseudocode: WAL_PSEUDO, frames: walFrames() }).el;
}

// ------------------------------------------------------------------ Joins

const JOIN_PSEUDO: Record<JoinMethod, string[]> = {
  nested: ['NESTED LOOP(R, S):', '  for each r in R:', '    for each s in S: 比較 r.key = s.key', '      相等 → 輸出 (r, s)', '  -- O(N·M)；inner 有 index 時變成 index lookup'],
  hash: ['HASH JOIN(R, S):', '  Build：for each s in S: 放入 bucket[hash(s.key)]', '  -- 建完雜湊表才開始 probe', '  Probe：for each r in R: 定位 bucket[hash(r.key)]', '    for each s in bucket: 比較 key', '      相等 → 輸出 (r, s)', '  -- O(N + M)，雜湊表需放進 work_mem'],
  merge: ['MERGE JOIN(R, S):', '  兩邊依 key 排序（或走 index）', '  while 兩邊都還有列:', '    r.key < s.key → r 前進', '    r.key > s.key → s 前進', '    相等 → 輸出相同鍵的所有配對', '  -- O(N + M)（不含排序）'],
};

const OUTER: Row[] = [{ id: 'r1', key: 3 }, { id: 'r2', key: 1 }, { id: 'r3', key: 6 }, { id: 'r4', key: 3 }, { id: 'r5', key: 8 }];
const INNER: Row[] = [{ id: 's1', key: 6 }, { id: 's2', key: 3 }, { id: 's3', key: 5 }, { id: 's4', key: 1 }, { id: 's5', key: 9 }, { id: 's6', key: 3 }];

function joinFrames(m: JoinMethod): Frame[] {
  const { steps } = runJoin(m, OUTER, INNER);
  const sorted = m === 'merge';
  const outer = sorted ? [...OUTER].sort((a, b) => a.key - b.key) : OUTER;
  const inner = sorted ? [...INNER].sort((a, b) => a.key - b.key) : INNER;
  return steps.map((st) => {
    const shapes: Shape[] = [];
    shapes.push(text('ot', 30, 28, sorted ? 'R（已排序）' : 'R（outer）', 'lbl'));
    shapes.push(text('it', m === 'hash' ? 640 : 230, 28, sorted ? 'S（已排序）' : 'S（inner）', 'lbl'));
    const rowY = (i: number): number => 40 + i * 40;
    outer.forEach((r, i) => {
      shapes.push(rect(`o-${r.id}`, 30, rowY(i), 120, 32, `box ${st.outer === r.id ? (st.match ? 'ok' : 'hl') : ''}`, { rx: 4 }));
      shapes.push(text(`ot-${r.id}`, 42, rowY(i) + 21, `${r.id}  key=${r.key}`, 'lbl mono'));
    });
    const ix = m === 'hash' ? 640 : 230;
    inner.forEach((r, i) => {
      shapes.push(rect(`i-${r.id}`, ix, rowY(i), 120, 32, `box ${st.inner === r.id ? (st.match ? 'ok' : 'hl') : ''}`, { rx: 4 }));
      shapes.push(text(`it-${r.id}`, ix + 12, rowY(i) + 21, `${r.id}  key=${r.key}`, 'lbl mono'));
    });
    if (m === 'hash' && st.buckets) {
      shapes.push(text('bt', 220, 28, 'Hash table（key % 4）', 'lbl'));
      st.buckets.forEach((b, i) => {
        shapes.push(rect(`bk${i}`, 220, rowY(i), 380, 32, `box ${st.bucket === i ? 'hl' : ''}`, { rx: 4 }));
        shapes.push(text(`bkl${i}`, 230, rowY(i) + 21, `bucket ${i}`, 'lbl sm dim'));
        b.forEach((id, k) => {
          shapes.push(rect(`bke-${id}`, 310 + k * 70, rowY(i) + 4, 62, 24, `box data ${st.inner === id ? (st.match ? 'ok' : 'hl') : ''}`, { rx: 3 }));
          shapes.push(text(`bket-${id}`, 341 + k * 70, rowY(i) + 21, id, 'lbl sm mono', { 'text-anchor': 'middle' }));
        });
      });
    }
    if (m !== 'hash' && st.outer && st.inner) {
      const oi = outer.findIndex((r) => r.id === st.outer);
      const ii = inner.findIndex((r) => r.id === st.inner);
      shapes.push(line('cmp', 150, rowY(oi) + 16, 230, rowY(ii) + 16, `edge ${st.match ? 'ok' : 'hl'}`));
    }
    const ox = m === 'hash' ? 780 : 420;
    shapes.push(text('out-t', ox, 28, '輸出', 'lbl'));
    st.output.forEach(([a, b], i) => {
      shapes.push(rect(`out-${a}-${b}`, ox, 40 + i * 30, 70, 24, 'box ok', { rx: 3 }));
      shapes.push(text(`outt-${a}-${b}`, ox + 35, 57 + i * 30, `${a}·${b}`, 'lbl sm mono', { 'text-anchor': 'middle' }));
    });
    return { shapes, line: st.line, note: st.note, vars: [['比較次數', String(st.cmp)], ['輸出', `${st.output.length} 列`]] };
  });
}

export function joinViz(): HTMLElement {
  const player = createPlayer({
    title: 'Join 三種實作：Nested Loop / Hash / Merge', width: 860, height: 300, pseudocode: JOIN_PSEUDO.nested, frames: joinFrames('nested'),
    tools: [selectTool('演算法', [['nested', 'Nested Loop'], ['hash', 'Hash Join'], ['merge', 'Merge Join']], (v) => {
      const m = v as JoinMethod;
      player.setProgram({ pseudocode: JOIN_PSEUDO[m], frames: joinFrames(m) });
    }, 'nested')],
  });
  return player.el;
}
