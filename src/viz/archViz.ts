import { intersects, polygonsIntersect, ringBox, rng, type Pt } from '../algorithms/geom';
import { createPlayer, selectTool, type Frame } from '../core/player';
import { circle, line, polygon, rect, text, type Shape } from '../core/scene';

interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  sub?: string;
  zone?: string;
}

const boxShapes = (boxes: readonly Box[], active: ReadonlySet<string>, done: ReadonlySet<string> = new Set()): Shape[] =>
  boxes.flatMap((b) => [
    rect(`bx-${b.id}`, b.x, b.y, b.w, b.h, `box ${b.zone ?? ''} ${active.has(b.id) ? 'hl' : done.has(b.id) ? 'ok' : ''}`, { rx: 6 }),
    text(`bl-${b.id}`, b.x + b.w / 2, b.y + (b.sub ? b.h / 2 - 2 : b.h / 2 + 5), b.label, 'lbl', { 'text-anchor': 'middle' }),
    ...(b.sub ? [text(`bs-${b.id}`, b.x + b.w / 2, b.y + b.h / 2 + 16, b.sub, 'lbl xs dim', { 'text-anchor': 'middle' })] : []),
  ]);

const centre = (b: Box): Pt => [b.x + b.w / 2, b.y + b.h / 2];

// ------------------------------------------------------------------ Tile request lifecycle

const REQ_BOXES: Box[] = [
  { id: 'map', x: 20, y: 30, w: 150, h: 60, label: 'MapLibre GL', sub: '瀏覽器 / Web Worker', zone: 'client' },
  { id: 'http', x: 240, y: 30, w: 150, h: 60, label: 'Martin HTTP', sub: 'actix-web + tokio', zone: 'martin' },
  { id: 'cache', x: 460, y: 30, w: 150, h: 60, label: 'Tile cache', sub: 'moka（記憶體）', zone: 'martin' },
  { id: 'pool', x: 680, y: 30, w: 160, h: 60, label: '連線池', sub: 'deadpool-postgres', zone: 'martin' },
  { id: 'backend', x: 680, y: 170, w: 160, h: 60, label: 'PostgreSQL backend', sub: '每連線一個 process', zone: 'pg' },
  { id: 'plan', x: 460, y: 170, w: 150, h: 60, label: 'Planner / Executor', sub: 'tile_roads(z,x,y)', zone: 'pg' },
  { id: 'gist', x: 240, y: 170, w: 150, h: 60, label: 'GiST index + heap', sub: 'geom && bbox', zone: 'pg' },
  { id: 'mvt', x: 20, y: 170, w: 150, h: 60, label: 'ST_AsMVTGeom / ST_AsMVT', sub: 'PostGIS', zone: 'pg' },
];

const REQ_FLOW_MISS: Array<{ at: string; line: number; note: string }> = [
  { at: 'map', line: 0, note: 'MapLibre 依目前視窗算出要的圖磚，發出 <code>GET /land,boundaries,…,pois/14/13724/7014</code>（9 個 source 合併成一個 URL）。' },
  { at: 'http', line: 1, note: 'actix-web 在 tokio 執行緒上非同步處理：解析路徑 → 查 catalog（啟動時掃描出的 source 清單）；任一 source 不存在就整串 404。' },
  { at: 'cache', line: 2, note: '以 (source, z, x, y) 為鍵查記憶體快取：<b>未命中</b>。' },
  { at: 'pool', line: 3, note: '從 deadpool 取一條現成連線（避免每次 TCP + 認證 + fork 的成本）；9 個 source 各自並行查詢。' },
  { at: 'backend', line: 4, note: '該連線對應的 backend process 收到 <code>SELECT tile_roads($1,$2,$3)</code>（prepared statement）。' },
  { at: 'plan', line: 5, note: 'tile function 內：<code>ST_Transform(ST_TileEnvelope(z,x,y, margin => 64.0/4096), 4326)</code> 算出查詢框；planner 依成本選 GiST index scan。' },
  { at: 'gist', line: 6, note: 'GiST <code>(geom, minzoom)</code> 篩出 bbox 重疊且 <code>minzoom ≤ z</code> 的候選 → 依 TID 讀 heap 頁（shared_buffers 命中就不碰磁碟）。' },
  { at: 'mvt', line: 7, note: '<code>ST_AsMVTGeom</code>：<code>ST_Transform(geom, 3857)</code> → 量化到 0..4096 → 裁切（buffer 64）→ <code>ST_AsMVT</code> 彙總成 protobuf <code>bytea</code>。' },
  { at: 'backend', line: 8, note: '結果以 PostgreSQL wire protocol 回傳一個 <code>bytea</code>；連線歸還連線池。' },
  { at: 'cache', line: 9, note: 'Martin 把 9 個 layer 的位元組<b>直接串接</b>（protobuf 的 repeated layer 欄位可串接）→ 存入快取。' },
  { at: 'http', line: 10, note: '依 <code>Accept-Encoding</code> gzip 壓縮後回應（z14 台北的合併圖磚約 450 KB，gzip 後約減半）。' },
  { at: 'map', line: 11, note: 'Web Worker 解碼 protobuf → 依 style 做 symbol 排版、三角化 → 主執行緒以 WebGL 繪製。' },
];

const REQ_FLOW_HIT: Array<{ at: string; line: number; note: string }> = [
  { at: 'map', line: 0, note: '使用者平移回剛看過的區域，再次請求同一張圖磚。' },
  { at: 'http', line: 1, note: 'Martin 解析路徑。' },
  { at: 'cache', line: 2, note: '快取<b>命中</b>：直接取出位元組，完全不碰 PostgreSQL。改了 tile function 或資料後要重啟服務清快取，就是這個原因。' },
  { at: 'http', line: 10, note: '壓縮後回應。' },
  { at: 'map', line: 11, note: '前端解碼繪製。（瀏覽器自己的 HTTP cache 還可能在更前面就擋下請求。）' },
];

const REQ_PSEUDO = [
  'MapLibre：GET /{sources}/{z}/{x}/{y}',
  'Martin：解析 source 清單（catalog）',
  'cache.get(key) ── 命中 → 跳到回應',
  'pool.get() 取連線（各 source 並行）',
  'backend：SELECT tile_fn(z, x, y)',
  '  bbox ← ST_TileEnvelope(z,x,y) → 4326',
  '  GiST scan：geom && bbox AND minzoom ≤ z',
  '  ST_AsMVTGeom → ST_AsMVT → bytea',
  '回傳 bytea，連線歸還',
  '串接各 layer → cache.put',
  'gzip → HTTP 200',
  'Worker 解碼 → WebGL 繪製',
];

function reqFrames(hit: boolean): Frame[] {
  const flow = hit ? REQ_FLOW_HIT : REQ_FLOW_MISS;
  const byId = new Map(REQ_BOXES.map((b) => [b.id, b]));
  const done = new Set<string>();
  return flow.map((f, i) => {
    const b = byId.get(f.at) as Box;
    const [px, py] = centre(b);
    done.add(f.at);
    const shapes: Shape[] = [
      rect('z-martin', 230, 14, 620, 90, 'zone', { rx: 10 }),
      text('z-martin-t', 240, 120, 'Martin（Rust）', 'lbl xs dim'),
      rect('z-pg', 10, 154, 840, 90, 'zone disk', { rx: 10 }),
      text('z-pg-t', 20, 262, 'PostgreSQL 17 + PostGIS 3.6', 'lbl xs dim'),
    ];
    // Fixed wiring of the pipeline.
    const wires: Array<[string, string]> = [['map', 'http'], ['http', 'cache'], ['cache', 'pool'], ['pool', 'backend'], ['backend', 'plan'], ['plan', 'gist'], ['gist', 'mvt']];
    wires.forEach(([a, c]) => {
      const [x1, y1] = centre(byId.get(a) as Box);
      const [x2, y2] = centre(byId.get(c) as Box);
      shapes.push(line(`w-${a}-${c}`, x1, y1, x2, y2, 'edge'));
    });
    shapes.push(...boxShapes(REQ_BOXES, new Set([f.at]), new Set([...done].filter((d) => d !== f.at))));
    shapes.push(circle('packet', px, py - 34, 9, i >= flow.length / 2 && !hit ? 'packet back' : 'packet'));
    return { shapes, line: f.line, note: f.note, vars: [['步驟', `${i + 1} / ${flow.length}`]] };
  });
}

export function tileRequestViz(): HTMLElement {
  const player = createPlayer({
    title: '一張圖磚的旅程：MapLibre → Martin → PostgreSQL/PostGIS', width: 860, height: 280, pseudocode: REQ_PSEUDO, frames: reqFrames(false),
    tools: [selectTool('情境', [['miss', '快取未命中'], ['hit', '快取命中']], (v) => player.setProgram({ pseudocode: REQ_PSEUDO, frames: reqFrames(v === 'hit') }), 'miss')],
  });
  return player.el;
}

// ------------------------------------------------------------------ PostgreSQL processes

const PROC_PSEUDO = [
  'postmaster 監聽 5432',
  'client 連線 → postmaster fork() 出 backend',
  'backend 認證（pg_hba.conf）後專屬服務此連線',
  'backend 讀寫 shared_buffers；自己的 work_mem 排序／雜湊',
  '變更先寫 WAL buffers → walwriter flush',
  'bgwriter 平時慢慢寫回 dirty 頁',
  'checkpointer 定期建立 checkpoint',
  'autovacuum 回收死 tuple、更新統計',
];

const PROC_BOXES: Box[] = [
  { id: 'client1', x: 20, y: 20, w: 120, h: 44, label: 'Martin 連線 1', zone: 'client' },
  { id: 'client2', x: 20, y: 80, w: 120, h: 44, label: 'psql', zone: 'client' },
  { id: 'pm', x: 200, y: 20, w: 140, h: 44, label: 'postmaster', zone: 'pg' },
  { id: 'be1', x: 200, y: 90, w: 140, h: 44, label: 'backend', sub: 'work_mem', zone: 'pg' },
  { id: 'be2', x: 200, y: 150, w: 140, h: 44, label: 'backend', sub: 'work_mem', zone: 'pg' },
  { id: 'sb', x: 400, y: 20, w: 200, h: 70, label: 'shared_buffers', sub: '8 KB 頁的快取', zone: 'mem' },
  { id: 'walb', x: 400, y: 100, w: 95, h: 50, label: 'WAL buffers', zone: 'mem' },
  { id: 'clog', x: 505, y: 100, w: 95, h: 50, label: 'clog / locks', zone: 'mem' },
  { id: 'walw', x: 650, y: 20, w: 190, h: 40, label: 'walwriter', zone: 'pg' },
  { id: 'bgw', x: 650, y: 70, w: 190, h: 40, label: 'background writer', zone: 'pg' },
  { id: 'ckpt', x: 650, y: 120, w: 190, h: 40, label: 'checkpointer', zone: 'pg' },
  { id: 'av', x: 650, y: 170, w: 190, h: 40, label: 'autovacuum launcher / workers', zone: 'pg' },
  { id: 'data', x: 400, y: 200, w: 95, h: 50, label: 'base/（資料檔）', zone: 'disk' },
  { id: 'wal', x: 505, y: 200, w: 95, h: 50, label: 'pg_wal/', zone: 'disk' },
];

const PROC_STEPS: Array<{ on: string[]; line: number; note: string; hide?: string[] }> = [
  { on: ['pm'], line: 0, note: 'PostgreSQL 是 <b>多 process</b> 架構（不是多執行緒）：postmaster 是所有 process 的父親，負責監聽與 fork。', hide: ['be1', 'be2'] },
  { on: ['client1', 'pm', 'be1'], line: 1, note: '每個 client 連線都 fork 一個專屬 backend process。fork 有成本 → Martin 用連線池重複使用連線。', hide: ['be2'] },
  { on: ['client2', 'be2'], line: 2, note: '第二個連線得到第二個 backend；backend 之間<b>只透過 shared memory 溝通</b>。' },
  { on: ['be1', 'be2', 'sb'], line: 3, note: '所有 backend 共用 shared_buffers（頁快取）；排序、Hash Join 用各自的 <code>work_mem</code>，建 index 用 <code>maintenance_work_mem</code>。' },
  { on: ['walb', 'walw', 'wal'], line: 4, note: '任何修改先寫 WAL buffers，commit 時 flush 到 <code>pg_wal/</code>（循序寫，快）。' },
  { on: ['bgw', 'sb', 'data'], line: 5, note: 'background writer 平時就把 dirty 頁寫回資料檔，讓 backend 找空 buffer 時不必自己寫。' },
  { on: ['ckpt', 'data'], line: 6, note: 'checkpointer 定期把所有 dirty 頁寫回並記下 REDO 點 → 當機只需重播之後的 WAL。' },
  { on: ['av', 'clog'], line: 7, note: 'MVCC 讓 UPDATE/DELETE 留下舊版本；autovacuum 回收空間、凍結舊 xid、ANALYZE 更新 planner 統計。osm2pgsql 匯入後跑 <code>ANALYZE</code> 就是為了讓 planner 估得準。' },
];

function procFrames(): Frame[] {
  return PROC_STEPS.map((s) => {
    const hidden = new Set(s.hide ?? []);
    const boxes = PROC_BOXES.filter((b) => !hidden.has(b.id));
    const ids = new Set(boxes.map((b) => b.id));
    const shapes: Shape[] = [rect('shm', 390, 10, 220, 150, 'zone', { rx: 10 }), text('shm-t', 400, 176, 'shared memory', 'lbl xs dim')];
    const wires: Array<[string, string]> = [['client1', 'be1'], ['client2', 'be2'], ['pm', 'be1'], ['pm', 'be2'], ['be1', 'sb'], ['be2', 'sb'], ['walw', 'walb'], ['bgw', 'sb'], ['ckpt', 'sb'], ['sb', 'data'], ['walb', 'wal']];
    wires.forEach(([a, b]) => {
      if (!ids.has(a) || !ids.has(b)) return;
      const A = PROC_BOXES.find((x) => x.id === a) as Box;
      const B = PROC_BOXES.find((x) => x.id === b) as Box;
      const [x1, y1] = centre(A);
      const [x2, y2] = centre(B);
      shapes.push(line(`pw-${a}-${b}`, x1, y1, x2, y2, `edge ${s.on.includes(a) && s.on.includes(b) ? 'hl' : ''}`));
    });
    shapes.push(...boxShapes(boxes, new Set(s.on)));
    return { shapes, line: s.line, note: s.note };
  });
}

export function processViz(): HTMLElement {
  return createPlayer({ title: 'PostgreSQL 的 process 與記憶體架構', width: 860, height: 270, pseudocode: PROC_PSEUDO, frames: procFrames() }).el;
}

// ------------------------------------------------------------------ Heap page layout

const PAGE_PSEUDO = [
  '8 KB 頁 = PageHeader(24B) | ItemId[] → … ← tuples | special',
  'INSERT：ItemId 從前往後長，tuple 從後往前長',
  'UPDATE：寫新版本；舊版 xmax ← 我的 xid，t_ctid → 新版',
  'DELETE：只設 xmax，空間還在',
  'VACUUM：死 tuple 移除，ItemId 標 unused，空間重整',
];

interface PageTuple { lp: number; label: string; xmin: number; xmax: number; size: number; dead?: boolean; next?: number }

function pageFrames(): Frame[] {
  const X0 = 20;
  const W = 820;
  const HDR = 70;
  const LP = 44;
  const scale = (b: number): number => (b / 8192) * W;
  const states: Array<{ tuples: PageTuple[]; line: number; note: string; lpDead?: number[] }> = [];
  const t: PageTuple[] = [];
  states.push({ tuples: [], line: 0, note: '空的 heap 頁。PageHeader 記錄 pd_lower（ItemId 陣列結尾）與 pd_upper（tuple 區開頭），中間就是可用空間。' });
  const add = (label: string, size: number): void => { t.push({ lp: t.length + 1, label, xmin: 100 + t.length, xmax: 0, size }); };
  add('道路 A', 900); states.push({ tuples: t.map((x) => ({ ...x })), line: 1, note: '插入第 1 筆：ItemId (0,1) 指向頁尾的 tuple。tuple header 23 bytes 含 xmin/xmax/t_ctid。' });
  add('道路 B', 1400); states.push({ tuples: t.map((x) => ({ ...x })), line: 1, note: '第 2 筆：ItemId 往右長，tuple 往左長。ctid = (頁號, ItemId 序號) 就是 index 裡存的 TID。' });
  add('道路 C', 700); states.push({ tuples: t.map((x) => ({ ...x })), line: 1, note: '第 3 筆。幾何超過約 2 KB 會被壓縮或搬到 TOAST 表，頁內只留指標。' });
  (t[1] as PageTuple).xmax = 200; (t[1] as PageTuple).next = 4; t.push({ lp: 4, label: '道路 B′', xmin: 200, xmax: 0, size: 1450 });
  states.push({ tuples: t.map((x) => ({ ...x })), line: 2, note: 'UPDATE 道路 B：不是原地改，而是寫一個新版本 (0,4)；舊版 xmax = 200、t_ctid 指向 (0,4)。同頁且沒改到 index 欄位時是 HOT update，index 不必更新。' });
  (t[2] as PageTuple).xmax = 201;
  states.push({ tuples: t.map((x) => ({ ...x })), line: 3, note: 'DELETE 道路 C：只把 xmax 設成 201，tuple 仍佔空間（其他快照可能還看得到它）。' });
  const live = t.filter((x) => x.xmax === 0);
  states.push({ tuples: live.map((x) => ({ ...x, dead: false })), lpDead: [2, 3], line: 4, note: 'VACUUM（等到沒有快照需要舊版本後）：移除死 tuple、重整頁內空間；ItemId 2、3 變 unused 可再利用（ItemId 不能直接刪，因為 index 可能還指著它）。' });

  return states.map((st) => {
    const shapes: Shape[] = [rect('page', X0, 60, W, 120, 'plane')];
    shapes.push(rect('hdr', X0, 60, HDR, 120, 'box cmd'));
    shapes.push(text('hdr-t', X0 + HDR / 2, 125, 'Header', 'lbl xs', { 'text-anchor': 'middle' }));
    const maxLp = Math.max(0, ...st.tuples.map((x) => x.lp), ...(st.lpDead ?? []));
    for (let i = 1; i <= maxLp; i++) {
      const tup = st.tuples.find((x) => x.lp === i);
      const x = X0 + HDR + (i - 1) * LP;
      shapes.push(rect(`lp${i}`, x, 60, LP - 4, 120, `box ${tup ? '' : 'dim'}`));
      shapes.push(text(`lpt${i}`, x + (LP - 4) / 2, 125, `(0,${i})`, 'lbl xs mono', { 'text-anchor': 'middle' }));
    }
    let right = X0 + W;
    const pos = new Map<number, number>();
    [...st.tuples].sort((a, b) => a.lp - b.lp).forEach((tp) => {
      const w = scale(tp.size) * 1.6;
      right -= w;
      pos.set(tp.lp, right);
      const cls = tp.xmax !== 0 ? 'box dim' : 'box data';
      shapes.push(rect(`tp${tp.lp}`, right, 60, w - 2, 120, cls));
      shapes.push(text(`tpl${tp.lp}`, right + w / 2, 100, tp.label, 'lbl sm', { 'text-anchor': 'middle' }));
      shapes.push(text(`tpx${tp.lp}`, right + w / 2, 124, `xmin ${tp.xmin}`, 'lbl xs mono', { 'text-anchor': 'middle' }));
      shapes.push(text(`tpy${tp.lp}`, right + w / 2, 142, `xmax ${tp.xmax}`, `lbl xs mono ${tp.xmax ? 'bad' : 'dim'}`, { 'text-anchor': 'middle' }));
    });
    // ItemId → tuple pointers.
    st.tuples.forEach((tp) => {
      const from = X0 + HDR + (tp.lp - 1) * LP + (LP - 4) / 2;
      const to = (pos.get(tp.lp) ?? 0) + 20;
      shapes.push(line(`ptr${tp.lp}`, from, 60, to, 60, 'ptr', { 'stroke-width': 2 }));
      shapes.push(line(`ptrv${tp.lp}`, to, 60, to, 52, 'ptr'));
    });
    st.tuples.filter((tp) => tp.next).forEach((tp) => {
      const a = (pos.get(tp.lp) ?? 0) + 30;
      const b = (pos.get(tp.next as number) ?? 0) + 30;
      shapes.push(line(`ctid${tp.lp}`, a, 180, b, 180, 'ptr hl', { 'stroke-width': 3 }));
      shapes.push(text(`ctidl${tp.lp}`, (a + b) / 2, 200, 't_ctid → 新版本', 'lbl xs hl', { 'text-anchor': 'middle' }));
    });
    const lower = X0 + HDR + maxLp * LP;
    const upper = right;
    shapes.push(rect('free', lower, 60, Math.max(0, upper - lower), 120, 'free'));
    shapes.push(text('free-t', (lower + upper) / 2, 125, upper - lower > 60 ? '可用空間' : '', 'lbl sm dim', { 'text-anchor': 'middle' }));
    shapes.push(text('pl', lower, 44, 'pd_lower', 'lbl xs mono', { 'text-anchor': 'middle' }));
    shapes.push(text('pu', upper, 44, 'pd_upper', 'lbl xs mono', { 'text-anchor': upper > X0 + W - 30 ? 'end' : 'middle' }));
    return { shapes, line: st.line, note: st.note };
  });
}

export function pageViz(): HTMLElement {
  return createPlayer({ title: 'Heap 頁（8 KB）的內部結構（示意，非等比例）', width: 860, height: 220, pseudocode: PAGE_PSEUDO, frames: pageFrames() }).el;
}

// ------------------------------------------------------------------ Query pipeline

const Q_PSEUDO = ['Parser：SQL 文字 → raw parse tree', 'Analyzer：查 catalog，解析名稱與型別', 'Rewriter：展開 view / rule', 'Planner：列舉路徑、估成本、選最便宜的 plan', 'Executor：Volcano 模型，一列一列往上拉'];

const Q_STAGES: Array<{ title: string; body: string[]; note: string }> = [
  { title: 'SQL', body: ['SELECT ST_AsMVT(t, \'roads\') FROM (', '  SELECT ST_AsMVTGeom(ST_Transform(geom,3857), bbox3857) AS geom, class', '  FROM roads', '  WHERE geom && ST_Transform(bbox3857, 4326) AND minzoom <= 14', ') t;'], note: '本專案 tile function 內部的查詢（簡化）。' },
  { title: 'Parse tree', body: ['SelectStmt', '├─ targetList: FuncCall ST_AsMVT(ColumnRef t, \'roads\')', '└─ fromClause: RangeSubselect', '     └─ SelectStmt …  whereClause: BoolExpr AND', '          ├─ A_Expr && (geom, FuncCall …)', '          └─ A_Expr <= (minzoom, 14)'], note: 'gram.y（bison）只做語法：還不知道 roads 是什麼、&& 是哪個 operator。' },
  { title: 'Query tree', body: ['Query (CMD_SELECT)', '  rtable: [subquery t → roads (oid 16421)]', '  quals: OpExpr && (geometry, geometry) oid 3883', '         OpExpr <= (int4, int4)', '  targetList: st_asmvt(record, text) → bytea'], note: 'Analyzer 查系統目錄：<code>&&</code> 解析成 geometry 的 operator，函式解析成 PostGIS 的 C 函式。' },
  { title: 'Rewritten', body: ['（roads 是一般 table，沒有 view / rule 要展開）', '若查的是 view，會在這裡被替換成 view 的定義'], note: 'Rewriter 套用 rule system；views 就是用 rule 實作的。' },
  { title: 'Plan', body: ['Aggregate  (cost=1835.2..1835.3 rows=1)', '  ->  Index Scan using roads_geom_minzoom_idx on roads', '        (cost=0.41..1820.6 rows=2910)', '        Index Cond: ((geom && \'0103…\'::geometry) AND (minzoom <= 14))'], note: 'Planner 比較 Seq Scan、Index Scan、Bitmap Scan 的成本（<code>random_page_cost</code>、統計 histogram、選擇率）；這裡 GiST index 勝出。（數字為示意）' },
  { title: 'Execute', body: ['Aggregate.next()', '  └─ IndexScan.next() → GiST 找下一個 TID → 讀 heap → recheck', '     → 回傳一列給 Aggregate（ST_AsMVTGeom 在投影時計算）', '… 直到 IndexScan 回傳 NULL → ST_AsMVT 完成 bytea'], note: 'Executor 是 pull-based iterator（Volcano）：上層節點呼叫下層的 <code>ExecProcNode()</code> 一次取一列。' },
];

function queryFrames(): Frame[] {
  return Q_STAGES.map((s, i) => {
    const shapes: Shape[] = [];
    Q_STAGES.forEach((st, k) => {
      shapes.push(rect(`qs${k}`, 20 + k * 138, 16, 128, 40, `box ${k === i ? 'hl' : k < i ? 'ok' : ''}`, { rx: 6 }));
      shapes.push(text(`qst${k}`, 84 + k * 138, 41, st.title, 'lbl sm', { 'text-anchor': 'middle' }));
      if (k > 0) shapes.push(line(`qa${k}`, 20 + k * 138 - 10, 36, 20 + k * 138, 36, 'edge'));
    });
    shapes.push(rect('code-bg', 20, 72, 820, 160, 'plane'));
    s.body.forEach((ln, k) => shapes.push(text(`qb${i}-${k}`, 34, 98 + k * 24, ln, 'lbl sm mono')));
    return { shapes, line: Math.max(0, i - 1), note: s.note };
  });
}

export function queryViz(): HTMLElement {
  return createPlayer({ title: '查詢處理管線：Parse → Analyze → Rewrite → Plan → Execute', width: 860, height: 245, pseudocode: Q_PSEUDO, frames: queryFrames() }).el;
}

// ------------------------------------------------------------------ PostGIS two-phase filter

const TP_PSEUDO = [
  'ST_Intersects(geom, q):',
  '  -- 函式被 inline 成：geom && q AND _ST_Intersects(geom, q)',
  '  Filter（便宜）：GiST 找出 bbox && bbox(q) 的候選',
  '  Refine（昂貴）：對每個候選做精確幾何運算（GEOS）',
  '  回傳精確結果',
];

function twoPhaseFrames(seed: number): Frame[] {
  const r = rng(seed);
  const polys: Pt[][] = Array.from({ length: 18 }, () => {
    const cx = 40 + r() * 520;
    const cy = 30 + r() * 220;
    const s = 18 + r() * 30;
    const a = r() * Math.PI;
    // Thin slanted triangles make bbox false positives common, like real road segments.
    return [[cx + Math.cos(a) * s * 1.6, cy + Math.sin(a) * s * 1.6], [cx - Math.cos(a) * s * 1.6, cy - Math.sin(a) * s * 1.6], [cx + Math.sin(a) * s * 0.4, cy - Math.cos(a) * s * 0.4]] as Pt[];
  });
  const q: Pt[] = [[300, 50], [420, 150], [300, 250], [180, 150]];
  const qb = ringBox(q);
  const cand = polys.map((p, i) => ({ i, box: ringBox(p), hit: intersects(ringBox(p), qb) })).filter((c) => c.hit);
  const exact = new Map(cand.map((c) => [c.i, polygonsIntersect(polys[c.i] as Pt[], q)]));
  const draw = (stage: number, focus: number | null, checked: ReadonlySet<number>): Shape[] => {
    const s: Shape[] = [polygon('q', q, 'area2')];
    if (stage >= 1) s.push(rect('qb', qb.minX, qb.minY, qb.maxX - qb.minX, qb.maxY - qb.minY, 'qbox'));
    polys.forEach((p, i) => {
      const isCand = cand.some((c) => c.i === i);
      const ex = exact.get(i);
      const cls = stage === 0 ? '' : !isCand ? 'dim' : checked.has(i) ? (ex ? 'ok' : 'bad') : 'hl';
      if (stage >= 1 && isCand) {
        const b = ringBox(p);
        s.push(rect(`bb${i}`, b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY, `mbr ${focus === i ? 'hl' : ''}`));
      }
      s.push(polygon(`p${i}`, p, `feat ${cls}`));
    });
    const nOk = [...checked].filter((i) => exact.get(i)).length;
    s.push(text('c1', 600, 50, `全部：${polys.length}`, 'lbl'));
    if (stage >= 1) s.push(text('c2', 600, 80, `bbox 候選：${cand.length}`, 'lbl hl'));
    if (stage >= 2) s.push(text('c3', 600, 110, `精確相交：${nOk}`, 'lbl ok'));
    if (stage >= 2) s.push(text('c4', 600, 140, `false positive：${checked.size - nOk}`, 'lbl bad'));
    return s;
  };
  const frames: Frame[] = [{ shapes: draw(0, null, new Set()), line: 0, note: '要找出與菱形相交的所有幾何。對每一筆都做精確計算太貴（多邊形可能有上萬個頂點）。' }];
  frames.push({ shapes: draw(1, null, new Set()), line: 2, note: `第一階段 Filter：只比 bbox（4 個數字），用 GiST index 一次篩出 ${cand.length} 個候選；其餘 ${polys.length - cand.length} 筆連 heap 都不讀。` });
  const checked = new Set<number>();
  cand.forEach((c) => {
    checked.add(c.i);
    frames.push({ shapes: draw(2, c.i, new Set(checked)), line: 3, note: `第二階段 Refine：候選 #${c.i} 做精確相交 → ${exact.get(c.i) ? '<b>相交</b>' : 'bbox 重疊但幾何<b>不相交</b>（false positive，剔除）'}` });
  });
  frames.push({ shapes: draw(2, null, checked), line: 4, note: '完成。index 只保證「不漏」，正確性靠 refine；所以 GiST 對 geometry 的 Consistent 會回報 recheck。' });
  return frames;
}

export function twoPhaseViz(): HTMLElement {
  let seed = 8;
  const player = createPlayer({
    title: 'PostGIS 兩階段過濾：bbox Filter → 精確 Refine', width: 860, height: 280, pseudocode: TP_PSEUDO, frames: twoPhaseFrames(seed),
    tools: [selectTool('資料', [['8', '資料 A'], ['17', '資料 B'], ['33', '資料 C']], (v) => { seed = Number(v); player.setProgram({ pseudocode: TP_PSEUDO, frames: twoPhaseFrames(seed) }); }, '8')],
  });
  return player.el;
}
