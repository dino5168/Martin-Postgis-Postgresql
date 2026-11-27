import { lonLatToTile, metersPerPixel, quadkey, tileEnvelope, toMercator, ORIGIN_SHIFT } from '../algorithms/mercator';
import { encodeGeometry, varint, type GeomType } from '../algorithms/mvt';
import type { Pt } from '../algorithms/geom';
import { createPlayer, selectTool, type Frame } from '../core/player';
import { circle, line, polygon, polyline, rect, text, type Shape } from '../core/scene';

// ------------------------------------------------------------------ Web Mercator & z/x/y

const TILE_PSEUDO = [
  'TILE(lon, lat, z):   -- EPSG:4326 → EPSG:3857 → z/x/y',
  '  x_m ← R · λ',
  '  y_m ← R · ln(tan(π/4 + φ/2))        -- 緯度越高越被拉長',
  '  n ← 2^z',
  '  tx ← ⌊(x_m + πR) / 2πR · n⌋',
  '  ty ← ⌊(πR − y_m) / 2πR · n⌋         -- XYZ：y 由北往南數',
  '  s ← 2πR / n',
  '  ST_TileEnvelope(z,tx,ty) = [−πR + tx·s, πR − (ty+1)·s, −πR + (tx+1)·s, πR − ty·s]',
];

const TAIWAN: Array<[number, number]> = [
  [121.0, 25.3], [121.6, 25.3], [122.0, 25.0], [121.9, 24.6], [121.6, 24.0], [121.4, 23.2], [121.0, 22.6],
  [120.85, 21.9], [120.7, 22.3], [120.3, 22.6], [120.1, 23.0], [120.15, 23.6], [120.4, 24.2], [120.7, 24.6], [121.0, 25.0],
];

const SITES: Record<string, { name: string; ll: [number, number] }> = {
  t101: { name: '台北 101', ll: [121.5645, 25.0339] },
  sanxia: { name: '三峽（起始畫面）', ll: [121.37621, 24.93873] },
  penghu: { name: '澎湖馬公', ll: [119.5664, 23.5655] },
};

const VIEW = 300;
const VX = 20;
const VY = 10;

function tileFrames(site: string, maxZ: number): Frame[] {
  const s = SITES[site] ?? (SITES.t101 as { name: string; ll: [number, number] });
  const [lon, lat] = s.ll;
  const [mx, my] = toMercator(lon, lat);
  const frames: Frame[] = [];
  for (let z = 0; z <= maxZ; z++) {
    const [tx, ty] = lonLatToTile(lon, lat, z);
    const [minX, minY, maxX, maxY] = tileEnvelope(z, tx, ty);
    // Map EPSG:3857 metres into the view of tile (z, tx, ty).
    const toView = (x: number, y: number): Pt => [VX + ((x - minX) / (maxX - minX)) * VIEW, VY + ((maxY - y) / (maxY - minY)) * VIEW];
    const shapes: Shape[] = [rect('view', VX, VY, VIEW, VIEW, 'plane')];
    // Graticule clipped to the view: shows meridians evenly spaced, parallels stretching poleward.
    for (let la = -75; la <= 75; la += 15) {
      const [, gy] = toMercator(0, la);
      if (gy < minY || gy > maxY) continue;
      const [, vy] = toView(0, gy);
      shapes.push(line(`lat${la}`, VX, vy, VX + VIEW, vy, 'grat'));
      shapes.push(text(`latl${la}`, VX + 4, vy - 3, `${la}°`, 'lbl xs dim'));
    }
    for (let lo = -180; lo <= 180; lo += 30) {
      const [gx] = toMercator(lo, 0);
      if (gx < minX || gx > maxX) continue;
      const [vx] = toView(gx, 0);
      shapes.push(line(`lon${lo}`, vx, VY, vx, VY + VIEW, 'grat'));
    }
    const tw = TAIWAN.map(([a, b]) => { const [x, y] = toMercator(a, b); return toView(x, y); });
    shapes.push(polygon('taiwan', tw, 'land-shape', { 'clip-path': 'url(#merc-view)' }));
    // Children of this tile at z+1; highlight the one containing the site.
    const [cx, cy] = lonLatToTile(lon, lat, z + 1);
    for (let i = 0; i < 4; i++) {
      const dx = i % 2;
      const dy = Math.floor(i / 2);
      const on = cx === tx * 2 + dx && cy === ty * 2 + dy;
      shapes.push(rect(`ch${i}`, VX + dx * VIEW / 2, VY + dy * VIEW / 2, VIEW / 2, VIEW / 2, `child ${on && z < maxZ ? 'hl' : ''}`));
      shapes.push(text(`chl${i}`, VX + dx * VIEW / 2 + 6, VY + dy * VIEW / 2 + 16, `${tx * 2 + dx}/${ty * 2 + dy}`, 'lbl xs mono dim'));
    }
    if (z === maxZ) {
      const m = 64 / 4096;
      shapes.push(rect('margin', VX - VIEW * m, VY - VIEW * m, VIEW * (1 + 2 * m), VIEW * (1 + 2 * m), 'qbox'));
    }
    const [px, py] = toView(mx, my);
    shapes.push(circle('site', px, py, 6, 'qpt'));
    const info: Array<[string, string]> = [
      ['z / x / y', `${z} / ${tx} / ${ty}`],
      ['quadkey', quadkey(z, tx, ty) || '（空）'],
      ['每層圖磚數', `${(2 ** z).toLocaleString()} × ${(2 ** z).toLocaleString()}`],
      ['envelope (3857)', `[${minX.toFixed(0)}, ${minY.toFixed(0)}, ${maxX.toFixed(0)}, ${maxY.toFixed(0)}]`],
      ['解析度（赤道）', `${metersPerPixel(z, 512).toFixed(z > 10 ? 2 : 0)} m / px（512 px 圖磚）`],
    ];
    info.forEach(([k, v], i) => {
      shapes.push(text(`ik${i}`, 350, 40 + i * 44, k, 'lbl sm dim'));
      shapes.push(text(`iv${i}`, 350, 60 + i * 44, v, 'lbl mono'));
    });
    const note = z === 0
      ? `z0：整個世界（±${ORIGIN_SHIFT.toFixed(0)} m，緯度 ±85.0511°）是一張圖磚。${s.name} 經 <code>ST_Transform(geom, 3857)</code> 得 (${mx.toFixed(0)}, ${my.toFixed(0)}) m。`
      : z === maxZ
        ? `z${z}（Martin maxzoom）：本專案 tile function 以 <code>ST_TileEnvelope(${z}, ${tx}, ${ty}, margin => 64.0/4096)</code> 查詢，虛線是外擴 64/4096 的 buffer，避免跨圖磚線條在邊界斷開。`
        : `z${z}：每升一級，圖磚切成 4 個子圖磚；${s.name} 落在 x=${tx}, y=${ty}。下一級的子圖磚（亮框）= (${cx}, ${cy})。`;
    frames.push({ shapes, line: z === 0 ? 2 : z === maxZ ? 7 : 5, note, vars: info.slice(0, 2) });
  }
  return frames;
}

export function tileViz(): HTMLElement {
  let site = 't101';
  const prog = () => ({ pseudocode: TILE_PSEUDO, frames: tileFrames(site, 14) });
  const player = createPlayer({
    title: 'Web Mercator 與 z/x/y 圖磚金字塔', width: 860, height: 320, ...prog(),
    defs: `<clipPath id="merc-view"><rect x="${VX}" y="${VY}" width="${VIEW}" height="${VIEW}"/></clipPath>`,
    tools: [selectTool('地點', Object.entries(SITES).map(([k, v]) => [k, v.name] as const), (v) => { site = v; player.setProgram(prog()); }, 't101')],
  });
  return player.el;
}

// ------------------------------------------------------------------ MVT geometry encoding

const MVT_PSEUDO = [
  'ENCODE(geom):   -- 座標已由 ST_AsMVTGeom 量化成 0..4096 整數',
  '  cursor ← (0, 0)',
  '  emit CommandInteger(MoveTo, 1)        -- (id & 7) | (count << 3)',
  '  emit zigzag(x₀ − cursor.x), zigzag(y₀ − cursor.y)；cursor ← p₀',
  '  emit CommandInteger(LineTo, n − 1)',
  '  for i in 1..n−1: emit zigzag(Δx), zigzag(Δy)；cursor ← pᵢ',
  '  if polygon: emit CommandInteger(ClosePath, 1)',
  '  每個 uint32 以 protobuf varint 寫出（packed repeated）',
];

const GEOMS: Record<GeomType, Pt[]> = {
  point: [[2050, 1700]],
  line: [[300, 3600], [1400, 2600], [2300, 2900], [3800, 900]],
  polygon: [[1200, 800], [2600, 700], [3000, 2100], [1800, 2900], [900, 2000]],
};

const TS = 280;
const TX = 20;
const TY = 20;
const tv = ([x, y]: Pt): Pt => [TX + (x / 4096) * TS, TY + (y / 4096) * TS];

function mvtFrames(type: GeomType): Frame[] {
  const pts = GEOMS[type];
  const { steps } = encodeGeometry(type, pts);
  return steps.map((s) => {
    const shapes: Shape[] = [rect('tile', TX, TY, TS, TS, 'plane')];
    for (let g = 1; g < 4; g++) {
      shapes.push(line(`gx${g}`, TX + (g * TS) / 4, TY, TX + (g * TS) / 4, TY + TS, 'grat'));
      shapes.push(line(`gy${g}`, TX, TY + (g * TS) / 4, TX + TS, TY + (g * TS) / 4, 'grat'));
    }
    shapes.push(text('o', TX - 2, TY - 6, '(0,0)', 'lbl xs mono dim'));
    shapes.push(text('e', TX + TS - 40, TY + TS + 14, '(4096,4096)', 'lbl xs mono dim'));
    const vs = pts.map(tv);
    if (type === 'polygon') shapes.push(polygon('geom', vs, 'area faint'));
    else if (type === 'line') shapes.push(polyline('geom', vs, 'line-orig'));
    const done = s.vertex < 0 ? pts.length : s.vertex + 1;
    if (done > 1 && type !== 'point') shapes.push(polyline('drawn', vs.slice(0, done), 'line-kept'));
    vs.forEach((v, i) => shapes.push(circle(`v${i}`, v[0], v[1], 5, `pt ${i === s.vertex ? 'hl' : i < done ? 'ok' : ''}`)));
    const [cx, cy] = tv(s.cursor);
    if (s.vertex >= 0) {
      const target = vs[s.vertex] as Pt;
      shapes.push(line('delta', cx, cy, target[0], target[1], 'delta'));
    }
    shapes.push(circle('cursor', s.vertex >= 0 ? (vs[s.vertex] as Pt)[0] : cx, s.vertex >= 0 ? (vs[s.vertex] as Pt)[1] : cy, 9, 'cursor'));
    // Token stream.
    shapes.push(text('tt', 330, 30, 'geometry 欄位（uint32 序列）', 'lbl'));
    s.tokens.forEach((t, i) => {
      const x = 330 + (i % 6) * 86;
      const y = 42 + Math.floor(i / 6) * 58;
      shapes.push(rect(`tk${i}`, x, y, 80, 48, `box ${t.kind === 'cmd' ? 'cmd' : 'data'}`, { rx: 4 }));
      shapes.push(text(`tkv${i}`, x + 40, y + 21, String(t.value), 'lbl mono', { 'text-anchor': 'middle' }));
      shapes.push(text(`tkl${i}`, x + 40, y + 39, t.label, 'lbl xs mono dim', { 'text-anchor': 'middle' }));
    });
    const bytes = s.tokens.flatMap((t) => varint(t.value));
    shapes.push(text('bt', 330, 230, `varint bytes（${bytes.length}）`, 'lbl'));
    shapes.push(text('bv', 330, 254, bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ').slice(0, 78), 'lbl sm mono'));
    if (bytes.join(' ').length > 78) shapes.push(text('bv2', 330, 274, bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ').slice(78, 156), 'lbl sm mono'));
    return { shapes, line: s.line, note: s.note, vars: [['cursor', `(${s.cursor[0]}, ${s.cursor[1]})`]] };
  });
}

export function mvtViz(): HTMLElement {
  const player = createPlayer({
    title: 'MVT 幾何編碼：Command + zigzag delta + varint', width: 860, height: 320, pseudocode: MVT_PSEUDO, frames: mvtFrames('polygon'),
    tools: [selectTool('型別', [['point', 'Point'], ['line', 'LineString'], ['polygon', 'Polygon']], (v) => player.setProgram({ pseudocode: MVT_PSEUDO, frames: mvtFrames(v as GeomType) }), 'polygon')],
  });
  return player.el;
}
