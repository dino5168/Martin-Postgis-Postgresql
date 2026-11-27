type Child = Node | string | null | undefined | false;

/**
 * Minimal hyperscript helper.
 *
 * Args:
 *   tag: HTML tag name.
 *   props: Attributes; keys starting with `on` become event listeners.
 *   children: Nodes or strings appended in order; falsy values are skipped.
 *
 * Returns:
 *   The created element.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | number | boolean | EventListener> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (typeof v === 'boolean') { if (v) el.setAttribute(k, ''); }
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/**
 * Wrap authored (trusted, static) HTML prose in a styled container.
 *
 * Args:
 *   html: Chapter prose written in this repository, never user input.
 *
 * Returns:
 *   A `div.prose` element.
 */
export function prose(html: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'prose';
  el.innerHTML = html;
  return el;
}

/** Disposers registered by the current page; the router runs them on navigation. */
const disposers: Array<() => void> = [];

export function onDispose(fn: () => void): void {
  disposers.push(fn);
}

export function disposeAll(): void {
  while (disposers.length > 0) disposers.pop()?.();
}
