export type Pt = readonly [number, number];

/** Axis-aligned bounding box (the 2D GiST key in PostGIS is a BOX2DF of the same shape). */
export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const area = (r: Rect): number => (r.maxX - r.minX) * (r.maxY - r.minY);

export const union = (a: Rect, b: Rect): Rect => ({
  minX: Math.min(a.minX, b.minX),
  minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX),
  maxY: Math.max(a.maxY, b.maxY),
});

export const unionAll = (rs: readonly Rect[]): Rect => {
  const [first, ...rest] = rs;
  if (!first) throw new RangeError('unionAll of empty list');
  return rest.reduce(union, first);
};

/** The `&&` operator: bounding boxes overlap (touching counts). */
export const intersects = (a: Rect, b: Rect): boolean =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

export const enlargement = (r: Rect, add: Rect): number => area(union(r, add)) - area(r);

export const pointRect = ([x, y]: Pt): Rect => ({ minX: x, minY: y, maxX: x, maxY: y });

/** Minimum distance from a point to a box: the lower bound KNN uses for index entries. */
export function minDist([x, y]: Pt, r: Rect): number {
  const dx = Math.max(r.minX - x, 0, x - r.maxX);
  const dy = Math.max(r.minY - y, 0, y - r.maxY);
  return Math.hypot(dx, dy);
}

export const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from point p to segment ab. */
export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return dist(p, [a[0] + t * dx, a[1] + t * dy]);
}

/** Perpendicular distance from p to the infinite line through a and b (Douglas–Peucker metric). */
export function perpDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return dist(p, a);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

/** Crossing-number point-in-polygon test; ring may be open or closed. */
export function pointInRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i] as Pt;
    const b = ring[j] as Pt;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Signed distance to ring boundary: positive inside, negative outside. */
export function signedDist(p: Pt, ring: readonly Pt[]): number {
  let d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) d = Math.min(d, segDist(p, ring[i] as Pt, ring[j] as Pt));
  return pointInRing(p, ring) ? d : -d;
}

/** Shoelace area; positive for counter-clockwise rings in a y-up system. */
export function ringArea(ring: readonly Pt[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i] as Pt;
    const b = ring[j] as Pt;
    s += (b[0] - a[0]) * (b[1] + a[1]);
  }
  return s / 2;
}

/** Deterministic PRNG (mulberry32) so animations are reproducible from a seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const orient = (a: Pt, b: Pt, c: Pt): number => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));

/** Proper or touching segment intersection test. */
export function segmentsIntersect(p1: Pt, p2: Pt, q1: Pt, q2: Pt): boolean {
  const o1 = orient(p1, p2, q1);
  const o2 = orient(p1, p2, q2);
  const o3 = orient(q1, q2, p1);
  const o4 = orient(q1, q2, p2);
  if (o1 !== o2 && o3 !== o4) return true;
  const onSeg = (a: Pt, b: Pt, c: Pt): boolean => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  return (o1 === 0 && onSeg(p1, p2, q1)) || (o2 === 0 && onSeg(p1, p2, q2)) || (o3 === 0 && onSeg(q1, q2, p1)) || (o4 === 0 && onSeg(q1, q2, p2));
}

/** Exact polygon/polygon intersects (the "refine" step after a bbox `&&` filter). */
export function polygonsIntersect(a: readonly Pt[], b: readonly Pt[]): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (segmentsIntersect(a[i] as Pt, a[(i + 1) % a.length] as Pt, b[j] as Pt, b[(j + 1) % b.length] as Pt)) return true;
    }
  }
  return pointInRing(a[0] as Pt, b) || pointInRing(b[0] as Pt, a);
}

export const ringBox = (ring: readonly Pt[]): Rect => ({
  minX: Math.min(...ring.map((p) => p[0])),
  minY: Math.min(...ring.map((p) => p[1])),
  maxX: Math.max(...ring.map((p) => p[0])),
  maxY: Math.max(...ring.map((p) => p[1])),
});
