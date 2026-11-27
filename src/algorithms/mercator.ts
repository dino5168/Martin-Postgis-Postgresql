/** WGS84 semi-major axis used by EPSG:3857. */
export const R = 6378137;
/** Half the world width in EPSG:3857 metres (π·R). */
export const ORIGIN_SHIFT = Math.PI * R;
/** Latitude where the square Web Mercator world ends: atan(sinh(π)). */
export const MAX_LAT = (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI;

/**
 * EPSG:4326 (lon/lat degrees) → EPSG:3857 (metres); what ST_Transform(geom, 3857) does.
 *
 * Args:
 *   lon: Longitude in degrees.
 *   lat: Latitude in degrees, clamped to ±MAX_LAT.
 *
 * Returns:
 *   [x, y] in metres.
 */
export function toMercator(lon: number, lat: number): [number, number] {
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + phi / 2))];
}

/** EPSG:3857 → EPSG:4326. */
export function fromMercator(x: number, y: number): [number, number] {
  return [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];
}

/**
 * Tile containing a lon/lat at zoom z, in XYZ (y down from the north edge) scheme.
 *
 * Returns:
 *   [x, y] tile indices.
 */
export function lonLatToTile(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const [mx, my] = toMercator(lon, lat);
  const x = Math.floor(((mx + ORIGIN_SHIFT) / (2 * ORIGIN_SHIFT)) * n);
  const y = Math.floor(((ORIGIN_SHIFT - my) / (2 * ORIGIN_SHIFT)) * n);
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))];
}

/**
 * Same box as PostGIS ST_TileEnvelope(z, x, y) with the default 3857 bounds.
 *
 * Args:
 *   margin: Fraction of tile size to expand on each side (ST_TileEnvelope's `margin`).
 *
 * Returns:
 *   [minX, minY, maxX, maxY] in EPSG:3857 metres.
 */
export function tileEnvelope(z: number, x: number, y: number, margin = 0): [number, number, number, number] {
  const size = (2 * ORIGIN_SHIFT) / 2 ** z;
  const minX = -ORIGIN_SHIFT + x * size;
  const maxY = ORIGIN_SHIFT - y * size;
  const m = size * margin;
  return [minX - m, maxY - size - m, minX + size + m, maxY + m];
}

/** Bing-style quadkey; each digit is the child quadrant chosen at that level. */
export function quadkey(z: number, x: number, y: number): string {
  let s = '';
  for (let i = z; i > 0; i--) {
    const mask = 1 << (i - 1);
    s += String((x & mask ? 1 : 0) + (y & mask ? 2 : 0));
  }
  return s;
}

/** Ground resolution (metres per pixel) at the equator for 256-px tiles. */
export const metersPerPixel = (z: number, tileSize = 256): number => (2 * ORIGIN_SHIFT) / (tileSize * 2 ** z);
