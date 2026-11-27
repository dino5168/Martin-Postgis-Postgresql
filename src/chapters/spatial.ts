import { prose } from '../core/dom';
import { gistSearchViz, knnViz, rtreeInsertViz } from '../viz/rtreeViz';
import type { Chapter } from './types';

const PART = '第三篇　空間索引';

export const spatialChapters: Chapter[] = [
  {
    id: 'gist',
    part: PART,
    title: '11. GiST：廣義搜尋樹框架',
    summary: '把平衡樹演算法抽離成框架，型別只實作幾個介面方法',
    render: () => [
      prose(`
<p class="lead"><b>GiST（Generalized Search Tree，廣義搜尋樹）</b>不是單一固定的資料結構，而是一個<b>高度平衡的樹狀索引框架</b>。它把 B+Tree 的分頁、平衡、併發控制、WAL 記錄等通用演算法抽離出來，資料型別的開發者只要實作幾個介面方法，就能得到適合空間資料（R-Tree）、全文檢索、區間搜尋等的 index。</p>
<h2>核心想法：key 是「謂詞」，不是值</h2>
<p>B-Tree 的內部節點 key 是分隔值（「左邊都 &lt; 50」）。GiST 的內部節點 key 是一個<b>涵蓋其下所有資料的謂詞</b>：對空間資料就是 bounding box（「下面所有東西都在這個框裡」）。子節點的 key 可以互相重疊，所以搜尋可能同時走好幾條路徑，這是它和 B-Tree 最大的差別。</p>
<h2>介面方法（operator class 要提供的 support functions）</h2>
<table>
<thead><tr><th>方法</th><th>問題</th><th>R-Tree（PostGIS）的答案</th></tr></thead>
<tbody>
<tr><td><b>Consistent</b>(key, query)</td><td>這個子樹<b>可能</b>有符合 query 的資料嗎？</td><td>bbox 是否與查詢框重疊（<code>&&</code>）；葉層回報需要 recheck</td></tr>
<tr><td><b>Union</b>(keys)</td><td>一組 key 的共同涵蓋謂詞</td><td>所有 bbox 的聯集框</td></tr>
<tr><td><b>Penalty</b>(key, new)</td><td>把新項目放進這個子樹有多「貴」？</td><td>bbox 的面積增量</td></tr>
<tr><td><b>PickSplit</b>(entries)</td><td>節點滿了，如何分成兩群？</td><td>Guttman 的分裂法；PostGIS 實際用 Korotkov 的 double-sorting split</td></tr>
<tr><td><b>Same</b>(a, b)</td><td>兩個 key 相同嗎？（避免不必要的往上更新）</td><td>四個座標相等</td></tr>
<tr><td>Compress / Decompress</td><td>值 ↔ index 內的 key</td><td>geometry → float4 BOX2DF（16 bytes）</td></tr>
<tr><td>Distance</td><td>key 到查詢物件的距離下界（KNN 用）</td><td>點到框的最短距離</td></tr>
</tbody></table>
<h2>動畫：通用搜尋只呼叫 Consistent</h2>
<p>框架的搜尋演算法完全不知道「空間」是什麼：它從 root 開始，對每個 entry 問 Consistent，true 就往下（內部節點）或輸出（葉節點），false 就剪掉整棵子樹。觀察查詢框跨過多個節點 MBR 時，搜尋會同時展開多個分支。</p>`),
      gistSearchViz(),
      prose(`
<h2>同一個框架上的各種 index</h2>
<ul>
<li><b>PostGIS</b>：<code>gist_geometry_ops_2d</code>（2D R-Tree）、<code>gist_geometry_ops_nd</code>（N 維）、<code>geography</code>。</li>
<li><b>btree_gist</b>：用 GiST 模擬 B-Tree，讓純量欄位能和 geometry 組成複合 GiST index，或用於 exclusion constraint。</li>
<li><b>Range types</b>：<code>tstzrange</code> 的重疊查詢、<code>EXCLUDE USING gist (room WITH =, during WITH &&)</code> 防止會議室重複預約。</li>
<li><b>pg_trgm</b>：trigram 相似度搜尋（也有 GIN 版本）。</li>
</ul>
<h2>GiST vs SP-GiST vs BRIN</h2>
<table><tbody>
<tr><td><b>GiST</b></td><td>平衡樹、key 可重疊；通用，插入快</td></tr>
<tr><td><b>SP-GiST</b></td><td>空間<b>分割</b>（quadtree、k-d tree），子空間不重疊；點資料查詢常更快</td></tr>
<tr><td><b>BRIN</b></td><td>每 N 頁存一個摘要（例如 bbox），極小；只在資料實體排列與空間相關時有效</td></tr>
</tbody></table>
<div class="callout project"><b>本專案對照</b>：每張空間表都有 <code>CREATE INDEX … USING gist (geom, minzoom)</code>。複合 key 讓一次 index scan 同時處理「在圖磚內」與「這個 zoom 該出現」兩個條件 — Consistent 對兩個欄位都回 true 才往下走。</div>`),
    ],
  },
  {
    id: 'rtree',
    part: PART,
    title: '12. R-Tree：插入與分裂',
    summary: 'ChooseSubtree（Penalty）與 Guttman Quadratic Split',
    render: () => [
      prose(`
<p class="lead"><b>R-Tree</b>（Guttman, 1984）是二維資料的 B-Tree：每個節點存最多 M 個 (MBR, 子指標)，葉節點存 (資料 bbox, TID)。在 GiST 裡，它就是一組 Penalty + PickSplit 的實作。index 品質的好壞，幾乎完全取決於這兩個決策讓 MBR 重疊多少、留白多少。</p>
<h2>插入三步驟</h2>
<ol>
<li><b>ChooseSubtree</b>：由上往下，每層選 Penalty（面積增量）最小的子節點；平手選面積較小的。</li>
<li><b>放入葉節點</b>；若超過 M 個就 <b>Split</b>。</li>
<li><b>AdjustTree</b>：往上更新祖先的 MBR；若下層分裂，父節點多一個 entry，可能連鎖分裂到 root（樹高 +1）。</li>
</ol>
<h2>Quadratic Split</h2>
<ul>
<li><b>PickSeeds</b>：對所有配對算「浪費面積」<code>area(J) − area(E1) − area(E2)</code>（J 為兩者聯集框），取最大的一對當兩群的種子 — 它們最不該放在一起。O(M²)。</li>
<li><b>PickNext</b>：剩下的項目中，挑「放左群與放右群的增量差」最大的（偏好最明確的）先分配，加入增量較小的那群。</li>
<li>若某群必須拿走所有剩餘項目才能達到最小填充 m，就全部給它。</li>
</ul>`),
      rtreeInsertViz(),
      prose(`
<h2>好的分裂 = 少重疊、少留白</h2>
<p>MBR 重疊越多，搜尋時 Consistent 為 true 的分支越多（要走的路徑變多）；留白越多，false positive 越多。各種變體都在改善這點：</p>
<table><tbody>
<tr><td><b>Linear split</b></td><td>O(M) 選種子，快但品質較差</td></tr>
<tr><td><b>R*-Tree</b></td><td>依座標排序後找重疊最小的切點，並在溢位時先「強制重新插入」一部分項目</td></tr>
<tr><td><b>Korotkov double-sorting split</b></td><td>PostGIS 2D GiST 採用：分別依下界與上界排序，找重疊最小且平衡的切法</td></tr>
<tr><td><b>Sort-based bulk load</b></td><td>PostgreSQL 14 起 GiST 支援 sortsupport，PostGIS 3.x 提供空間填充曲線排序，<code>CREATE INDEX</code> 可先排序再由下而上建樹，比逐筆插入快數倍（但樹的重疊通常比逐筆插入略多）</td></tr>
</tbody></table>
<div class="callout project"><b>本專案對照</b>：osm2pgsql 匯入後一次建 index（排序建樹），不是逐筆插入。長條形的道路線段 bbox 很鬆（對角線段的 bbox 大部分是空白），這也是 low zoom 用 <code>ST_LineMerge</code> 合併後的綜合表時，refine 階段特別重要的原因。</div>`),
    ],
  },
  {
    id: 'knn',
    part: PART,
    title: '13. KNN 距離排序',
    summary: 'ORDER BY geom <-> p LIMIT k：最佳優先搜尋',
    render: () => [
      prose(`
<p class="lead"><b>KNN 距離排序</b>（K-Nearest Neighbors，K 最近鄰搜尋）在空間資料庫中，是指：<b>針對某個查詢點或幾何物件，找出距離它最近的 K 筆資料，並依距離由近到遠排序</b>（例如「找出離我最近的 10 家咖啡廳」）。</p>
<pre class="code">SELECT name FROM pois
ORDER BY geom &lt;-&gt; ST_SetSRID(ST_MakePoint(121.5645, 25.0339), 4326)
LIMIT 10;</pre>
<h2>天真做法的問題</h2>
<p>「算出所有點的距離再排序」要讀全表、O(N log N)。用半徑搜尋（<code>ST_DWithin</code>）又不知道半徑要設多大：太小找不到 10 筆，太大又讀太多。</p>
<h2>Best-first search（Hjaltason &amp; Samet）</h2>
<p>把 index 節點和資料放進同一個 <b>priority queue</b>，依「距離」排序：節點用 GiST <b>Distance</b> 方法算出的<b>下界</b>（點到 MBR 的最短距離 — 子樹裡任何東西都不可能更近），資料用精確距離。每次取出最近的：</p>
<ul>
<li>是<b>節點</b> → 展開，把子項目以各自的距離放回 queue。</li>
<li>是<b>資料</b> → 因為 queue 裡所有東西（包括尚未展開的子樹）的距離都 ≥ 它，它就是下一個最近鄰，直接輸出。</li>
</ul>
<p>拿到 k 筆就停。點擊動畫左側平面可以移動查詢點，觀察半徑如何一圈圈擴大，以及遠處的子樹從未被展開。</p>`),
      knnViz(),
      prose(`
<h2>和 Executor 的配合</h2>
<p>GiST index scan 以「距離遞增」的順序吐出 TID，這正是 <code>ORDER BY</code> 要的順序，所以 plan 裡沒有 Sort 節點；<code>LIMIT</code> 拿到 k 列就停止拉取（Volcano 模型），index 也就停止展開。</p>
<h3>Recheck</h3>
<p>對 geometry 而言，index 裡只有 bbox，算出的是 bbox 距離（下界）。PostgreSQL 9.5 起支援「distance recheck」：資料出列前用精確距離重新排序，所以 <code>&lt;-&gt;</code> 對 geometry 回傳的是真正的距離，不只是 bbox 距離。動畫中資料以精確距離入列，就是在模擬這一步。</p>
<h3>geography 與單位</h3>
<p>EPSG:4326 的 geometry 上 <code>&lt;-&gt;</code> 的單位是「度」，不是公尺，而且經度一度的實際長度隨緯度變化。要公尺就用 <code>geography</code>（球面距離）或先轉投影坐標。</p>
<div class="callout project"><b>本專案對照</b>：前端「地點搜尋」用的是預先產生的靜態索引，排序時以「距地圖中心的距離」當其中一個權重；若改成後端即時查詢，就是 <code>ORDER BY geom &lt;-&gt; :center LIMIT 20</code> 這類 KNN 查詢。路徑規劃的「最近道路」由 OSRM 的 <code>/nearest</code> 處理，OSRM 內部同樣用 R-Tree + 最佳優先搜尋。</div>`),
    ],
  },
];
