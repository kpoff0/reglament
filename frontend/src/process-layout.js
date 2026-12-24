// Fit the complete process into the viewport. Dense processes wrap in reading order.
export function processLayout(nodes, availableWidth = 1000, availableHeight = 370) {
  const width = Math.max(100, availableWidth);
  const height = Math.max(100, availableHeight);
  const actors = [...new Set(nodes.map((node) => node.actor || 'Участник не указан'))];
  const count = Math.max(1, nodes.length);
  const labelWidth = Math.min(110, width * .16);
  const cap = 34;
  const gap = 14;
  const singleWidth = (width - labelWidth - cap * 2 - gap * (count - 1) - 12) / count;
  const compact = singleWidth < 108 || actors.length > 4;
  const positions = [];
  const lanes = [];
  let nodeWidth, nodeHeight, laneHeight, fontSize;
  if (!compact) {
    nodeWidth = Math.min(276, singleWidth);
    laneHeight = (height - 24) / Math.max(1, actors.length);
    nodeHeight = Math.min(112, laneHeight - 22);
    fontSize = Math.max(10, Math.min(15, nodeWidth / 10));
    actors.forEach((actor, index) => lanes.push({ actor, top: 12 + index * laneHeight, height: laneHeight }));
    nodes.forEach((node, index) => positions.push({
      ...node, x: labelWidth + cap + index * (nodeWidth + gap),
      y: 12 + actors.indexOf(node.actor || 'Участник не указан') * laneHeight + (laneHeight - nodeHeight) / 2,
      width: nodeWidth, height: nodeHeight, direction: 1,
    }));
  } else {
    const columns = Math.min(count, Math.max(1, Math.ceil(Math.sqrt(count * width / height * .7))));
    const rows = Math.ceil(count / columns);
    const rowGap = 20;
    nodeWidth = Math.min(276, (width - cap * 2 - gap * (columns - 1)) / columns);
    nodeHeight = Math.min(112, (height - 24 - rowGap * (rows - 1)) / rows);
    fontSize = Math.max(8, Math.min(14, nodeWidth / 10, nodeHeight / 6));
    laneHeight = nodeHeight + rowGap;
    nodes.forEach((node, index) => {
      const row = Math.floor(index / columns);
      const direction = row % 2 ? -1 : 1;
      const column = direction === 1 ? index % columns : columns - 1 - index % columns;
      positions.push({ ...node, x: cap + column * (nodeWidth + gap), y: 12 + row * laneHeight,
        width: nodeWidth, height: nodeHeight, direction, row });
    });
  }
  const centerY = (node) => node.y + node.height / 2;
  const inputX = (node) => node.direction === 1 ? node.x : node.x + node.width;
  const outputX = (node) => node.direction === 1 ? node.x + node.width : node.x;
  const links = [];
  let start = null, end = null;
  if (positions.length) {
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
  return { actors, lanes, compact, labelWidth, laneHeight, nodeWidth, nodeHeight, positions,
    height, width, links, fontSize, start, end };
}
