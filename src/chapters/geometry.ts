import { prose } from '../core/dom';
import { clipViz, de9imViz, dpViz, polylabelViz, rayViz } from '../viz/geomViz';
import type { Chapter } from './types';

const PART = '第四篇　幾何演算法';

export const geometryChapters: Chapter[] = [
  {
    id: 'pip',
    part: PART,
    title: '14. 射線法與 DE-9IM',
    summary: '點在多邊形內判斷；空間關係的 3×3 矩陣',
    render: () => [
      prose(`
<p class="lead">「點在不在多邊形裡」是最基本的空間謂詞，也是 <code>ST_Contains</code>、<code>ST_Intersects</code> 的快速路徑。最常用的是<b>射線法</b>（crossing number）：從點往右射一條水平線，數它穿過多邊形邊界幾次，<b>奇數次在內、偶數次在外</b>。</p>
<h2>邊界情況：射線剛好穿過頂點</h2>
<p>判斷式 <code>(a.y &gt; p.y) != (b.y &gt; p.y)</code> 採<b>半開區間</b>：每個頂點只歸屬到「上方」那一側。射線剛好擦過頂點時，相鄰兩條邊只會有一條被計數；水平邊兩端 y 相同，永遠不計數。這樣不需要任何特例處理。</p>`),
      rayViz(),
      prose(`
<h2>複雜度與加速</h2>
<p>單次 O(n)（n = 頂點數）。對同一個多邊形測試大量點時（例如「每個 POI 在哪個村里」），GEOS 會建立 <b>Prepared Geometry</b>：把邊依 y 範圍建成區間樹，每次只檢查與射線同高度的邊，降到約 O(log n)。PostGIS 會在同一個查詢中自動快取 prepared 版本。</p>
<h2>DE-9IM：所有空間關係的統一模型</h2>
<p>點在面內只是特例。一般的兩個幾何 A、B，各自分成<b>內部 I、邊界 B、外部 E</b>，兩兩相交得到 3×3 矩陣，每格記錄交集的維度（F 空、0 點、1 線、2 面）。<code>ST_Relate(A, B)</code> 回傳的就是這 9 個字元。</p>`),
      de9imViz(),
      prose(`
<h2>常見述詞的樣式</h2>
<table>
<thead><tr><th>述詞</th><th>DE-9IM 樣式</th><th>白話</th></tr></thead>
<tbody>
<tr><td><code>ST_Intersects</code></td><td>非 <code>FF*FF****</code></td><td>有任何共同點</td></tr>
<tr><td><code>ST_Disjoint</code></td><td><code>FF*FF****</code></td><td>完全不碰</td></tr>
<tr><td><code>ST_Contains(A,B)</code></td><td><code>T*****FF*</code></td><td>B 不碰 A 的外部，且內部有交集</td></tr>
<tr><td><code>ST_Within(A,B)</code></td><td><code>T*F**F***</code></td><td>Contains 反過來</td></tr>
<tr><td><code>ST_Touches</code></td><td><code>FT*******</code> 等</td><td>只碰邊界，內部不相交</td></tr>
<tr><td><code>ST_Overlaps</code>（面）</td><td><code>T*T***T**</code></td><td>部分重疊，誰也不包含誰</td></tr>
</tbody></table>
<p>GEOS 計算完整矩陣需要建立兩個幾何的拓樸圖（所有交點、邊的分段與標記），很昂貴；所以各述詞都有短路版本，例如 Intersects 只要找到一個交點就回 true。</p>
<div class="callout project"><b>本專案對照</b>：<code>01_post_import.sql</code> 判斷相鄰行政區（共用邊界）時，概念上就是 <code>ST_Touches</code>／<code>ST_Relate</code> 的應用，再以 <code>ST_Intersection(共用邊, land)</code> 只留下陸上的部分（村里 7,764 個有線，獨立島嶼無線）。</div>`),
    ],
  },
  {
    id: 'simplify',
    part: PART,
    title: '15. Douglas–Peucker 線簡化',
    summary: 'ST_Simplify：在容許誤差內丟掉多餘頂點',
    render: () => [
      prose(`
<p class="lead">低 zoom 時，一條海岸線的上萬個頂點擠在幾個像素裡，全部傳給前端只是浪費。<b>Douglas–Peucker</b>（1973）在給定容許值 ε 下，保留「形狀關鍵」的頂點，丟掉其餘：</p>
<ol>
<li>連接首尾兩點成弦。</li>
<li>找中間離弦最遠的點，距離 d。</li>
<li>d &gt; ε：保留該點，以它為界拆成兩段，各自遞迴。d ≤ ε：中間的點全部丟掉。</li>
</ol>
<p>拖動 ε 觀察：容許值越大，保留的點越少；黃色帶狀區是「弦 ± ε」，只要所有點都落在帶內，這段就能以直線取代。</p>`),
      dpViz(),
      prose(`
<h2>複雜度</h2>
<p>平均 O(n log n)，最壞 O(n²)（每次都只切掉一個點）。有 O(n log n) 最壞情況的變體（Hershberger &amp; Snoeyink，以凸包加速找最遠點）。</p>
<h2>拓樸問題與 PostGIS 的選擇</h2>
<table><tbody>
<tr><td><code>ST_Simplify</code></td><td>純 Douglas–Peucker，快；但每條線各自簡化，可能產生自相交或讓相鄰多邊形之間出現縫隙／重疊。多邊形簡化到太小時會直接回傳 NULL（可設 <code>preserveCollapsed</code>）</td></tr>
<tr><td><code>ST_SimplifyPreserveTopology</code></td><td>GEOS 實作，簡化後檢查並避免自相交，保證結果仍是有效幾何；較慢</td></tr>
<tr><td><code>ST_SimplifyVW</code></td><td>Visvalingam–Whyatt：反覆刪除「三角形面積」最小的頂點，外觀通常更自然</td></tr>
<tr><td><code>ST_CoverageSimplify</code></td><td>PostGIS 3.4+：一組相鄰多邊形一起簡化，共用邊只簡化一次，不產生縫隙</td></tr>
</tbody></table>
<h2>ε 要設多少？</h2>
<p>以「一個像素在地面上多寬」為基準。EPSG:3857 中 zoom z 的像素寬（512 px 圖磚）約 <code>40075016 / (512 · 2^z)</code> 公尺；z8 約 306 m。在 EPSG:4326 裡則要換算成度（且隨緯度變化）。MVT 量化本身就會把小於 1/4096 圖磚的細節併掉，所以簡化到約 1 個圖磚單位以下沒有意義。</p>
<div class="callout project"><b>本專案對照</b>：<code>01_post_import.sql</code> 建 <code>*_z8</code>／<code>*_z11</code> 綜合表時用 <code>ST_SimplifyPreserveTopology</code> 簡化 landuse 與行政界；<code>02_tile_functions.sql</code> 在低 zoom 對縣市界即時 <code>ST_Simplify</code>。這是 z10 合併圖磚從 827 KB 降到 315 KB 的主要手段之一。</div>`),
    ],
  },
  {
    id: 'polylabel',
    part: PART,
    title: '16. Polylabel／最大內切圓',
    summary: '標註點放哪裡：格網細分 + 上界剪枝',
    render: () => [
      prose(`
<p class="lead">多邊形的標籤該放在哪裡？<b>重心</b>可能落在外面（U 形、月牙形）；<code>ST_PointOnSurface</code> 保證在內部，但常貼著邊。最好的位置是<b>離邊界最遠的內部點</b> — 也就是最大內切圓（pole of inaccessibility）的圓心。</p>
<h2>演算法（Mapbox polylabel；GEOS MaximumInscribedCircle 同一思路）</h2>
<ol>
<li>用正方形格子蓋住外框。每格算格心到邊界的<b>帶號距離</b> d（內正外負）。</li>
<li>這格內任何點的距離都不可能超過 <code>d + h·√2</code>（h = 半格寬，√2·h 是格心到角落的距離）→ 這就是<b>上界</b>。</li>
<li>把格子放進以上界排序的 max-heap。每次取上界最大者：若 d 比目前最佳更好就更新；若上界 − 最佳 ≤ precision，這格不可能更好，剪枝；否則切成 4 格放回。</li>
</ol>
<p>這是典型的 <b>branch and bound</b>：上界讓大部分區域很早就被剪掉，只有靠近答案的地方會被細分。</p>`),
      polylabelViz(),
      prose(`
<h2>複雜度</h2>
<p>每格的距離計算是 O(n)（n = 邊數），格子數取決於 precision 與形狀；實務上對縣市級多邊形是毫秒級。GEOS 的版本另外用邊的空間索引加速距離計算。</p>
<div class="callout project"><b>本專案對照</b>：澎湖、連江等多島縣市原本在每個島都出現一次標註。<code>01_post_import.sql</code> 建 <code>boundary_labels</code>：每個縣市／鄉鎮只取最大島，以 <code>ST_MaximumInscribedCircle</code> 的圓心當標註點，<code>tile_boundaries</code> 在 <code>boundaries</code> 層輸出這個 Point，前端以 <code>geometry-type == Point</code> 篩選。</div>`),
    ],
  },
  {
    id: 'clip',
    part: PART,
    title: '17. 多邊形裁切',
    summary: 'Sutherland–Hodgman：把幾何裁到圖磚 + buffer',
    render: () => [
      prose(`
<p class="lead">一張圖磚只需要範圍內的幾何。一條橫跨全台的國道若整條塞進每張圖磚，圖磚會大得離譜；所以 <code>ST_AsMVTGeom</code> 會把幾何<b>裁切</b>到「圖磚範圍 + buffer」。</p>
<h2>Sutherland–Hodgman（1974）</h2>
<p>對凸的裁切框（矩形正是），依序用框的每一條邊去裁多邊形。每一輪掃過多邊形的每條邊 (prev → cur)，依兩端點在裁切邊的內外決定輸出：</p>
<table><tbody>
<tr><td>內 → 內</td><td>輸出 cur</td></tr>
<tr><td>外 → 內</td><td>輸出交點、cur</td></tr>
<tr><td>內 → 外</td><td>輸出交點</td></tr>
<tr><td>外 → 外</td><td>不輸出</td></tr>
</tbody></table>
<p>四輪後就是裁切結果。每輪 O(n)，總共 O(n)。</p>`),
      clipViz(),
      prose(`
<h2>為什麼需要 buffer</h2>
<ul>
<li><b>線寬與符號</b>：一條 6 px 寬的道路若剛好沿著圖磚邊緣，裁在邊上會只畫出一半；多留 buffer，相鄰兩張圖磚各自畫出完整的線，接縫看不出來。</li>
<li><b>裁切產生的假邊</b>：多邊形在裁切邊上會多出沿著圖磚邊界的邊。若外框（stroke）恰好畫在這條假邊上就會出現格線；把假邊推到 buffer 區（畫面外）就看不到了。</li>
</ul>
<h2>Sutherland–Hodgman 的限制</h2>
<p>凹多邊形被裁成兩塊分離的部分時，SH 會用沿著裁切邊的「零寬度橋」把它們連成一個環 — 繪圖時看不出來，但幾何上不是有效的 MultiPolygon。所以 PostGIS 實際使用 GEOS 的 <code>RectangleIntersection</code>（或 <code>ST_ClipByBox2D</code> 的快速路徑），能正確產生多個部分；也可選擇 Wagyu（Mapbox 的 Vatti 類演算法）同時保證多邊形有效。</p>
<div class="callout project"><b>本專案對照</b>：tile function 以 <code>ST_TileEnvelope(z,x,y, margin => 64.0/4096)</code> 查詢，並以 <code>ST_AsMVTGeom(…, 4096, 64, true)</code> 輸出 — extent 4096、buffer 64、clip 開啟；查詢框與裁切框都外擴 64/4096 圖磚，彼此一致。</div>`),
    ],
  },
];
