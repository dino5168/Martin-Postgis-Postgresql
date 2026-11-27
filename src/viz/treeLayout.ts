export interface NodePos {
  x: number;
  y: number;
  depth: number;
}

/**
 * Tidy-enough tree layout: leaves evenly spaced, parents centred over children.
 *
 * Args:
 *   root: Root id.
 *   children: Child ids of a node (empty for leaves).
 *   width: Available width; leaves spread across it.
 *   top: y of the root row.
 *   rowGap: Vertical distance between levels.
 *
 * Returns:
 *   Centre position per node id.
 */
export function layoutTree(root: number, children: (id: number) => number[], width: number, top: number, rowGap: number): Map<number, NodePos> {
  const pos = new Map<number, NodePos>();
  const leaves: number[] = [];
  const depthOf = new Map<number, number>();
  const walk = (id: number, d: number): void => {
    depthOf.set(id, d);
    const cs = children(id);
    if (cs.length === 0) leaves.push(id);
    cs.forEach((c) => walk(c, d + 1));
  };
  walk(root, 0);
  const slot = width / Math.max(1, leaves.length);
  leaves.forEach((id, i) => pos.set(id, { x: slot * (i + 0.5), y: top + (depthOf.get(id) ?? 0) * rowGap, depth: depthOf.get(id) ?? 0 }));
  const place = (id: number): number => {
    const known = pos.get(id);
    if (known) return known.x;
    const xs = children(id).map(place);
    const x = xs.reduce((a, b) => a + b, 0) / xs.length;
    pos.set(id, { x, y: top + (depthOf.get(id) ?? 0) * rowGap, depth: depthOf.get(id) ?? 0 });
    return x;
  };
  place(root);
  return pos;
}
