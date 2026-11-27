import { prose } from '../core/dom';
import { pageViz, processViz, queryViz, tileRequestViz, twoPhaseViz } from '../viz/archViz';
import type { Chapter } from './types';

const PART = '第一篇　架構';

export const archChapters: Chapter[] = [
  {
    id: 'overview',
    part: PART,
    title: '1. 全景：從 OSM 到瀏覽器',
    summary: '三個元件各自負責什麼、一張圖磚怎麼產生',
    render: () => [
      prose(`
<p class="lead">這個網站以本專案（台灣 OSM 向量圖磚）為例，拆解 <b>PostgreSQL</b>、<b>PostGIS</b>、<b>Martin</b> 三層的內部架構，以及它們底下真正在跑的演算法。每個演算法都附虛擬碼與可逐步播放的動畫；動畫跑的是網站內建、經過單元測試的實作，不是預錄影片。</p>
<h2>三層分工</h2>
<table>
<thead><tr><th>層</th><th>角色</th><th>關鍵內部機制</th><th>本專案</th></tr></thead>
<tbody>
<tr><td><b>PostgreSQL 17</b></td><td>通用關聯式資料庫：儲存、交易、查詢最佳化</td><td>8 KB heap 頁、MVCC、WAL、shared_buffers、cost-based planner、B-Tree／GiST index 框架</td><td>全台 OSM 資料約 0.9 GB</td></tr>
<tr><td><b>PostGIS 3.6</b></td><td>以 extension 擴充型別、函式、operator、index 支援</td><td><code>geometry</code> 序列化、R-Tree over GiST、兩階段過濾、GEOS 幾何運算、<code>ST_AsMVT</code></td><td>全部表 EPSG:4326，<code>GiST (geom, minzoom)</code></td></tr>
<tr><td><b>Martin 1.16</b></td><td>無狀態的圖磚伺服器（Rust）</td><td>actix-web/tokio、連線池、source catalog、tile cache、layer 串接</td><td>9 個 function source</td></tr>
</tbody></table>
<pre class="diagram">OSM PBF ──osm2pgsql (flex Lua)──▶ PostGIS（EPSG:4326）
                                   │ 01 綜合表 / 05 陸地 / 02 tile functions
                                   ▼
                 Martin ──SELECT tile_xxx(z,x,y)──▶ bytea（MVT, EPSG:3857）
                                   │ HTTP + gzip
                                   ▼
                  MapLibre GL JS（Web Worker 解碼、WebGL 繪製）</pre>
<h2>一張圖磚的旅程</h2>
<p>按 ▶ 播放，或用 ← → 鍵逐步看。切換「快取命中」可以比較兩條路徑的差異。</p>`),
      tileRequestViz(),
      prose(`
<h2>這張圖上用到的演算法</h2>
<ul>
<li>z/x/y 換算與 <code>ST_TileEnvelope</code> → <a href="#/mercator">Web Mercator 與圖磚金字塔</a></li>
<li>planner 選 index scan → <a href="#/query">查詢處理</a>、<a href="#/joins">Join 演算法</a></li>
<li>GiST 篩候選 → <a href="#/gist">GiST 框架</a>、<a href="#/rtree">R-Tree</a></li>
<li>讀 heap 頁 → <a href="#/clock">Clock-sweep</a>、<a href="#/mvcc">MVCC 可見性</a></li>
<li><code>ST_AsMVTGeom</code> → <a href="#/clip">裁切</a>、<a href="#/mvt">MVT 編碼</a></li>
<li>低 zoom 綜合表 → <a href="#/simplify">Douglas–Peucker</a>；行政區標註點 → <a href="#/polylabel">最大內切圓</a></li>
</ul>
<div class="callout"><b>閱讀建議</b>：第一篇講架構（先看全貌），第二到第五篇是演算法，可以跳著讀。每章最後的「本專案對照」說明這個機制出現在 repo 的哪裡。</div>`),
    ],
  },
  {
    id: 'postgres',
    part: PART,
    title: '2. PostgreSQL：process、記憶體與儲存',
    summary: 'postmaster/backend、shared_buffers、8 KB 頁、TOAST',
    render: () => [
      prose(`
<h2>Process 架構</h2>
<p>PostgreSQL 採 <b>process-per-connection</b>：postmaster 監聽連線，每來一個 client 就 <code>fork()</code> 一個 backend。backend 之間不共用位址空間，只透過 <b>shared memory</b>（shared_buffers、WAL buffers、lock table、clog…）協作。好處是一個 backend 崩潰不會污染其他人的記憶體；代價是連線很貴，所以 Martin 這類服務一定用連線池。</p>`),
      processViz(),
      prose(`
<h3>記憶體參數</h3>
<table>
<thead><tr><th>參數</th><th>範圍</th><th>用途</th></tr></thead>
<tbody>
<tr><td><code>shared_buffers</code></td><td>全域共用</td><td>頁快取；替換策略見 <a href="#/clock">Clock-sweep</a>。PostgreSQL 同時依賴 OS page cache（double buffering），所以通常只設 RAM 的 25% 左右</td></tr>
<tr><td><code>wal_buffers</code></td><td>全域共用</td><td>WAL 紀錄先寫這裡，commit 時 flush</td></tr>
<tr><td><code>work_mem</code></td><td>每個 sort／hash 節點</td><td>超過就落地成暫存檔（external sort、batch hash join）。一個查詢可能同時用好幾份</td></tr>
<tr><td><code>maintenance_work_mem</code></td><td>每個維護操作</td><td><code>CREATE INDEX</code>、VACUUM。Windows 版上限 2 GB − 1 kB</td></tr>
</tbody></table>
<h2>儲存：一切都是 8 KB 的頁</h2>
<p>每個 table（heap）與 index 都是一串 8 KB 頁組成的檔案（每 1 GB 切一個 segment）。heap 頁採 <b>slotted page</b> 設計：開頭是 24 bytes 的 PageHeader，接著是往後長的 <code>ItemId</code>（line pointer，每個 4 bytes），tuple 從頁尾往前長，中間是可用空間。</p>`),
      pageViz(),
      prose(`
<h3>為什麼要 ItemId 這一層間接？</h3>
<p>index 存的是 <b>TID = (頁號, ItemId 序號)</b>，不是 tuple 在頁內的位元組位移。這樣 VACUUM 可以在頁內搬動 tuple 重整空間，而不必更新任何 index。也因此 ItemId 本身不能隨便刪，只能標記成 unused 後再利用。</p>
<h3>Tuple header（23 bytes）</h3>
<table>
<thead><tr><th>欄位</th><th>意義</th></tr></thead>
<tbody>
<tr><td><code>t_xmin</code></td><td>插入此版本的交易 id</td></tr>
<tr><td><code>t_xmax</code></td><td>刪除／更新此版本的交易 id（0 = 尚未）</td></tr>
<tr><td><code>t_cid</code></td><td>交易內的命令序號</td></tr>
<tr><td><code>t_ctid</code></td><td>指向較新版本的 TID（UPDATE 鏈）</td></tr>
<tr><td><code>t_infomask</code></td><td>hint bits（例如「xmin 已確認 commit」，省去查 clog）、是否有 NULL bitmap…</td></tr>
</tbody></table>
<p>xmin/xmax 是 <a href="#/mvcc">MVCC 可見性判斷</a>的全部依據。</p>
<h3>TOAST</h3>
<p>一列不能跨頁。當 tuple 超過約 2 KB（<code>TOAST_TUPLE_THRESHOLD</code>），可變長度欄位會先壓縮（pglz 或 lz4），還太大就切成約 2 KB 的 chunk，存進該表專屬的 TOAST table，原 tuple 只留 18 bytes 的指標。大型多邊形（例如縣市界、<code>land</code> 的陸地塊）幾乎都會被 TOAST，讀取時要多做 detoast；這也是本專案 <code>05_land.sql</code> 用 <code>ST_Subdivide</code> 把陸地切成小塊的原因之一：小塊不必 TOAST，GiST 的 bbox 也更緊。</p>
<div class="callout project"><b>本專案對照</b>：<code>roads</code>、<code>buildings</code> 等表由 osm2pgsql 建立；匯入後跑 <code>ANALYZE</code> 讓 planner 有正確統計；<code>01_post_import.sql</code> 用一般 table（而非 materialized view）做 <code>*_z8</code>／<code>*_z11</code> 綜合表，因為 osm2pgsql 重匯時 <code>DROP TABLE</code> 會被相依的 view 擋住。</div>`),
    ],
  },
  {
    id: 'query',
    part: PART,
    title: '3. 查詢處理：從 SQL 到結果',
    summary: 'Parser → Analyzer → Rewriter → Planner → Executor、成本模型',
    render: () => [
      prose(`
<p>一句 SQL 在 backend 內會經過五個階段。下面用本專案 tile function 的查詢（簡化）逐步展示每個階段的中間表示。</p>`),
      queryViz(),
      prose(`
<h2>Planner：cost-based optimizer</h2>
<p>Planner 為每個 table 產生所有可行的<b>存取路徑</b>（Seq Scan、Index Scan、Index Only Scan、Bitmap Heap Scan），再為 join 產生所有可行的<b>順序與方法</b>（<a href="#/joins">Nested Loop、Hash、Merge</a>），用成本模型估每個 plan 的代價，取最便宜的。</p>
<h3>成本模型</h3>
<pre class="code">cost = seq_page_cost    × 循序讀的頁數      (預設 1.0)
     + random_page_cost × 隨機讀的頁數      (預設 4.0；SSD 常調成 1.1)
     + cpu_tuple_cost   × 處理的列數        (0.01)
     + cpu_index_tuple_cost × index 項目數  (0.005)
     + cpu_operator_cost × 運算子呼叫次數   (0.0025)</pre>
<p>「要讀幾頁、幾列」來自 <code>pg_statistic</code>（ANALYZE 抽樣產生）：每欄的 most-common-values、histogram、null 比例、相關性。PostGIS 為 geometry 欄另外收集<b>空間 histogram</b>（2D／ND 格網），讓 <code>&&</code> 的選擇率估計有依據；這就是為何重匯後沒有 ANALYZE，planner 可能誤選 Seq Scan。</p>
<h3>Join 順序搜尋</h3>
<p>N 個表的 join 順序有 N! 種。PostgreSQL 用<b>動態規劃</b>（System R 風格）由下而上：先算所有單表的最佳路徑，再算所有兩表組合、三表組合…，每個子集只保留最便宜（及有用排序）的路徑。表數超過 <code>geqo_threshold</code>（預設 12）改用<b>遺傳演算法</b> GEQO，以免指數爆炸。</p>
<h2>Executor：Volcano iterator</h2>
<p>Plan 是一棵節點樹，每個節點實作 <code>ExecProcNode()</code>：被呼叫時回傳下一列（或 NULL 表示結束）。上層一次向下層「拉」一列，所以 <code>LIMIT 10</code> 可以在拿到 10 列後立刻停止整棵樹 — <a href="#/knn">KNN</a> 查詢能提早結束就是靠這個特性。</p>
<div class="callout project"><b>本專案對照</b>：Martin 呼叫的是 SQL function（<code>martin/02_tile_functions.sql</code>）。function 內每個 <code>z</code> 區間走不同的表（<code>roads_z8</code>、<code>roads_z11</code>、<code>roads</code>），讓 planner 面對的資料量隨 zoom 下降；<code>04_benchmark.sql</code> 就是用來量這些 plan 的實際時間與圖磚大小。</div>`),
    ],
  },
  {
    id: 'postgis',
    part: PART,
    title: '4. PostGIS：空間型別與運算',
    summary: 'geometry 序列化、SRID、GEOS/PROJ、兩階段過濾、ST_AsMVT',
    render: () => [
      prose(`
<h2>PostGIS 怎麼「長在」PostgreSQL 裡</h2>
<p>PostgreSQL 的 extension 機制允許外部 C 函式庫註冊<b>新型別、函式、operator、operator class</b>。PostGIS 正是用這套機制：</p>
<ul>
<li><b>型別</b>：<code>geometry</code>、<code>geography</code>、<code>box2d</code>、<code>raster</code>…（varlena，可 TOAST）</li>
<li><b>Operator</b>：<code>&&</code>（bbox 相交）、<code>@</code>／<code>~</code>（包含）、<code>&lt;-&gt;</code>（距離，KNN 用）</li>
<li><b>Operator class</b>：<code>gist_geometry_ops_2d</code> 告訴 <a href="#/gist">GiST 框架</a> 如何對 geometry 做 Consistent／Union／Penalty／PickSplit</li>
<li><b>Selectivity 函式</b>：讓 planner 估 <code>&&</code> 會篩出多少列</li>
<li><b>Support function</b>：把 <code>ST_Intersects(a,b)</code> 自動展開成 <code>a && b AND _ST_Intersects(a,b)</code>，index 才用得上</li>
</ul>
<h3>內部函式庫</h3>
<table>
<thead><tr><th>函式庫</th><th>負責</th></tr></thead>
<tbody>
<tr><td><b>liblwgeom</b>（PostGIS 自有）</td><td>幾何資料結構、序列化、bbox、簡化（<a href="#/simplify">Douglas–Peucker</a>）、MVT 編碼、裁切</td></tr>
<tr><td><b>GEOS</b>（C++，JTS 的移植）</td><td>精確拓樸運算：Intersects／Contains（<a href="#/pip">DE-9IM</a>）、Union、Buffer、<a href="#/polylabel">MaximumInscribedCircle</a></td></tr>
<tr><td><b>PROJ</b></td><td>坐標轉換 <code>ST_Transform</code>（EPSG:4326 → EPSG:3857 等）</td></tr>
</tbody></table>
<h2>geometry 的序列化（GSERIALIZED）</h2>
<pre class="code">┌ varlena header (4 B) ┬ SRID (3 B) ┬ flags (1 B) ┐
├ [bbox：float4 × 4，非點時快取] ─────────────────┤
└ type, npoints, 座標 double × 2 … ───────────────┘</pre>
<ul>
<li><b>SRID</b> 直接存在每個值裡，所以 <code>ST_Transform(geom, 3857)</code> 知道來源坐標系；兩個 SRID 不同的幾何做運算會直接報錯。</li>
<li><b>bbox 快取</b>：非點的幾何會在標頭存一個 float4 bbox（往外取整，保證包得住），<code>&&</code> 只讀標頭就能判斷，不必解析座標，大型幾何甚至不必 detoast 全部。</li>
<li>GiST 的 key 也是 float4 的 <code>BOX2DF</code>（16 bytes），比 double 省一半空間，代價是 bbox 稍大 → 只會多出 false positive，不會漏。</li>
</ul>
<h2>兩階段過濾：Filter → Refine</h2>
<p>空間查詢的核心套路：先用便宜的 bbox 比較（index）篩掉大部分，再對剩下的候選做昂貴的精確運算。</p>`),
      twoPhaseViz(),
      prose(`
<h2>ST_AsMVTGeom / ST_AsMVT 管線</h2>
<ol>
<li><code>ST_Transform(geom, 3857)</code>：EPSG:4326 → EPSG:3857（PROJ）。</li>
<li>依 tile envelope 做仿射變換到圖磚座標（0..4096，y 軸向下），四捨五入成整數 → <a href="#/mvt">量化</a>。</li>
<li>以 extent + buffer 為框<a href="#/clip">裁切</a>（<code>clip_geom</code>）。</li>
<li>移除重複點、退化幾何（例如被量化成一點的小多邊形），修正多邊形方向。</li>
<li><code>ST_AsMVT</code> 是 aggregate：逐列收集幾何與屬性，建立 key/value 字典，最後輸出 protobuf <code>bytea</code>。</li>
</ol>
<div class="callout project"><b>本專案對照</b>：儲存一律 EPSG:4326，只在 tile function 輸出時 <code>ST_Transform(geom, 3857)</code>；查詢框反向 <code>ST_Transform(ST_TileEnvelope(z,x,y, margin => 64.0/4096), 4326)</code>，讓 GiST 在 4326 的 index 上直接比較。<code>minzoom</code> 是 generated column，與 geom 組成複合 GiST index（需要 <code>btree_gist</code> extension 才能把整數放進 GiST）。</div>`),
    ],
  },
  {
    id: 'martin',
    part: PART,
    title: '5. Martin：圖磚伺服器',
    summary: 'Rust/actix、source catalog、function source、快取、layer 串接',
    render: () => [
      prose(`
<h2>定位</h2>
<p>Martin 本身幾乎不做幾何運算：它把 HTTP 請求轉成 SQL，把 PostGIS 產生的 MVT 位元組回給前端。所有「重活」都在資料庫裡；Martin 的價值在於<b>高併發 I/O、連線管理、快取</b>與 TileJSON 等周邊協定。</p>
<h2>內部組成</h2>
<table>
<thead><tr><th>元件</th><th>實作</th><th>說明</th></tr></thead>
<tbody>
<tr><td>HTTP 伺服器</td><td>actix-web on tokio</td><td>非同步 I/O：一個請求在等資料庫時不佔執行緒，少量 worker 就能撐大量並行請求</td></tr>
<tr><td>連線池</td><td>deadpool-postgres + tokio-postgres</td><td>預先建立並重複使用連線，避開 PostgreSQL fork backend 的成本；<code>pool_size</code> 決定同時查詢上限</td></tr>
<tr><td>Source catalog</td><td>啟動時掃描</td><td>查 <code>pg_catalog</code> 找出 geometry 欄位的 table 與符合簽名的 function；<b>只在啟動時讀</b>，新增 source 必須重啟</td></tr>
<tr><td>Tile cache</td><td>moka</td><td>記憶體快取（以 source/z/x/y 為鍵）；moka 是 Caffeine 的 Rust 版本，用 TinyLFU 決定要不要收、LRU 決定淘汰誰</td></tr>
<tr><td>壓縮</td><td>gzip / brotli</td><td>依 <code>Accept-Encoding</code> 協商</td></tr>
</tbody></table>
<h2>兩種 PostgreSQL source</h2>
<h3>Table source</h3>
<p>Martin 自動產生 SQL：<code>SELECT ST_AsMVT(...) FROM (SELECT ST_AsMVTGeom(ST_Transform(geom, 3857), ST_TileEnvelope(z,x,y), ...) FROM t WHERE geom && ...)</code>。方便，但無法依 zoom 換表、過濾或簡化。</p>
<h3>Function source（本專案採用）</h3>
<pre class="code">CREATE FUNCTION tile_roads(z integer, x integer, y integer)
RETURNS bytea AS $$ … $$ LANGUAGE sql STABLE PARALLEL SAFE;</pre>
<p>函式自己決定一切：哪個 zoom 用哪張綜合表、輸出哪些屬性、怎麼簡化。Martin 只負責呼叫。函式的 <code>COMMENT</code> 會被當成 TileJSON 解析（必須是含 <code>vector_layers</code> 的合法 JSON，否則啟動失敗），這是本專案踩過的坑。</p>
<h2>合併 source：為什麼可以直接串接位元組</h2>
<p>MVT 的頂層是 protobuf <code>message Tile { repeated Layer layers = 3; }</code>。protobuf 的 repeated 欄位在線路格式上就是一個接一個的 (tag, length, bytes)；把兩個 Tile 的位元組接起來，解碼結果剛好是兩者 layers 的聯集。所以 <code>/land,roads,pois/14/x/y</code> 只要並行查三個 function，再把三段 <code>bytea</code> 首尾相接，不需要解碼重編。反過來說：<b>清單中任一 source 不存在，整個請求就 404</b>。</p>
<div class="callout project"><b>本專案對照</b>：<code>martin/config.yaml</code> 定義 9 個 function source；Martin 以常駐服務提供圖磚，快取只在記憶體，所以改了 tile function 或資料後要重啟服務清快取。CDN 與瀏覽器的 HTTP cache 是 Martin 前面的另外兩層快取。</div>`),
    ],
  },
];
