import { createScene, type Shape } from './scene';
import { h, onDispose } from './dom';

/** One animation step: what to draw, which pseudocode line runs, and an explanation. */
export interface Frame {
  shapes: Shape[];
  /** 0-based index into the pseudocode lines; undefined = no highlight. */
  line?: number;
  note: string;
  vars?: ReadonlyArray<readonly [string, string]>;
}

export interface Program {
  pseudocode: string[];
  frames: Frame[];
}

export interface PlayerOptions extends Program {
  title: string;
  width: number;
  height: number;
  /** Extra controls (selects, buttons) rendered in the toolbar. */
  tools?: HTMLElement[];
  /** Static SVG <defs> content (e.g. clipPaths) shared by all frames; ids must be unique per page. */
  defs?: string;
  /** Called with SVG user-space coordinates when the canvas is clicked. */
  onCanvasClick?: (x: number, y: number) => void;
}

export interface Player {
  el: HTMLElement;
  setProgram: (p: Program, keepIndex?: boolean) => void;
}

const BASE_DELAY_MS = 1400;
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Build a step player: SVG canvas + pseudocode with line highlight + transport controls.
 *
 * Args:
 *   opts: Canvas size, initial program, optional extra tools and click handler.
 *
 * Returns:
 *   The player element and a setter to swap in a regenerated program.
 */
export function createPlayer(opts: PlayerOptions): Player {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${opts.width} ${opts.height}`);
  svg.setAttribute('class', 'viz-canvas');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', opts.title);
  // Scene only re-appends its own keyed nodes, so <defs> stays first and untouched.
  if (opts.defs) svg.innerHTML = `<defs>${opts.defs}</defs>`;
  const scene = createScene(svg);

  const code = h('ol', { class: 'pseudo' });
  const note = h('p', { class: 'viz-note' });
  const vars = h('dl', { class: 'viz-vars' });
  const counter = h('span', { class: 'viz-counter' });
  const slider = h('input', { type: 'range', min: 0, max: 0, value: 0, 'aria-label': '步驟' });
  const playBtn = h('button', { type: 'button', class: 'primary', title: '播放／暫停（空白鍵）' }, '▶ 播放');
  const speed = h('select', { 'aria-label': '速度' },
    h('option', { value: '0.5' }, '0.5×'), h('option', { value: '1', selected: true }, '1×'), h('option', { value: '2' }, '2×'), h('option', { value: '4' }, '4×'));

  let program: Program = { pseudocode: opts.pseudocode, frames: opts.frames };
  let index = 0;
  let timer: number | undefined;

  function renderCode(): void {
    code.replaceChildren(...program.pseudocode.map((ln) => h('li', {}, h('code', {}, ln))));
  }

  function show(i: number, animate: boolean): void {
    const n = program.frames.length;
    index = Math.max(0, Math.min(n - 1, i));
    const f = program.frames[index];
    if (!f) return;
    scene.render(f.shapes, animate ? 0.55 / Number(speed.value) : 0);
    [...code.children].forEach((li, k) => li.classList.toggle('active', k === f.line));
    note.innerHTML = f.note;
    vars.replaceChildren(...(f.vars ?? []).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    counter.textContent = `${index + 1} / ${n}`;
    slider.max = String(n - 1);
    slider.value = String(index);
  }

  function stop(): void {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    playBtn.textContent = '▶ 播放';
  }

  function tick(): void {
    if (index >= program.frames.length - 1) { stop(); return; }
    show(index + 1, true);
    timer = window.setTimeout(tick, BASE_DELAY_MS / Number(speed.value));
  }

  function toggle(): void {
    if (timer !== undefined) { stop(); return; }
    if (index >= program.frames.length - 1) show(0, false);
    playBtn.textContent = '⏸ 暫停';
    timer = window.setTimeout(tick, 300);
  }

  const btn = (label: string, title: string, fn: () => void): HTMLButtonElement =>
    h('button', { type: 'button', title, onclick: () => { stop(); fn(); } }, label);

  slider.addEventListener('input', () => { stop(); show(Number(slider.value), false); });
  svg.addEventListener('click', (ev) => {
    if (!opts.onCanvasClick) return;
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    opts.onCanvasClick(p.x, p.y);
  });
  if (opts.onCanvasClick) svg.classList.add('clickable');

  const el = h('section', { class: 'viz', tabindex: 0 },
    h('header', { class: 'viz-head' }, h('h4', {}, opts.title), h('div', { class: 'viz-tools' }, ...(opts.tools ?? []))),
    h('div', { class: 'viz-body' },
      h('div', { class: 'viz-stage' }, svg, note, vars),
      h('div', { class: 'viz-code' }, h('div', { class: 'viz-code-title' }, '虛擬碼'), code)),
    h('footer', { class: 'viz-controls' },
      btn('⏮', '第一步', () => show(0, false)),
      btn('◀', '上一步（←）', () => show(index - 1, true)),
      playBtn,
      btn('▶|', '下一步（→）', () => show(index + 1, true)),
      btn('⏭', '最後一步', () => show(program.frames.length - 1, false)),
      slider, counter, speed));

  playBtn.addEventListener('click', toggle);
  el.addEventListener('keydown', (ev) => {
    if (ev.target instanceof HTMLSelectElement || ev.target instanceof HTMLInputElement) return;
    if (ev.key === 'ArrowRight') { stop(); show(index + 1, true); ev.preventDefault(); }
    else if (ev.key === 'ArrowLeft') { stop(); show(index - 1, true); ev.preventDefault(); }
    else if (ev.key === ' ') { toggle(); ev.preventDefault(); }
  });

  onDispose(stop);
  renderCode();
  show(0, false);

  return {
    el,
    setProgram(p, keepIndex = false) {
      stop();
      const sameCode = p.pseudocode === program.pseudocode;
      program = p;
      if (!sameCode) renderCode();
      show(keepIndex ? index : 0, keepIndex);
    },
  };
}

/** Labeled <select> used as a player tool. */
export function selectTool(label: string, options: ReadonlyArray<readonly [string, string]>, onChange: (v: string) => void, initial?: string): HTMLLabelElement {
  const sel = h('select', {}, ...options.map(([v, t]) => h('option', { value: v, selected: v === initial }, t)));
  sel.addEventListener('change', () => onChange(sel.value));
  return h('label', { class: 'tool' }, label, sel);
}

/** Labeled range slider used as a player tool. */
export function rangeTool(label: string, min: number, max: number, step: number, value: number, onChange: (v: number) => void, fmt: (v: number) => string = String): HTMLLabelElement {
  const out = h('output', {}, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value });
  inp.addEventListener('input', () => { out.textContent = fmt(Number(inp.value)); onChange(Number(inp.value)); });
  return h('label', { class: 'tool' }, label, inp, out);
}

export function buttonTool(label: string, onClick: () => void): HTMLButtonElement {
  return h('button', { type: 'button', class: 'tool', onclick: onClick }, label);
}
