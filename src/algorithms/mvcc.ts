export type XidStatus = 'committed' | 'aborted' | 'in-progress';

export interface TupleVersion {
  /** ctid-like label, e.g. (0,1). */
  ctid: string;
  value: string;
  xmin: number;
  /** 0 = InvalidTransactionId (never deleted/updated). */
  xmax: number;
}

/** MVCC snapshot as taken by GetSnapshotData(). */
export interface Snapshot {
  /** Every xid < xmin is finished. */
  xmin: number;
  /** Every xid >= xmax had not started yet: treated as in progress. */
  xmax: number;
  /** Xids in [xmin, xmax) that were running when the snapshot was taken. */
  xip: number[];
}

export interface VisCheck {
  line: number;
  note: string;
}

/** XidInMVCCSnapshot: was this xid still running from the snapshot's point of view? */
export const inSnapshot = (xid: number, s: Snapshot): boolean => xid >= s.xmax || (xid >= s.xmin && s.xip.includes(xid));

/**
 * Simplified HeapTupleSatisfiesMVCC (ignores own-transaction command ids and hint bits).
 *
 * Args:
 *   t: Tuple version header.
 *   s: Snapshot of the reading transaction.
 *   clog: Commit status per xid (pg_xact).
 *
 * Returns:
 *   Visibility and the decision path for animation.
 */
export function isVisible(t: TupleVersion, s: Snapshot, clog: Record<number, XidStatus>): { visible: boolean; checks: VisCheck[] } {
  const checks: VisCheck[] = [];
  const st = (x: number): XidStatus => clog[x] ?? 'in-progress';
  const done = (visible: boolean, line: number, note: string) => {
    checks.push({ line, note });
    return { visible, checks };
  };

  if (st(t.xmin) === 'aborted') return done(false, 1, `xmin=${t.xmin} 已 abort（查 clog）→ 這個版本從未存在 → <b>不可見</b>`);
  if (inSnapshot(t.xmin, s)) return done(false, 3, `xmin=${t.xmin} 在快照中仍在執行（${t.xmin >= s.xmax ? '≥ snapshot.xmax' : '在 xip 清單內'}）→ <b>不可見</b>`);
  checks.push({ line: 4, note: `xmin=${t.xmin} 在快照前已 commit → 插入對我可見，再看 xmax` });
  if (t.xmax === 0) return done(true, 5, 'xmax = 0：沒有被刪除或更新 → <b>可見</b>');
  if (st(t.xmax) === 'aborted') return done(true, 6, `xmax=${t.xmax} 已 abort → 刪除無效 → <b>可見</b>`);
  if (inSnapshot(t.xmax, s)) return done(true, 7, `xmax=${t.xmax} 在快照中仍在執行 → 刪除尚未生效 → <b>可見</b>`);
  return done(false, 8, `xmax=${t.xmax} 已 commit 且早於快照 → 已被刪除／取代 → <b>不可見</b>`);
}
