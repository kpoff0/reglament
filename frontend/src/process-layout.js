function flowRanks(nodes, edges) {
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) outgoing.get(edge.source)?.push(edge.target);
  const start = nodes.find((node) => node.kind === 'start');
  if (!start) return null;
  const ranks = new Map([[start.id, 0]]);
  const queue = [start.id];
  for (let index = 0; index < queue.length; index += 1) {
    const source = queue[index];
    for (const target of outgoing.get(source) || []) {
      if (ranks.has(target)) continue;
      ranks.set(target, ranks.get(source) + 1);
      queue.push(target);
    }
  }
  return ranks.size === nodes.length ? ranks : null;
}

// Fit the complete process into the viewport. Dense processes wrap in reading order.
export function processLayout(nodes, availableWidth = 1000, availableHeight = 370, edges = null) {
  const width = Math.max(100, availableWidth);
  const height = Math.max(100, availableHeight);
  const actors = [...new Set(nodes.map((node) => node.actor || 'Участник не указан'))];
  const count = Math.max(1, nodes.length);
  const labelWidth = Math.min(110, width * .16);
  const cap = 34;
  const gap = 14;
  const ranks = edges ? flowRanks(nodes, edges) : null;
  const columns = ranks ? Math.max(...ranks.values()) + 1 : count;
  const singleWidth = (width - labelWidth - cap * 2 - gap * (columns - 1) - 12) / columns;
  const laneRows = actors.map((actor) => {
    const groups = new Map();
    for (const node of nodes.filter((item) => item.actor === actor)) {
      const rank = ranks?.get(node.id) ?? node.id;
      groups.set(rank, (groups.get(rank) || 0) + 1);
    }
    return Math.max(1, ...groups.values());
  });
  const totalRows = laneRows.reduce((total, rows) => total + rows, 0);
  const compact = singleWidth < (edges ? 76 : 108) || (height - 24) / Math.max(1, totalRows) < 52;
  const positions = [];
  const lanes = [];
  let nodeWidth, nodeHeight, laneHeight, fontSize;
  if (!compact) {
    nodeWidth = Math.min(276, singleWidth);
    laneHeight = (height - 24) / Math.max(1, totalRows);
    nodeHeight = Math.min(112, laneHeight - 22);
    fontSize = Math.max(10, Math.min(15, nodeWidth / 10));
    let top = 12;
    actors.forEach((actor, index) => {
      lanes.push({ actor, top, height: laneRows[index] * laneHeight });
      top += laneRows[index] * laneHeight;
    });
    const used = new Map();
    nodes.forEach((node, index) => {
      const column = ranks?.get(node.id) ?? index;
      const laneIndex = actors.indexOf(node.actor || 'Участник не указан');
      const key = `${laneIndex}:${column}`;
      const row = used.get(key) || 0;
      used.set(key, row + 1);
      positions.push({ ...node, x: labelWidth + cap + column * (nodeWidth + gap),
        y: lanes[laneIndex].top + row * laneHeight + (laneHeight - nodeHeight) / 2,
        width: nodeWidth, height: nodeHeight, direction: 1 });
    });
  } else {
    const side = edges ? 12 : cap;
    const gridWidth = width - side * 2;
    const gridHeight = height - 24;
    let best = null;
    for (let columns = 1; columns <= count; columns += 1) {
      const rows = Math.ceil(count / columns);
      const columnGap = Math.min(gap, gridWidth / columns / 4);
      const rowGap = Math.min(20, gridHeight / rows / 4);
      const widthPerNode = Math.min(276, (gridWidth - columnGap * (columns - 1)) / columns);
      const heightPerNode = Math.min(112, (gridHeight - rowGap * (rows - 1)) / rows);
      const score = Math.min(widthPerNode / 84, heightPerNode / 48);
      if (!best || score > best.score) best = { columns, columnGap, rowGap, widthPerNode, heightPerNode, score };
    }
    const { columns, columnGap, rowGap, widthPerNode, heightPerNode } = best;
    nodeWidth = widthPerNode;
    nodeHeight = heightPerNode;
    fontSize = Math.max(8, Math.min(14, nodeWidth / 10, nodeHeight / 6));
    laneHeight = nodeHeight + rowGap;
    nodes.forEach((node, index) => {
      const row = Math.floor(index / columns);
      const direction = row % 2 ? -1 : 1;
      const column = direction === 1 ? index % columns : columns - 1 - index % columns;
      positions.push({ ...node, x: side + column * (nodeWidth + columnGap), y: 12 + row * laneHeight,
        width: nodeWidth, height: nodeHeight, direction, row });
    });
  }
  const centerY = (node) => node.y + node.height / 2;
  const inputX = (node) => node.direction === 1 ? node.x : node.x + node.width;
  const outputX = (node) => node.direction === 1 ? node.x + node.width : node.x;
  const links = [];
  let start = null, end = null;
  const routed = [];
  if (edges) {
    const positionsById = new Map(positions.map((node) => [node.id, node]));
    for (const edge of edges) {
      const source = positionsById.get(edge.source), target = positionsById.get(edge.target);
      if (!source || !target) continue;
      const ys = centerY(source), yt = centerY(target);
      if (source.x === target.x) {
        const x = source.x + source.width;
        routed.push({ ...edge, d: `M ${x} ${ys} H ${x + 8} V ${yt} H ${x + 3}`, x: x + 8, y: (ys + yt) / 2 });
        continue;
      }
      const [xs, xt] = source.x <= target.x ? [source.x + source.width, target.x - 3] : [source.x, target.x + target.width + 3];
      const x = (xs + xt) / 2;
      const skip = Math.abs(xs - xt) > nodeWidth * .65 || (compact && source.row !== target.row);
      if (skip) {
        const from = source.x + source.width / 2, to = target.x + target.width / 2;
        const y = Math.max(3, Math.min(source.y, target.y) - 7);
        routed.push({ ...edge, d: `M ${from} ${source.y} V ${y} H ${to} V ${target.y - 2}`, x: (from + to) / 2, y: y - 2 });
      } else {
        routed.push({ ...edge, d: `M ${xs} ${ys} H ${x} V ${yt} H ${xt}`, x, y: (ys + yt) / 2 - 4 });
      }
    }
  } else if (positions.length) {
    const first = positions[0], last = positions.at(-1);
    start = { x: inputX(first) - 20, y: centerY(first) };
    end = { x: outputX(last) + last.direction * 20, y: centerY(last) };
    links.push(`M ${start.x + 8} ${start.y} H ${inputX(first) - 2}`);
    positions.slice(1).forEach((node, index) => {
      const previous = positions[index];
      const from = outputX(previous), to = inputX(node);
      if (compact && previous.row !== node.row) {
        const outside = from + previous.direction * 11;
        links.push(`M ${from} ${centerY(previous)} H ${outside} V ${centerY(node)} H ${to + node.direction * -2}`);
      } else {
        const middle = (from + to) / 2;
        links.push(`M ${from} ${centerY(previous)} H ${middle} V ${centerY(node)} H ${to - node.direction * 2}`);
      }
    });
    links.push(`M ${outputX(last)} ${centerY(last)} H ${end.x - last.direction * 8}`);
  }
  return { actors, lanes, compact, dense: nodeWidth < 76 || nodeHeight < 42, labelWidth, laneHeight, nodeWidth, nodeHeight, positions,
    height, width, links, routed, fontSize, start, end };
}
