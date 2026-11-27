import { prose } from '../core/dom';
import { mvtViz, tileViz } from '../viz/tileViz';
import type { Chapter } from './types';

const PART = '第五篇　向量圖磚';

export const tileChapters: Chapter[] = [
  {
    id: 'mercator',
    part: PART,
    title: '18. Web Mercator 與圖磚金字塔',
    summary: 'EPSG:4326 → EPSG:3857、z/x/y、quadkey、ST_TileEnvelope',
    render: () => [
      prose(`
<p class="lead">網路地圖把地球投影成一個<b>正方形</b>，再遞迴切成四塊：zoom 0 一張圖磚、zoom 1 四張、zoom z 有 4<sup>z</sup> 張。這個正方形世界就是 <b>Web Mercator（EPSG:3857）</b>。</p>
<h2>投影公式（EPSG:4326 → EPSG:3857）</h2>
<pre class="code">x = R · λ
y = R · ln(tan(π/4 + φ/2))        R = 6,378,137 m，λ、φ 為弧度</pre>
<ul>
<li>x 與經度成正比 → 經線等距。</li>
<li>y 隨緯度加速增長，在 ±90° 趨近無限大。把 y 截在 ±πR 讓世界成為正方形，對應緯度 <b>±85.0511°</b>（= atan(sinh π)）。</li>
<li><b>保角</b>（局部形狀正確，所以街道交角不會變形），但<b>不保面積</b>：格陵蘭看起來和非洲一樣大；台灣緯度 25° 的比例尺因子約 1.10。</li>
<li>「Web」Mercator 把橢球體座標直接當球體套公式，嚴格說不是保角投影，誤差約 0.7%，但換來計算簡單。</li>
</ul>
<h2>圖磚編號</h2>
<pre class="code">n  = 2^z
tx = ⌊(x + πR) / 2πR · n⌋
ty = ⌊(πR − y) / 2πR · n⌋     ← XYZ / Google 慣例：y 從北往南數（TMS 則相反）</pre>
<p><b>quadkey</b> 把 (z, x, y) 寫成 z 位數的四進位字串，每一位是該層選了哪個象限；字首相同 = 空間上包含，適合做為快取或分片的鍵。</p>
<p>下面的動畫從 z0 一路「鑽」到 z14：每一級把目前的圖磚切四份，亮框是下一級要進去的那一塊。觀察 z0–z2 時緯線間距越往北越寬。</p>`),
      tileViz(),
      prose(`
<h2>ST_TileEnvelope</h2>
<pre class="code">ST_TileEnvelope(z, x, y [, bounds, margin])  → EPSG:3857 的 polygon
s = 2πR / 2^z
[−πR + x·s,  πR − (y+1)·s,  −πR + (x+1)·s,  πR − y·s]  再各邊外擴 margin·s</pre>
<h2>為什麼儲存用 4326、輸出才轉 3857</h2>
<ul>
<li>4326 是資料的原始坐標系（OSM、GPS），精確且通用；3857 只是一種顯示用的投影。</li>
<li>在 3857 量面積、距離是錯的（隨緯度膨脹）。</li>
<li>代價是每次輸出都要 <code>ST_Transform</code>，以及查詢框要反向轉回 4326 才能用到 index。</li>
</ul>
<div class="callout project"><b>本專案對照</b>：全域規則「儲存用 EPSG:4326，渲染用 EPSG:3857」。tile function 的查詢框是 <code>ST_Transform(ST_TileEnvelope(z,x,y, margin => 64.0/4096), 4326)</code>，輸出是 <code>ST_AsMVTGeom(ST_Transform(geom, 3857), …)</code>。Martin maxzoom 14，z15 以上由 MapLibre 拿 z14 的圖磚放大（overzoom）— 向量資料放大不會糊，只是不會出現更細的資料。</div>`),
    ],
  },
  {
    id: 'mvt',
    part: PART,
    title: '19. MVT 編碼',
    summary: '量化、Command integer、zigzag、delta、varint、屬性字典',
    render: () => [
      prose(`
<p class="lead"><b>Mapbox Vector Tile（MVT）</b>是 protobuf 格式：一張圖磚有多個 layer，每個 layer 有多個 feature，每個 feature 有幾何、型別與屬性。它小的秘密在於四層壓縮技巧：<b>量化 → delta → zigzag → varint</b>。</p>
<h2>結構</h2>
<pre class="code">Tile    { repeated Layer layers = 3; }
Layer   { name, extent = 4096, repeated Feature features,
          repeated string keys, repeated Value values }      ← 屬性字典
Feature { id, GeomType type, repeated uint32 tags [packed],   ← (key 索引, value 索引) 配對
          repeated uint32 geometry [packed] }</pre>
<h2>1. 量化</h2>
<p>圖磚內座標不是經緯度，而是 0..extent（預設 4096）的<b>整數</b>，原點在左上角、y 向下。4096 格對 512 px 的圖磚是 1/8 px 精度，肉眼看不出差別，卻讓每個座標可以用很小的整數表示。</p>
<h2>2. Command integer</h2>
<p>幾何是一串指令：<code>MoveTo(1)</code>、<code>LineTo(2)</code>、<code>ClosePath(7)</code>。每個指令整數 = <code>(id &amp; 0x7) | (count &lt;&lt; 3)</code>，後面接 count 組參數。</p>
<h2>3. Delta + zigzag</h2>
<p>參數不是絕對座標，而是相對<b>游標</b>（上一個點）的差值 — 相鄰頂點通常很近，差值很小。差值可能是負數，用 zigzag <code>(n &lt;&lt; 1) ^ (n &gt;&gt; 31)</code> 把 0, −1, 1, −2, 2… 對應到 0, 1, 2, 3, 4…，讓小的負數也是小的正整數。</p>
<h2>4. Varint</h2>
<p>protobuf 的變長整數：每 byte 7 bits 資料 + 1 bit「後面還有」。小於 128 的數只要 1 byte。</p>
<p>切換型別看 Point、LineString、Polygon 的編碼差異（三個預設例子中的 Point 與 vector-tile-spec 的範例格式相同，可以對照規格書）。</p>`),
      mvtViz(),
      prose(`
<h2>其他規則</h2>
<ul>
<li><b>多邊形方向</b>：外環在圖磚座標（y 向下）中須為順時針（以鞋帶公式算面積為正），內環（洞）為逆時針；一個外環 + 其後的內環組成一個多邊形。</li>
<li><b>屬性字典</b>：同一 layer 的所有 feature 共用 <code>keys</code>／<code>values</code> 陣列，feature 只存索引 — 10,000 條道路的 <code>class=residential</code> 只存一次字串。</li>
<li><b>Feature id</b>：選用；MapLibre 的 feature-state（hover 高亮）需要它。</li>
</ul>
<h2>圖磚大小的來源</h2>
<p>實測下，大小主要來自<b>頂點數</b>（幾何）與<b>高基數屬性</b>（例如每棟建物都不同的名稱、高度）。所以縮小圖磚的手段依序是：不該出現的 zoom 就不出（minzoom）、合併與簡化幾何、只輸出前端真正用到的屬性、預設值不輸出。</p>
<div class="callout project"><b>本專案對照</b>：目標是合併圖磚（9 層）未壓縮 &lt; 500 KB，<code>04_benchmark.sql</code> 以台北 101 的 z5–z14 量測。LOD1 建物對預設高度（6.4 m）不輸出 <code>render_height</code>／<code>height_source</code>，就是在省「高基數屬性」；POI 依 <code>minzoom</code> 分級出圖，是在省 feature 數。</div>`),
    ],
  },
  {
    id: 'references',
    part: '附錄',
    title: '參考資料',
    summary: '原始論文、原始碼位置與規格',
    render: () => [
      prose(`
<h2>原始碼（想深入時直接讀）</h2>
<table>
<thead><tr><th>主題</th><th>位置</th></tr></thead>
<tbody>
<tr><td>B-Tree（nbtree）</td><td>PostgreSQL <code>src/backend/access/nbtree/</code>（README 很值得讀）</td></tr>
<tr><td>GiST 框架</td><td><code>src/backend/access/gist/</code>（README）</td></tr>
<tr><td>MVCC 可見性</td><td><code>src/backend/access/heap/heapam_visibility.c</code>（<code>HeapTupleSatisfiesMVCC</code>）</td></tr>
<tr><td>Clock-sweep</td><td><code>src/backend/storage/buffer/freelist.c</code>（<code>StrategyGetBuffer</code>）</td></tr>
<tr><td>WAL / Recovery</td><td><code>src/backend/access/transam/xlog.c</code>、<code>xlogrecovery.c</code></td></tr>
<tr><td>Planner / Join</td><td><code>src/backend/optimizer/</code>、<code>src/backend/executor/node*Join.c</code></td></tr>
<tr><td>PostGIS 2D GiST</td><td>PostGIS <code>postgis/gserialized_gist_2d.c</code></td></tr>
<tr><td>ST_AsMVT</td><td>PostGIS <code>postgis/mvt.c</code>、<code>postgis/lwgeom_out_mvt.c</code></td></tr>
<tr><td>Martin</td><td><code>maplibre/martin</code>（Rust），<code>martin/src/pg/</code></td></tr>
</tbody></table>
<h2>論文與規格</h2>
<ul>
<li>Bayer &amp; McCreight (1972). <i>Organization and Maintenance of Large Ordered Indexes</i>.</li>
<li>Lehman &amp; Yao (1981). <i>Efficient Locking for Concurrent Operations on B-Trees</i>.</li>
<li>Guttman (1984). <i>R-Trees: A Dynamic Index Structure for Spatial Searching</i>.</li>
<li>Hellerstein, Naughton &amp; Pfeffer (1995). <i>Generalized Search Trees for Database Systems</i>.</li>
<li>Hjaltason &amp; Samet (1999). <i>Distance Browsing in Spatial Databases</i>.</li>
<li>Korotkov (2012). <i>A new double sorting-based node splitting algorithm for R-tree</i>.</li>
<li>Douglas &amp; Peucker (1973). <i>Algorithms for the reduction of the number of points required to represent a digitized line</i>.</li>
<li>Sutherland &amp; Hodgman (1974). <i>Reentrant Polygon Clipping</i>.</li>
<li>Mohan et al. (1992). <i>ARIES: A Transaction Recovery Method…</i>（WAL 的理論基礎）</li>
<li>Mapbox Vector Tile Specification 2.1；Mapbox <i>polylabel</i>（2016）。</li>
</ul>
<h2>關於本站</h2>
<p>原始碼在 <a href="https://github.com/dino5168/Martin-Postgis-Postgresql">GitHub</a>（Vite + TypeScript + GSAP）。每個動畫背後的演算法都在 <code>src/algorithms/</code>，並有 vitest 測試（例如 MVT 編碼對照規格書範例、KNN 對照暴力解）。動畫為教學而簡化：例如 B-Tree 每節點只放 3–4 個鍵、MVCC 省略同交易內的 command id 判斷。</p>`),
    ],
  },
];
