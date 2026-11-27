import { prose } from '../core/dom';
import { btreeViz } from '../viz/btreeViz';
import { clockViz, joinViz, mvccViz, walViz } from '../viz/pgViz';
import type { Chapter } from './types';

const PART = '第二篇　PostgreSQL 核心演算法';

export const pgChapters: Chapter[] = [
  {
    id: 'btree',
    part: PART,
    title: '6. B+Tree（nbtree）',
    summary: '平衡多路搜尋樹：插入、分裂、range scan',
    render: () => [
      prose(`
<p class="lead"><b>B+Tree</b> 是 PostgreSQL 預設的 index。每個節點是一個 8 KB 頁，裡面放數百個排序好的鍵；內部節點只存分隔鍵與子頁指標，<b>所有資料（鍵 + TID）都在葉節點</b>，葉節點以右鏈串起來。</p>
<h2>為什麼是「寬而矮」</h2>
<p>一頁能放約 200–400 個鍵（fan-out），三層就能索引上千萬列：查任一鍵只讀 3–4 頁，而上層幾頁幾乎永遠在 shared_buffers 裡。二元樹同樣資料要 20 多層，每層都可能是一次隨機 I/O。</p>
<h2>動畫：插入與分裂</h2>
<p>為了看得到分裂，這裡每個節點最多只放 3（或 4）個鍵。觀察三件事：<b>葉分裂</b>時分隔鍵是「複製」上去（鍵仍留在右葉）；<b>內部節點分裂</b>時中間鍵是「移動」上去；樹只會在 root 分裂時長高，所以所有葉永遠在同一層。</p>`),
      btreeViz(),
      prose(`
<h2>複雜度</h2>
<table><tbody>
<tr><td>查詢／插入／刪除</td><td>O(log<sub>B</sub> N) 次頁讀取（B = fan-out）</td></tr>
<tr><td>Range scan</td><td>O(log<sub>B</sub> N + K/B)：找到起點後沿葉右鏈循序讀</td></tr>
</tbody></table>
<h2>PostgreSQL 的 nbtree 多做了什麼</h2>
<ul>
<li><b>Lehman–Yao B-link tree</b>：每個節點都有右鏈與 high key。搜尋時若發現目標鍵大於 high key（代表節點剛被別人分裂），就沿右鏈往右走即可 → 讀取者不必鎖整條路徑，高併發下仍正確。</li>
<li><b>Deduplication</b>（PG 13+）：相同鍵只存一次，後面接 TID 清單（posting list），重複值多的欄位 index 小很多。</li>
<li><b>Bottom-up deletion</b>（PG 14+）：頁滿要分裂前，先嘗試清掉指向死 tuple 的項目，減少 MVCC 造成的 index 膨脹。</li>
<li><b>Index-only scan</b>：若 visibility map 顯示該頁全部可見，直接從 index 回傳，不讀 heap。</li>
</ul>
<div class="callout project"><b>本專案對照</b>：主鍵與 <code>osm_id</code> 查詢用 B-Tree；空間欄位不能用 B-Tree（二維資料沒有能保持鄰近性的全序），所以改用 <a href="#/gist">GiST</a>。<code>minzoom</code> 是整數，本可用 B-Tree，但要和 geom 放進同一個 GiST index，就需要 <code>btree_gist</code> 提供「用 GiST 模擬 B-Tree 行為」的 operator class。</div>`),
    ],
  },
  {
    id: 'mvcc',
    part: PART,
    title: '7. MVCC 可見性判斷',
    summary: 'xmin/xmax + snapshot：讀不擋寫、寫不擋讀',
    render: () => [
      prose(`
<p class="lead"><b>MVCC</b>（Multi-Version Concurrency Control）讓每筆 UPDATE 寫出一個新版本而不是原地修改。每個交易拿一份 <b>snapshot</b>，用 tuple header 的 <code>xmin</code>／<code>xmax</code> 判斷「這個版本對我是否存在」。於是讀者永遠不必等寫者，寫者也不必等讀者。</p>
<h2>Snapshot 的三個欄位</h2>
<table><tbody>
<tr><td><code>xmin</code></td><td>小於它的 xid 都已結束（commit 或 abort）</td></tr>
<tr><td><code>xmax</code></td><td>大於等於它的 xid 在快照時還沒開始 → 一律當作「執行中」</td></tr>
<tr><td><code>xip[]</code></td><td>介於兩者之間、快照當下仍在執行的 xid</td></tr>
</tbody></table>
<p>「已結束」的 xid 是 commit 還是 abort，要查 <b>clog</b>（<code>pg_xact</code>，每個 xid 2 bits）。查過之後會在 tuple 上設 hint bit，下次就不必再查。</p>
<h2>動畫：判斷 5 個 tuple 版本</h2>
<p>切換情境比較：同一批版本，對「T102 還在執行時開始的 T104」與「T102 commit 後開始的 T105」，看到的 A 帳戶餘額不同。</p>`),
      mvccViz(),
      prose(`
<h2>隔離等級只差在「什麼時候拿 snapshot」</h2>
<ul>
<li><b>Read Committed</b>（預設）：每個 statement 開始時拿新 snapshot。</li>
<li><b>Repeatable Read</b>：整個交易用第一個 statement 的 snapshot。</li>
<li><b>Serializable</b>：Repeatable Read + SSI（偵測讀寫相依的危險結構，必要時讓交易失敗重試）。</li>
</ul>
<h2>代價：VACUUM</h2>
<p>舊版本不會自己消失。當沒有任何 snapshot 還需要它（xmax 早於所有活躍交易的 xmin），VACUUM 才能回收。VACUUM 也負責 <b>freeze</b>：xid 只有 32 bits，約 20 億個交易後會繞回，必須把很舊的 xmin 標記為「永遠可見」，否則會發生 wraparound。</p>
<div class="callout project"><b>本專案對照</b>：Martin 只讀，每個 tile 查詢在 Read Committed 下拿自己的 snapshot；osm2pgsql 重匯（DROP + CREATE 大表）時不會阻擋正在進行的讀取，但新建的表要等交易 commit 後才可見。大量 UPDATE 後（例如重算 <code>minzoom</code>）記得 <code>VACUUM ANALYZE</code>。</div>`),
    ],
  },
  {
    id: 'clock',
    part: PART,
    title: '8. Clock-sweep 緩衝區替換',
    summary: 'shared_buffers 滿了要淘汰誰：近似 LRU',
    render: () => [
      prose(`
<p class="lead">shared_buffers 是固定數量的 8 KB slot。請求的頁不在裡面時，必須挑一個 slot 淘汰。真正的 LRU 每次命中都要調整鏈結串列（需要全域鎖），在多核心下是瓶頸；PostgreSQL 改用 <b>clock-sweep</b>：每個 buffer 只有一個 <code>usage_count</code>（0–5），一根「時針」繞圈掃描。</p>
<h2>規則</h2>
<ul>
<li><b>命中</b>：<code>usage_count + 1</code>（上限 5）。只是一個原子操作，不用鎖鏈結串列。</li>
<li><b>找犧牲者</b>：時針指到的 buffer 若被 <b>pin</b>（有 backend 正在用）就跳過；<code>usage_count &gt; 0</code> 就減 1 再往下（給它第二次機會）；遇到 0 就淘汰。</li>
<li>常用的頁 usage_count 高，要被掃過好幾圈才會降到 0 → 近似「最近最常用」。</li>
</ul>`),
      clockViz(),
      prose(`
<h2>防止大掃描洗掉快取：Buffer ring</h2>
<p>對大表做 Seq Scan、VACUUM、<code>COPY</code> 時，PostgreSQL 不走一般的 clock-sweep，而是給這個操作一個小的私有 <b>ring buffer</b>（例如 256 KB），讀過的頁在 ring 內循環重用。否則一次全表掃描就會把所有熱資料擠出 shared_buffers。</p>
<h2>和 OS page cache 的關係</h2>
<p>被 PostgreSQL 淘汰的頁通常還在 OS page cache 裡，再讀一次只是記憶體複製，不是真的磁碟 I/O。這就是為何 <code>shared_buffers</code> 不需要設很大。</p>
<div class="callout project"><b>本專案對照</b>：同一區域的圖磚一再被請求時，GiST 上層頁與該區 heap 頁的 usage_count 會一直很高；<code>04_benchmark.sql</code> 第一次和第二次執行的時間差，主要就是 shared_buffers／page cache 冷熱的差別。可用 <code>EXPLAIN (ANALYZE, BUFFERS)</code> 看 <code>shared hit</code> 與 <code>read</code>。</div>`),
    ],
  },
  {
    id: 'wal',
    part: PART,
    title: '9. WAL 與 Crash Recovery',
    summary: 'write-ahead rule、LSN、checkpoint、redo',
    render: () => [
      prose(`
<p class="lead"><b>WAL</b>（Write-Ahead Log）的核心規則只有一條：<b>資料頁寫到磁碟之前，描述這個修改的 log 必須先寫到磁碟</b>。只要 WAL 在，當機後就能把修改重做一遍，所以資料頁本身可以延後、批次、亂序寫入。</p>
<h2>關鍵概念</h2>
<table><tbody>
<tr><td><b>LSN</b></td><td>Log Sequence Number：WAL 中的位元組位置，單調遞增</td></tr>
<tr><td><b>pd_lsn</b></td><td>每個頁的標頭記錄「最後一筆套用到我身上的 WAL 的 LSN」</td></tr>
<tr><td><b>Commit</b></td><td>只需 fsync WAL（循序寫）到 commit 紀錄，不必寫任何資料頁</td></tr>
<tr><td><b>Checkpoint</b></td><td>把所有 dirty 頁寫回，記下 REDO 點；之前的 WAL 不再需要重播，可以回收</td></tr>
<tr><td><b>Full page write</b></td><td>checkpoint 後第一次修改某頁時，把整頁寫進 WAL，防止「寫到一半的頁」（torn page）</td></tr>
</tbody></table>
<h2>動畫：正常執行 → 當機 → 恢復</h2>
<p>看最後的恢復階段：P1 已由 background writer 寫回（pd_lsn = 5），重播 LSN 5 時發現 <code>pd_lsn ≥ 5</code> 就跳過；P2 沒寫回，從 WAL 重做。xid 3 沒有 commit，它的 WAL 還在記憶體就當機了，自然消失。</p>`),
      walViz(),
      prose(`
<h2>為什麼比直接寫資料頁快</h2>
<ul>
<li>WAL 是<b>循序寫</b>，資料頁分散在各處是<b>隨機寫</b>。</li>
<li>同一頁被改 100 次，資料頁只需在 checkpoint 時寫 1 次。</li>
<li>多個交易的 commit 可以合併成一次 fsync（group commit）。</li>
</ul>
<h2>WAL 的其他用途</h2>
<p>同一份 WAL 也是 <b>串流複寫</b>（standby 持續重播）、<b>PITR</b>（備份 + WAL 封存，回復到任意時間點）與 <b>logical decoding</b>（CDC）的基礎。</p>
<div class="callout project"><b>本專案對照</b>：osm2pgsql 匯入數千萬列時，WAL 量很大；把 <code>max_wal_size</code> 調大可減少匯入期間的 checkpoint 次數。部署到正式機時用 <code>pg_dump -Fc</code> / <code>pg_restore --single-transaction</code>：整個還原是一個交易，失敗就全部 rollback，不會留下半套資料。</div>`),
    ],
  },
  {
    id: 'joins',
    part: PART,
    title: '10. Join 演算法',
    summary: 'Nested Loop、Hash Join、Merge Join 的取捨',
    render: () => [
      prose(`
<p class="lead">Executor 只有三種 join 實作，planner 依資料量、排序、index 與 <code>work_mem</code> 為每個 join 節點挑一種。切換下面的選單比較同一組資料在三種演算法下的比較次數。</p>`),
      joinViz(),
      prose(`
<h2>什麼時候選哪一種</h2>
<table>
<thead><tr><th>方法</th><th>成本</th><th>適合</th><th>需要</th></tr></thead>
<tbody>
<tr><td><b>Nested Loop</b></td><td>O(N·M)；inner 有 index 時 O(N log M)</td><td>outer 很小、inner 有 index；也是唯一能處理任意條件（如 <code>ST_Intersects</code>）的方法</td><td>—</td></tr>
<tr><td><b>Hash Join</b></td><td>O(N + M)</td><td>等值 join、兩邊都大、沒有可用排序</td><td>只能用 <code>=</code>；雜湊表超過 <code>work_mem</code> 會分 batch 寫暫存檔</td></tr>
<tr><td><b>Merge Join</b></td><td>O(N + M) + 排序</td><td>兩邊已排序（index 順序）或結果本來就要排序</td><td>可排序的 <code>=</code></td></tr>
</tbody></table>
<h2>空間 join 永遠是 Nested Loop</h2>
<p><code>ST_Intersects(a.geom, b.geom)</code> 不是等值條件，不能 hash 也不能 merge。PostgreSQL 的做法是 <b>Nested Loop + inner 側 GiST index scan</b>：外層每一列拿自己的 bbox 去 inner 的 GiST 查候選，再 refine。所以空間 join 的效能幾乎完全取決於 inner 側有沒有 GiST index、bbox 有多緊。</p>
<div class="callout project"><b>本專案對照</b>：<code>01_post_import.sql</code> 建 <code>boundary_lines</code>（相鄰行政區的陸上共用邊界）時，做的是行政區面 × 行政區面的自我空間 join，再與 <code>land</code> 求交集，是整個後處理最慢的一段（約 65 秒）；把 <code>land</code> 用 <code>ST_Subdivide</code> 切小，就是在讓 inner 側的 GiST bbox 變緊、refine 變便宜。</div>`),
    ],
  },
];
