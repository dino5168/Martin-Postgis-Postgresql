import './styles.css';
import { archChapters } from './chapters/arch';
import { geometryChapters } from './chapters/geometry';
import { pgChapters } from './chapters/pgAlgo';
import { spatialChapters } from './chapters/spatial';
import { tileChapters } from './chapters/tiles';
import type { Chapter } from './chapters/types';
import { disposeAll, h, prose } from './core/dom';

const CHAPTERS: Chapter[] = [...archChapters, ...pgChapters, ...spatialChapters, ...geometryChapters, ...tileChapters];
const THEME_KEY = 'gis-internals-theme';

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');

const nav = h('nav', { class: 'sidebar', 'aria-label': '章節' });
const main = h('main', { class: 'content', tabindex: -1 });
const menuBtn = h('button', { type: 'button', class: 'menu-btn', 'aria-label': '開啟目錄' }, '☰');
const themeBtn = h('button', { type: 'button', class: 'theme-btn', title: '切換亮／暗' }, '◐');

function readTheme(): string | null {
  try { return localStorage.getItem(THEME_KEY); } catch { return null; }
}

function applyTheme(t: string | null): void {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

themeBtn.addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : window.matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); } catch { /* storage blocked: theme just won't persist */ }
});
applyTheme(readTheme());

menuBtn.addEventListener('click', () => document.body.classList.toggle('nav-open'));

function buildNav(): void {
  const parts = new Map<string, Chapter[]>();
  for (const c of CHAPTERS) parts.set(c.part, [...(parts.get(c.part) ?? []), c]);
  nav.replaceChildren(
    h('a', { href: '#/', class: 'brand' }, h('span', { class: 'brand-mark' }, '◆'), ' 空間資料庫內部原理'),
    ...[...parts].map(([part, cs]) => h('section', {},
      h('h3', {}, part),
      h('ul', {}, ...cs.map((c) => h('li', {}, h('a', { href: `#/${c.id}`, 'data-id': c.id, title: c.summary }, c.title)))))),
  );
}

function home(): HTMLElement[] {
  const parts = new Map<string, Chapter[]>();
  for (const c of CHAPTERS) parts.set(c.part, [...(parts.get(c.part) ?? []), c]);
  return [
    h('header', { class: 'hero' },
      h('p', { class: 'eyebrow' }, 'Martin · PostGIS · PostgreSQL'),
      h('h1', {}, '空間資料庫的內部原理'),
      h('p', { class: 'lead' }, '從一張向量圖磚出發，拆解 PostgreSQL 的儲存與交易、PostGIS 的空間索引與幾何運算、Martin 的圖磚管線。14 個核心演算法皆附虛擬碼與可逐步播放的動畫。'),
      h('a', { href: '#/overview', class: 'cta' }, '從全景開始 →')),
    ...[...parts].map(([part, cs]) => h('section', { class: 'part' },
      h('h2', {}, part),
      h('div', { class: 'cards' }, ...cs.map((c) => h('a', { href: `#/${c.id}`, class: 'card' }, h('strong', {}, c.title), h('span', {}, c.summary)))))),
    prose('<p class="dim small">動畫操作：▶ 播放／暫停（空白鍵）、◀ ▶| 逐步（← →）、拖曳進度條跳到任一步。部分動畫可點擊畫面或調整參數重新產生。</p>'),
  ];
}

function route(): void {
  disposeAll();
  const id = location.hash.replace(/^#\/?/, '');
  const idx = CHAPTERS.findIndex((c) => c.id === id);
  const chapter = CHAPTERS[idx];
  document.body.classList.remove('nav-open');
  nav.querySelectorAll('a[data-id]').forEach((a) => a.classList.toggle('active', a.getAttribute('data-id') === id));
  if (!chapter) {
    main.replaceChildren(...home());
    document.title = '空間資料庫內部原理';
  } else {
    const prev = CHAPTERS[idx - 1];
    const next = CHAPTERS[idx + 1];
    main.replaceChildren(
      h('p', { class: 'eyebrow' }, chapter.part),
      h('h1', {}, chapter.title),
      ...chapter.render(),
      h('nav', { class: 'pager' },
        prev ? h('a', { href: `#/${prev.id}`, class: 'prev' }, h('small', {}, '上一章'), prev.title) : h('span', {}),
        next ? h('a', { href: `#/${next.id}`, class: 'next' }, h('small', {}, '下一章'), next.title) : h('span', {})),
    );
    document.title = `${chapter.title.replace(/^\d+\.\s*/, '')}｜空間資料庫內部原理`;
  }
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
}

buildNav();
app.append(h('div', { class: 'topbar' }, menuBtn, h('span', { class: 'topbar-title' }, '空間資料庫內部原理'), themeBtn), nav, main);
window.addEventListener('hashchange', route);
route();
