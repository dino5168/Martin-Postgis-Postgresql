import { gsap } from 'gsap';

export type Tag = 'rect' | 'circle' | 'line' | 'path' | 'text' | 'polygon' | 'polyline';

/** One keyed SVG primitive. Shapes with the same key across frames are tweened, not recreated. */
export interface Shape {
  key: string;
  tag: Tag;
  attrs: Record<string, string | number>;
  cls?: string;
  text?: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// Only these attributes interpolate smoothly; strings such as `d` or `points` are swapped at once.
const TWEENABLE = new Set([
  'x', 'y', 'cx', 'cy', 'r', 'rx', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'opacity', 'stroke-width',
]);

export interface Scene {
  render: (shapes: Shape[], duration: number) => void;
  clear: () => void;
}

/**
 * Create a keyed reconciler over an SVG element.
 *
 * Args:
 *   svg: Target SVG root; its children are owned by the scene.
 *
 * Returns:
 *   A scene whose `render` diffs the shape list against the previous frame.
 */
export function createScene(svg: SVGSVGElement): Scene {
  const live = new Map<string, SVGElement>();

  function apply(el: SVGElement, s: Shape, duration: number, isNew: boolean): void {
    const tween: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.attrs)) {
      if (!isNew && duration > 0 && TWEENABLE.has(k) && typeof v === 'number') tween[k] = v;
      else el.setAttribute(k, String(v));
    }
    el.setAttribute('class', s.cls ?? '');
    if (s.text !== undefined && el.textContent !== s.text) el.textContent = s.text;
    if (Object.keys(tween).length > 0) gsap.to(el, { attr: tween, duration, ease: 'power2.inOut', overwrite: 'auto' });
  }

  return {
    render(shapes, duration) {
      const seen = new Set<string>();
      for (const s of shapes) {
        seen.add(s.key);
        let el = live.get(s.key);
        const isNew = !el || el.tagName !== s.tag;
        if (isNew) {
          el?.remove();
          el = document.createElementNS(SVG_NS, s.tag) as SVGElement;
          live.set(s.key, el);
        }
        // Re-appending keeps z-order equal to the shape list order.
        svg.appendChild(el as SVGElement);
        apply(el as SVGElement, s, duration, isNew);
        if (isNew && duration > 0) {
          const target = s.attrs.opacity ?? 1;
          gsap.fromTo(el as SVGElement, { attr: { opacity: 0 } }, { attr: { opacity: target }, duration: duration * 0.8 });
        }
      }
      for (const [key, el] of live) {
        if (seen.has(key)) continue;
        live.delete(key);
        if (duration > 0) gsap.to(el, { attr: { opacity: 0 }, duration: duration * 0.6, onComplete: () => el.remove() });
        else el.remove();
      }
    },
    clear() {
      for (const el of live.values()) el.remove();
      live.clear();
    },
  };
}

// ---- small shape builders keep viz modules terse ----

export const rect = (key: string, x: number, y: number, w: number, h: number, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'rect', attrs: { x, y, width: w, height: h, ...extra }, cls,
});

export const circle = (key: string, cx: number, cy: number, r: number, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'circle', attrs: { cx, cy, r, ...extra }, cls,
});

export const line = (key: string, x1: number, y1: number, x2: number, y2: number, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'line', attrs: { x1, y1, x2, y2, ...extra }, cls,
});

export const text = (key: string, x: number, y: number, content: string, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'text', attrs: { x, y, ...extra }, cls, text: content,
});

export const path = (key: string, d: string, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'path', attrs: { d, ...extra }, cls,
});

export const polygon = (key: string, pts: ReadonlyArray<readonly [number, number]>, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'polygon', attrs: { points: pts.map(([x, y]) => `${x},${y}`).join(' '), ...extra }, cls,
});

export const polyline = (key: string, pts: ReadonlyArray<readonly [number, number]>, cls = '', extra: Record<string, string | number> = {}): Shape => ({
  key, tag: 'polyline', attrs: { points: pts.map(([x, y]) => `${x},${y}`).join(' '), ...extra }, cls,
});
