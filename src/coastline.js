/**
 * Coastline -> sea polygon.
 *
 * OSM has no polygon for the sea. It only has `natural=coastline` ways, always
 * drawn with land on the left and water on the right. To fill the sea we join
 * those ways into lines, cut them at the bbox, and close each line along the
 * bbox edge on its water side.
 *
 * Browser-safe: the picker imports this through geometry.js.
 */

const key = ([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`;

/** Join ways end-to-start. Direction carries meaning, so never reverse one. */
function joinLines(ways) {
  const byStart = new Map(ways.map((w) => [key(w[0]), w]));
  const ends = new Set(ways.map((w) => key(w[w.length - 1])));
  const used = new Set();
  const lines = [];

  const follow = (first) => {
    const line = [...first];
    used.add(first);
    for (;;) {
      const next = byStart.get(key(line[line.length - 1]));
      if (!next || used.has(next)) break;
      used.add(next);
      for (let i = 1; i < next.length; i++) line.push(next[i]);
    }
    lines.push(line);
  };

  // Open lines first, from their true start; whatever remains is closed rings.
  for (const w of ways) if (!used.has(w) && !ends.has(key(w[0]))) follow(w);
  for (const w of ways) if (!used.has(w)) follow(w);
  return lines;
}

/** Part of segment a-b inside the box as [t0, t1], or null (Liang-Barsky). */
function clipSegment([ax, ay], [bx, by], [s, w, n, e]) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [[-dx, ax - w], [dx, e - ax], [-dy, ay - s], [dy, n - ay]]) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) {
      t0 = Math.max(t0, q / p);
    } else {
      t1 = Math.min(t1, q / p);
    }
  }
  return t0 < t1 ? [t0, t1] : null;
}

/** Position along the box edge, clockwise from the south-west corner, 0..4. */
function edgePosition([x, y], [s, w, n, e]) {
  const u = (x - w) / (e - w);
  const v = (y - s) / (n - s);
  const distances = [u, 1 - v, 1 - u, v];
  const side = distances.indexOf(Math.min(...distances));
  return side + [v, u, 1 - v, 1 - u][side];
}

/**
 * Rings covering the sea inside `bbox` ([south, west, north, east]): sea areas
 * clockwise, islands counter-clockwise, ready to be one polygon's coordinates.
 *
 * Returns [] when there is no coast, or when a line stops inside the box. Then
 * the data is incomplete, and guessing could flood the land.
 */
export function seaRings(ways, bbox) {
  const [s, w, n, e] = bbox;
  const corners = [[w, s], [w, n], [e, n], [e, s]];
  const inside = ([x, y]) => x > w && x < e && y > s && y < n;

  const rings = [];
  const pieces = [];   // lines crossing the box, each from edge to edge

  for (const line of joinLines(ways)) {
    const closed = line.length > 3 && key(line[0]) === key(line[line.length - 1]);

    let points = line;
    if (closed) {
      const outside = line.findIndex((p) => !inside(p));
      if (outside === -1) {
        rings.push(line);
        continue;
      }
      // Start outside the box, so no piece is split at the ring's seam.
      points = [...line.slice(outside, -1), ...line.slice(0, outside + 1)];
    } else if (inside(line[0]) || inside(line[line.length - 1])) {
      return [];
    }

    let piece = null;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const range = clipSegment(a, b, bbox);
      if (!range) continue;
      const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (!piece) piece = [at(range[0])];
      piece.push(range[1] === 1 ? b : at(range[1]));
      if (!inside(b)) {
        pieces.push(piece);
        piece = null;
      }
    }
  }

  if (!pieces.length) {
    // Islands only: everything around them is sea.
    const area = (r) => r.reduce((sum, [x, y], i) => {
      const [x2, y2] = r[(i + 1) % r.length];
      return sum + (x - w) * (y2 - s) - (x2 - w) * (y - s);
    }, 0);
    if (rings.length && rings.every((r) => area(r) > 0)) {
      rings.push([...corners, corners[0]]);
    }
    return rings;
  }

  // Leaving the box, water is on the right, which is clockwise along the edge.
  // So walk clockwise to the next line that enters, and carry on along it.
  const open = pieces.map((points) => ({
    points,
    start: edgePosition(points[0], bbox),
    end: edgePosition(points[points.length - 1], bbox),
  }));
  const ahead = (from, to) => (to - from + 4) % 4;

  while (open.length) {
    const first = open.pop();
    const ring = [...first.points];
    let end = first.end;
    for (;;) {
      let next = first;
      for (const p of open) {
        if (ahead(end, p.start) < ahead(end, next.start)) next = p;
      }
      const distance = ahead(end, next.start);
      for (let c = Math.floor(end) + 1; c < end + distance; c++) ring.push(corners[c % 4]);
      if (next === first) break;
      open.splice(open.indexOf(next), 1);
      for (const p of next.points) ring.push(p);
      end = next.end;
    }
    ring.push(ring[0]);
    rings.push(ring);
  }
  return rings;
}
