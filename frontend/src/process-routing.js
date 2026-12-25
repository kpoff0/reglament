export function reaches(outgoing, from, to) {
  const pending = [from];
  const seen = new Set(pending);
  while (pending.length) {
    for (const target of outgoing.get(pending.pop()) || []) {
      if (target === to) return true;
      if (seen.has(target)) continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return false;
}

function tracksBetween(start, end, spacing, leadingSpace = 4) {
  const middle = (start + end) / 2;
  const first = Math.min(start + leadingSpace, middle);
  const last = Math.max(end - 4, middle);
  const count = Math.floor((last - first) / spacing) + 1;
  const center = (first + last) / 2;
  return Array.from({ length: count }, (_, index) => center + (index - (count - 1) / 2) * spacing);
}

function trackFor(used, candidates, from, to, preferred, spacing) {
  const left = Math.min(from, to), right = Math.max(from, to);
  let best;
  for (const coordinate of candidates) {
    const clashes = used.filter((line) => Math.abs(line.coordinate - coordinate) < spacing
      && line.left < right + 5 && line.right > left - 5).length;
    const score = clashes * 200 + Math.abs(coordinate - preferred);
    if (!best || score < best.score) best = { coordinate, score };
  }
  used.push({ coordinate: best.coordinate, left, right });
  return best.coordinate;
}

export function routeProcessEdges(positions, edges, ranks, outgoing, width, height, leftInset, compact) {
  if (!positions.length) return [];
  const byId = new Map(positions.map((node) => [node.id, node]));
  const rows = [...new Set(positions.map((node) => node.y))].sort((a, b) => a - b);
  const columns = [...new Set(positions.map((node) => node.x))].sort((a, b) => a - b);
  const boxWidth = positions[0].width;
  const boxHeight = Math.max(...positions.map((node) => node.height));
  const horizontal = [], vertical = [];
  const groups = new Map();
  const port = (node, side, count) => {
    const key = `${node.id}:${side}`;
    const index = groups.get(key) || 0;
    groups.set(key, index + 1);
    return node.x + node.width * (.3 + .4 * (index + 1) / (count + 1));
  };
  const rowTracks = (node, side) => {
    const row = rows.indexOf(node.y);
    return side === 'top'
      ? tracksBetween(row > 0 ? rows[row - 1] + boxHeight : 0, node.y, 13, 13)
      : tracksBetween(node.y + boxHeight, rows[row + 1] ?? height, 13, 13);
  };
  const valid = edges.filter(({ source, target }) => byId.has(source) && byId.has(target));
  const incomingCount = new Map();
  for (const edge of valid) incomingCount.set(edge.target, (incomingCount.get(edge.target) || 0) + 1);

  return valid.map((edge) => {
    const source = byId.get(edge.source), target = byId.get(edge.target);
    const returning = ranks?.get(edge.source) > ranks?.get(edge.target) && reaches(outgoing, edge.target, edge.source);
    const sameRow = source.y === target.y;
    const goingRight = source.x < target.x;
    const from = goingRight ? source.x + boxWidth : source.x;
    const to = goingRight ? target.x - 1 : target.x + boxWidth + 1;
    const centerY = source.y + boxHeight / 2;
    if (sameRow && !edge.label && !returning && Math.abs(from - to) < Math.min(boxWidth, 34)) {
      const direction = goingRight ? 1 : -1;
      const inset = compact ? (boxWidth - 72) / 2 : 0;
      const y = compact ? source.y + 36 : centerY;
      return { ...edge, returning, d: `M ${from - direction * inset} ${y} H ${to + direction * inset}` };
    }

    const sourceSide = sameRow ? 'top' : source.y < target.y ? 'bottom' : 'top';
    const targetSide = sameRow ? 'top' : source.y < target.y ? 'top' : 'bottom';
    const xs = port(source, sourceSide, (outgoing.get(source.id)?.length || 0) + (incomingCount.get(source.id) || 0));
    const xt = port(target, targetSide, (outgoing.get(target.id)?.length || 0) + (incomingCount.get(target.id) || 0));
    const ys = sourceSide === 'top' ? source.y : source.y + boxHeight;
    const yt = targetSide === 'top' ? target.y - 1 : target.y + boxHeight + 1;
    const nextRow = Math.abs(rows.indexOf(source.y) - rows.indexOf(target.y)) === 1;
    if (sameRow || nextRow) {
      const tracks = rowTracks(source, sourceSide);
      const preferred = returning ? tracks[0] : tracks.at(-1);
      const y = trackFor(horizontal, tracks, xs, xt, preferred, 10);
      return { ...edge, returning, d: `M ${xs} ${ys} V ${y} H ${xt} V ${yt}`, x: (xs + xt) / 2, y: y - 2 };
    }

    const columnTracks = [leftInset, ...columns.map((x) => x + boxWidth)]
      .flatMap((start, index) => tracksBetween(start, columns[index] ?? width, 5));
    const x = trackFor(vertical, columnTracks, ys, yt, (xs + xt) / 2, 4);
    const sourceTracks = rowTracks(source, sourceSide);
    const a = trackFor(horizontal, sourceTracks, xs, x, sourceTracks.at(-1), 10);
    const targetTracks = rowTracks(target, targetSide);
    const b = trackFor(horizontal, targetTracks, x, xt, targetTracks.at(-1), 10);
    const labelX = Math.abs(x - xs) >= Math.abs(xt - x) ? (xs + x) / 2 : (x + xt) / 2;
    const labelY = Math.abs(x - xs) >= Math.abs(xt - x) ? a : b;
    return { ...edge, returning, d: `M ${xs} ${ys} V ${a} H ${x} V ${b} H ${xt} V ${yt}`, x: labelX, y: labelY - 2 };
  });
}
