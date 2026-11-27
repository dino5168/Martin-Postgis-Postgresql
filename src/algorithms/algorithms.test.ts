import { describe, expect, it } from 'vitest';
import { createBTree, height, insert, leafScan, search } from './btree';
import { createRTree, insertRect, leafDepths, allItems, quadraticSplit, searchRect, nodeMbr } from './rtree';
import { knn } from './knn';
import { isVisible, type Snapshot, type XidStatus } from './mvcc';
import { createClock, request, MAX_USAGE } from './clockSweep';
import { initialWal, runWal } from './wal';
import { hashJoin, mergeJoin, nestedLoop, type Row } from './joins';
import { douglasPeucker } from './simplify';
import { rayCast } from './raycast';
import { polylabel } from './polylabel';
import { clipPolygon } from './clip';
import { fromMercator, lonLatToTile, MAX_LAT, quadkey, tileEnvelope, toMercator } from './mercator';
import { command, decodeGeometry, encodeGeometry, quantize, unzigzag, varint, zigzag } from './mvt';
import { dist, intersects, pointInRing, pointRect, ringArea, rng, type Pt, type Rect } from './geom';

describe('B+Tree', () => {
  it('keeps leaves sorted and balanced across many inserts', () => {
    const t = createBTree(3);
    const r = rng(7);
    const keys = Array.from({ length: 200 }, () => Math.floor(r() * 1000));
    keys.forEach((k) => insert(t, k));
    expect(leafScan(t)).toEqual([...keys].sort((a, b) => a - b));
    expect(height(t)).toBeLessThanOrEqual(Math.ceil(Math.log(200) / Math.log(2)) + 1);
    for (const n of Object.values(t.nodes)) expect(n.keys.length).toBeLessThanOrEqual(3);
  });

  it('finds inserted keys and reports missing ones', () => {
    const t = createBTree(3);
    [5, 15, 25, 35, 45, 55].forEach((k) => insert(t, k));
    expect(search(t, 35)).toBe(true);
    expect(search(t, 36)).toBe(false);
  });

  it('records a new-root event when the root splits', () => {
    const t = createBTree(3);
    const kinds: string[] = [];
    [1, 2, 3, 4].forEach((k) => insert(t, k, (s) => kinds.push(s.ev.kind)));
    expect(kinds).toContain('new-root');
    expect(height(t)).toBe(2);
  });
});

describe('R-Tree', () => {
  const r = rng(42);
  const boxes: Rect[] = Array.from({ length: 40 }, () => {
    const x = r() * 400;
    const y = r() * 400;
    return { minX: x, minY: y, maxX: x + 5 + r() * 20, maxY: y + 5 + r() * 20 };
  });

  it('stays balanced and keeps node size within [m, M]', () => {
    const t = createRTree(4);
    boxes.forEach((b, i) => insertRect(t, b, `r${i}`));
    expect(new Set(leafDepths(t)).size).toBe(1);
    for (const n of Object.values(t.nodes)) {
      expect(n.entries.length).toBeLessThanOrEqual(4);
      if (n.id !== t.root) expect(n.entries.length).toBeGreaterThanOrEqual(2);
    }
    expect(allItems(t).sort()).toEqual(boxes.map((_, i) => `r${i}`).sort());
  });

  it('parent MBRs cover their children', () => {
    const t = createRTree(4);
    boxes.forEach((b, i) => insertRect(t, b, `r${i}`));
    for (const n of Object.values(t.nodes)) {
      if (n.leaf) continue;
      for (const e of n.entries) {
        const c = t.nodes[e.child as number];
        if (!c) throw new Error('missing child');
        const m = nodeMbr(c);
        expect(e.mbr).toEqual(m);
      }
    }
  });

  it('search returns exactly the brute-force overlap set', () => {
    const t = createRTree(4);
    boxes.forEach((b, i) => insertRect(t, b, `r${i}`));
    const q: Rect = { minX: 100, minY: 100, maxX: 250, maxY: 220 };
    const expected = boxes.flatMap((b, i) => (intersects(b, q) ? [`r${i}`] : [])).sort();
    expect(searchRect(t, q).results.sort()).toEqual(expected);
  });

  it('quadratic split picks the most wasteful pair as seeds', () => {
    const e = (x: number, y: number, label: string) => ({ mbr: { minX: x, minY: y, maxX: x + 1, maxY: y + 1 }, item: label });
    const entries = [e(0, 0, 'a'), e(1, 1, 'b'), e(100, 100, 'c'), e(99, 99, 'd'), e(2, 0, 'f')];
    const [g1, g2] = quadraticSplit(entries, 2);
    const labels = [g1.map((x) => x.item).sort(), g2.map((x) => x.item).sort()].sort();
    expect(labels).toEqual([['a', 'b', 'f'], ['c', 'd']].sort());
  });
});

describe('KNN', () => {
  it('matches brute-force nearest neighbours in order', () => {
    const r = rng(3);
    const pts: Record<string, Pt> = {};
    const t = createRTree(4);
    for (let i = 0; i < 50; i++) {
      const p: Pt = [r() * 500, r() * 500];
      pts[`p${i}`] = p;
      insertRect(t, pointRect(p), `p${i}`);
    }
    const q: Pt = [250, 250];
    const got = knn(t, q, 5, pts).results.map((x) => x.item);
    const want = Object.entries(pts).sort((a, b) => dist(q, a[1]) - dist(q, b[1])).slice(0, 5).map(([k]) => k);
    expect(got).toEqual(want);
  });
});

describe('MVCC visibility', () => {
  const clog: Record<number, XidStatus> = { 100: 'committed', 101: 'committed', 102: 'in-progress', 103: 'aborted' };
  const snap: Snapshot = { xmin: 102, xmax: 104, xip: [102] };

  it('applies the xmin/xmax rules', () => {
    expect(isVisible({ ctid: '(0,1)', value: 'a', xmin: 100, xmax: 101 }, snap, clog).visible).toBe(false);
    expect(isVisible({ ctid: '(0,2)', value: 'b', xmin: 101, xmax: 102 }, snap, clog).visible).toBe(true);
    expect(isVisible({ ctid: '(0,3)', value: 'c', xmin: 102, xmax: 0 }, snap, clog).visible).toBe(false);
    expect(isVisible({ ctid: '(0,4)', value: 'd', xmin: 101, xmax: 103 }, snap, clog).visible).toBe(true);
    expect(isVisible({ ctid: '(0,5)', value: 'e', xmin: 103, xmax: 0 }, snap, clog).visible).toBe(false);
  });

  it('treats xids at or after snapshot.xmax as in progress', () => {
    expect(isVisible({ ctid: '(0,6)', value: 'f', xmin: 105, xmax: 0 }, snap, { 105: 'committed' }).visible).toBe(false);
  });
});

describe('Clock sweep', () => {
  it('counts hits, caps usage_count and evicts a zero-usage unpinned buffer', () => {
    const s = createClock(3);
    ['A', 'B', 'C'].forEach((p) => request(s, p));
    for (let i = 0; i < 10; i++) request(s, 'A');
    expect(s.buffers[0]?.usage).toBe(MAX_USAGE);
    const slot = request(s, 'D', new Set(['B']));
    expect(s.buffers[slot]?.page).toBe('D');
    expect(s.buffers.map((b) => b.page)).toContain('B');
    expect(s.buffers.map((b) => b.page)).toContain('A');
  });

  it('throws when every buffer is pinned', () => {
    const s = createClock(2);
    request(s, 'A');
    request(s, 'B');
    expect(() => request(s, 'C', new Set(['A', 'B']))).toThrow();
  });
});

describe('WAL recovery', () => {
  it('recovers committed changes lost from shared buffers', () => {
    const init = initialWal({ P1: 'a', P2: 'b' });
    const { state } = runWal(init, [
      { op: 'update', xid: 1, page: 'P1', value: 'a1' },
      { op: 'commit', xid: 1 },
      { op: 'checkpoint' },
      { op: 'update', xid: 2, page: 'P2', value: 'b2' },
      { op: 'update', xid: 2, page: 'P1', value: 'a2' },
      { op: 'bgwrite', page: 'P1' },
      { op: 'commit', xid: 2 },
      { op: 'crash' },
      { op: 'recover' },
    ]);
    expect(state.buffers.P1?.value).toBe('a2');
    expect(state.buffers.P2?.value).toBe('b2');
  });

  it('loses only the unflushed tail when crashing before commit', () => {
    const init = initialWal({ P1: 'a' });
    const { state } = runWal(init, [{ op: 'update', xid: 1, page: 'P1', value: 'x' }, { op: 'crash' }, { op: 'recover' }]);
    expect(state.wal).toHaveLength(0);
    expect(state.buffers.P1?.value ?? state.disk.P1?.value).toBe('a');
  });
});

describe('Joins', () => {
  const outer: Row[] = [{ id: 'a1', key: 3 }, { id: 'a2', key: 1 }, { id: 'a3', key: 3 }, { id: 'a4', key: 7 }];
  const inner: Row[] = [{ id: 'b1', key: 3 }, { id: 'b2', key: 5 }, { id: 'b3', key: 1 }, { id: 'b4', key: 3 }];
  const norm = (o: Array<[string, string]>) => o.map((p) => p.join('-')).sort();
  const truth = norm(nestedLoop(outer, inner).output);

  it('all three methods produce the same multiset of pairs', () => {
    expect(truth).toEqual(['a1-b1', 'a1-b4', 'a2-b3', 'a3-b1', 'a3-b4']);
    expect(norm(hashJoin(outer, inner).output)).toEqual(truth);
    expect(norm(mergeJoin(outer, inner).output)).toEqual(truth);
  });

  it('hash join compares fewer pairs than nested loop', () => {
    expect(hashJoin(outer, inner).steps.at(-1)?.cmp).toBeLessThan(nestedLoop(outer, inner).steps.at(-1)?.cmp ?? 0);
  });
});

describe('Douglas–Peucker', () => {
  it('drops collinear points and keeps a sharp corner', () => {
    const pts: Pt[] = [[0, 0], [1, 0.01], [2, 0], [3, 5], [4, 0]];
    expect(douglasPeucker(pts, 0.5).kept).toEqual([0, 2, 3, 4]);
    expect(douglasPeucker([[0, 0], [1, 0], [2, 0]], 0.1).kept).toEqual([0, 2]);
  });
});

describe('Ray casting', () => {
  const sq: Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
  it('agrees with inside/outside and handles a ray through a vertex', () => {
    expect(rayCast([5, 5], sq).inside).toBe(true);
    expect(rayCast([15, 5], sq).inside).toBe(false);
    const diamond: Pt[] = [[5, 0], [10, 5], [5, 10], [0, 5]];
    expect(rayCast([2, 5], diamond).inside).toBe(true);
    expect(rayCast([-2, 5], diamond).inside).toBe(false);
  });

  it('matches pointInRing on random points over a concave ring', () => {
    const ring: Pt[] = [[0, 0], [10, 0], [10, 10], [5, 4], [0, 10]];
    const r = rng(11);
    for (let i = 0; i < 200; i++) {
      const p: Pt = [r() * 12 - 1, r() * 12 - 1];
      expect(rayCast(p, ring).inside).toBe(pointInRing(p, ring));
    }
  });
});

describe('Polylabel', () => {
  it('finds the centre of a square', () => {
    const { best } = polylabel([[0, 0], [100, 0], [100, 100], [0, 100]], 0.5, 5000);
    expect(best.x).toBeCloseTo(50, 0);
    expect(best.y).toBeCloseTo(50, 0);
    expect(best.d).toBeCloseTo(50, 0);
  });

  it('stays inside a concave U shape where the centroid is outside', () => {
    const u: Pt[] = [[0, 0], [100, 0], [100, 100], [70, 100], [70, 30], [30, 30], [30, 100], [0, 100]];
    const { best } = polylabel(u, 0.5, 5000);
    expect(pointInRing([best.x, best.y], u)).toBe(true);
    expect(best.d).toBeGreaterThan(14);
  });
});

describe('Sutherland–Hodgman', () => {
  it('clips a square to the overlap and keeps a contained polygon unchanged', () => {
    const r: Rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    const { ring } = clipPolygon([[5, 5], [15, 5], [15, 15], [5, 15]], r);
    expect(Math.abs(ringArea(ring))).toBeCloseTo(25);
    const tri: Pt[] = [[1, 1], [5, 1], [3, 4]];
    expect(clipPolygon(tri, r).ring).toHaveLength(3);
  });

  it('returns empty for a polygon fully outside', () => {
    expect(clipPolygon([[20, 20], [30, 20], [25, 30]], { minX: 0, minY: 0, maxX: 10, maxY: 10 }).ring).toHaveLength(0);
  });
});

describe('Web Mercator', () => {
  it('round-trips and hits the world edge at MAX_LAT', () => {
    const [x, y] = toMercator(121.5645, 25.0339);
    const [lon, lat] = fromMercator(x, y);
    expect(lon).toBeCloseTo(121.5645, 9);
    expect(lat).toBeCloseTo(25.0339, 9);
    expect(toMercator(180, MAX_LAT)[1]).toBeCloseTo(Math.PI * 6378137, 3);
  });

  it('computes tile indices and envelopes consistently', () => {
    expect(lonLatToTile(0.0001, -0.0001, 1)).toEqual([1, 1]);
    expect(lonLatToTile(-179.9, 85, 3)).toEqual([0, 0]);
    const [tx, ty] = lonLatToTile(121.5645, 25.0339, 14);
    const [minX, minY, maxX, maxY] = tileEnvelope(14, tx, ty);
    const [mx, my] = toMercator(121.5645, 25.0339);
    expect(mx).toBeGreaterThanOrEqual(minX);
    expect(mx).toBeLessThan(maxX);
    expect(my).toBeGreaterThan(minY);
    expect(my).toBeLessThanOrEqual(maxY);
    expect(tileEnvelope(0, 0, 0)[2]).toBeCloseTo(20037508.342789244, 6);
  });

  it('builds quadkeys', () => {
    expect(quadkey(3, 3, 5)).toBe('213');
  });
});

describe('MVT encoding', () => {
  it('reproduces the vector-tile-spec examples', () => {
    expect(encodeGeometry('point', [[25, 17]]).ints).toEqual([9, 50, 34]);
    expect(encodeGeometry('line', [[2, 2], [2, 10], [10, 10]]).ints).toEqual([9, 4, 4, 18, 0, 16, 16, 0]);
    expect(encodeGeometry('polygon', [[3, 6], [8, 12], [20, 34]]).ints).toEqual([9, 6, 12, 18, 10, 12, 24, 44, 15]);
  });

  it('zigzag, varint and commands', () => {
    expect([0, -1, 1, -2, 2].map(zigzag)).toEqual([0, 1, 2, 3, 4]);
    expect([0, 1, 2, 3, 4].map(unzigzag)).toEqual([0, -1, 1, -2, 2]);
    expect(varint(300)).toEqual([0xac, 0x02]);
    expect(varint(1)).toEqual([1]);
    expect(command(1, 1)).toBe(9);
    expect(command(7, 1)).toBe(15);
  });

  it('decodes what it encodes and quantizes with y flipped', () => {
    const pts: Pt[] = [[10, 4000], [4095, 0], [-64, 2000]];
    expect(decodeGeometry(encodeGeometry('line', pts).ints)).toEqual(pts);
    expect(quantize([0, 0], [0, 0, 100, 100])).toEqual([0, 4096]);
    expect(quantize([100, 100], [0, 0, 100, 100])).toEqual([4096, 0]);
  });
});

describe('Polygon intersects (refine step)', () => {
  it('detects crossing, containment and bbox-only false positives', async () => {
    const { polygonsIntersect, ringBox } = await import('./geom');
    const sq: Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(polygonsIntersect(sq, [[5, 5], [15, 5], [15, 15]])).toBe(true);
    expect(polygonsIntersect(sq, [[2, 2], [4, 2], [3, 4]])).toBe(true);
    // Thin diagonal triangle whose bbox overlaps the square but geometry does not.
    const tri: Pt[] = [[12, 0], [20, 0], [20, 8]];
    const far: Pt[] = [[14, 0], [14, 14], [9, 14]];
    expect(intersects(ringBox(sq), ringBox(far))).toBe(true);
    expect(polygonsIntersect(sq, far)).toBe(false);
    expect(polygonsIntersect(sq, tri)).toBe(false);
  });
});

describe('Polylabel animation budget', () => {
  it('converges within the 300-step trace cap at the default precision', () => {
    const horseshoe: Pt[] = [[60, 40], [420, 40], [420, 290], [300, 290], [300, 130], [190, 130], [190, 290], [60, 290]];
    const capped = polylabel(horseshoe, 4, 300);
    const full = polylabel(horseshoe, 4, 100000);
    expect(capped.steps.length).toBeLessThan(300);
    expect(capped.best.d).toBeCloseTo(full.best.d, 6);
  });
});
