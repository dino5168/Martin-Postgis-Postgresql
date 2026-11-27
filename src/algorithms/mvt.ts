import type { Pt } from './geom';

export const MOVE_TO = 1;
export const LINE_TO = 2;
export const CLOSE_PATH = 7;

/** ZigZag maps signed ints to unsigned so small negatives stay small: 0,-1,1,-2 → 0,1,2,3. */
export const zigzag = (n: number): number => ((n << 1) ^ (n >> 31)) >>> 0;
export const unzigzag = (n: number): number => (n >>> 1) ^ -(n & 1);

/** MVT command integer: low 3 bits = command id, high bits = repeat count. */
export const command = (id: number, count: number): number => ((id & 0x7) | (count << 3)) >>> 0;

/**
 * Protobuf base-128 varint encoding.
 *
 * Args:
 *   n: Unsigned 32-bit integer.
 *
 * Returns:
 *   Bytes, least-significant group first, high bit = continuation.
 */
export function varint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

/**
 * Map a projected coordinate into integer tile space (y down), like ST_AsMVTGeom.
 *
 * Args:
 *   p: EPSG:3857 coordinate.
 *   env: Tile envelope [minX, minY, maxX, maxY] in EPSG:3857.
 *   extent: Tile extent; Martin / PostGIS default 4096.
 */
export function quantize(p: Pt, env: readonly [number, number, number, number], extent = 4096): [number, number] {
  const [minX, , maxX, maxY] = env;
  const scale = extent / (maxX - minX);
  return [Math.round((p[0] - minX) * scale), Math.round((maxY - p[1]) * scale)];
}

export type GeomType = 'point' | 'line' | 'polygon';

export interface Token {
  kind: 'cmd' | 'param';
  value: number;
  label: string;
}

export interface MvtStep {
  line: number;
  note: string;
  cursor: Pt;
  vertex: number;
  tokens: Token[];
}

/**
 * Encode one geometry (one part) into the MVT command stream with a trace.
 *
 * Polygons pass their ring open; ClosePath closes it. The cursor persists
 * between commands, so every parameter is a zigzagged delta.
 *
 * Args:
 *   type: Geometry type.
 *   pts: Integer tile coordinates.
 *
 * Returns:
 *   Command stream and per-token trace.
 */
export function encodeGeometry(type: GeomType, pts: readonly Pt[]): { ints: number[]; steps: MvtStep[] } {
  const tokens: Token[] = [];
  const steps: MvtStep[] = [];
  let cursor: Pt = [0, 0];
  const push = (t: Token): void => { tokens.push(t); };
  const snap = (line: number, note: string, vertex: number): void => { steps.push({ line, note, cursor, vertex, tokens: [...tokens] }); };

  const moveParams = (p: Pt, i: number, line: number): void => {
    const dx = p[0] - cursor[0];
    const dy = p[1] - cursor[1];
    push({ kind: 'param', value: zigzag(dx), label: `zz(${dx})` });
    push({ kind: 'param', value: zigzag(dy), label: `zz(${dy})` });
    snap(line, `頂點 ${i} (${p[0]}, ${p[1]})：相對游標 (${cursor[0]}, ${cursor[1]}) 的差 (${dx}, ${dy}) → zigzag → ${zigzag(dx)}, ${zigzag(dy)}`, i);
    cursor = p;
  };

  const [first, ...rest] = pts;
  if (!first) return { ints: [], steps };
  push({ kind: 'cmd', value: command(MOVE_TO, 1), label: 'MoveTo×1' });
  snap(2, `MoveTo(id=1) count=1 → (1 | 1<<3) = ${command(MOVE_TO, 1)}`, 0);
  moveParams(first, 0, 3);
  if (type !== 'point' && rest.length > 0) {
    push({ kind: 'cmd', value: command(LINE_TO, rest.length), label: `LineTo×${rest.length}` });
    snap(4, `LineTo(id=2) count=${rest.length} → (2 | ${rest.length}<<3) = ${command(LINE_TO, rest.length)}`, 0);
    rest.forEach((p, k) => moveParams(p, k + 1, 5));
  }
  if (type === 'polygon') {
    push({ kind: 'cmd', value: command(CLOSE_PATH, 1), label: 'ClosePath' });
    snap(6, `ClosePath(id=7) count=1 → ${command(CLOSE_PATH, 1)}（不帶參數，回到起點）`, 0);
  }
  snap(7, `完成：${tokens.length} 個 uint32 → varint 編碼共 ${tokens.reduce((s, t) => s + varint(t.value).length, 0)} bytes`, -1);
  return { ints: tokens.map((t) => t.value), steps };
}

/** Decode a command stream back to coordinates (single part), for round-trip tests. */
export function decodeGeometry(ints: readonly number[]): Pt[] {
  const out: Pt[] = [];
  let x = 0;
  let y = 0;
  let i = 0;
  while (i < ints.length) {
    const c = ints[i++] as number;
    const id = c & 0x7;
    const count = c >>> 3;
    if (id === CLOSE_PATH) continue;
    for (let k = 0; k < count; k++) {
      x += unzigzag(ints[i++] as number);
      y += unzigzag(ints[i++] as number);
      out.push([x, y]);
    }
  }
  return out;
}
