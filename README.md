# 空間資料庫的內部原理：Martin · PostGIS · PostgreSQL

以台灣 OSM 向量圖磚專案為例，拆解 PostgreSQL、PostGIS、Martin 的架構與內部演算法。14 個核心演算法皆附虛擬碼與可逐步播放的動畫。

**網站**：https://dino5168.github.io/Martin-Postgis-Postgresql/

## 內容

| 篇 | 主題 |
|---|---|
| 架構 | 全景（一張圖磚的旅程）、PostgreSQL process／記憶體／儲存、查詢處理、PostGIS、Martin |
| PostgreSQL 核心演算法 | B+Tree、MVCC 可見性、Clock-sweep、WAL 與 Crash Recovery、Join（Nested Loop／Hash／Merge） |
| 空間索引 | GiST 框架、R-Tree 插入與 Quadratic Split、KNN 最佳優先搜尋 |
| 幾何演算法 | 射線法與 DE-9IM、Douglas–Peucker、Polylabel（最大內切圓）、Sutherland–Hodgman 裁切 |
| 向量圖磚 | Web Mercator 與 z/x/y、MVT 編碼（zigzag／delta／varint） |

## 開發

```sh
pnpm install
pnpm dev        # 開發伺服器
pnpm test       # vitest：各演算法的正確性（例如 MVT 編碼對照規格書範例、KNN 對照暴力解）
pnpm typecheck  # tsc --noEmit（strict）
pnpm build      # 輸出到 ../WebSite
```

推到 `main` 後，GitHub Actions 會跑測試、build，並部署到 GitHub Pages（`.github/workflows/pages.yml`）。

## 結構

```
src/
  algorithms/  純函式演算法實作，產生逐步 trace（附 vitest 測試）
  viz/         把 trace 轉成 SVG 畫面（每一步一個 frame）
  core/        SVG scene（以 key 對應、GSAP 補間動畫）與逐步播放器
  chapters/    章節內容
```

動畫為教學而簡化，例如 B-Tree 每個節點只放 3–4 個鍵、MVCC 省略同一交易內的 command id 判斷。
