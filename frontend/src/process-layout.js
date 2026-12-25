import { reaches, routeProcessEdges } from './process-routing.js';

export const LLM_REVIEW_ACTOR = 'LLM (проект)';

const laneInset = 118;
const edgeId = (edge) => `${edge.source}:${edge.target}`;

function lanePositions(positions) {
  const laneRow = Math.max(...positions.map((node) => node.height)) + 40;
  const actors = [...new Set(positions.map((node) => node.actor))];
  const lanes = [];
  let top = 14;
  for (const actor of actors) {
    const laneNodes = positions.filter((node) => node.actor === actor);
    const used = new Map();
    for (const node of laneNodes) {
      const column = Math.round(node.x);
      const row = used.get(column) || 0;
      node.x += laneInset;
      node.y = top + row * laneRow + 20;
      used.set(column, row + 1);
    }
    const height = Math.max(...used.values()) * laneRow;
    lanes.push({ actor, top, height });
    top += height;
  }
  const width = Math.max(...positions.map((node) => node.x + node.width)) + 42;
  return { lanes, width, height: top + 14 };
}

function labeledEdge(edge) {
  const label = edge.label?.length > 32 ? edge.label.slice(0, 31) + '…' : edge.label;
  return { id: edgeId(edge), sources: [`${edge.source}:out`], targets: [`${edge.target}:in`],
    ...(label ? { labels: [{ id: `${edgeId(edge)}:label`, text: label, width: label.length * 7 + 10, height: 19 }] } : {}) };
}

export async function layoutProcess(elk, nodes, edges, flowchart, detailed = false) {
  if (!nodes.length) return { positions: [], routed: [], lanes: [] };
  const ids = new Set(nodes.map((node) => node.id));
  const links = (edges || nodes.slice(1).map((node, index) => ({ source: nodes[index].id, target: node.id })))
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const side = flowchart ? { input: 'NORTH', output: 'SOUTH' } : { input: 'WEST', output: 'EAST' };
  const arranged = await elk.layout({
    id: 'process',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': flowchart ? 'DOWN' : 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.spacing.nodeNode': flowchart ? '70' : '36',
      'elk.layered.spacing.nodeNodeBetweenLayers': '72',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
    children: nodes.map((node) => ({
      id: node.id, width: detailed ? 232 : 144, height: detailed && !node.hasDescription ? 100 : 112,
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' },
      ports: [{ id: `${node.id}:in`, layoutOptions: { 'elk.port.side': side.input } },
        { id: `${node.id}:out`, layoutOptions: { 'elk.port.side': side.output } }],
    })),
    edges: links.map(labeledEdge),
  });
  const actorById = new Map(nodes.map((node) => [node.id, node.actor]));
  const positions = arranged.children.map(({ id, x, y, width, height }) => ({ id, x, y, width, height, actor: actorById.get(id) }));
  const ranks = new Map(positions.map((node) => [node.id, flowchart ? node.y : Math.round(node.x)]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  links.forEach((edge) => outgoing.get(edge.source).push(edge.target));

  if (!flowchart) {
    const { lanes, width, height } = lanePositions(positions);
    const routed = routeProcessEdges(positions, links, ranks, outgoing, width, height, laneInset).map((edge) =>
      ({ ...edge, points: pathPoints(edge.d) }));
    return { positions, lanes: lanes.map((lane) => ({ ...lane, width })), routed };
  }

  const geometryById = new Map((arranged.edges || []).map((edge) => [edge.id, edge]));
  const routed = links.map((edge) => {
    const geometry = geometryById.get(edgeId(edge));
    const segment = geometry?.sections?.[0];
    const points = segment ? [segment.startPoint, ...(segment.bendPoints || []), segment.endPoint] : [];
    const label = geometry?.labels?.[0];
    const returning = ranks.get(edge.source) >= ranks.get(edge.target) && reaches(outgoing, edge.target, edge.source);
    return { ...edge, points, returning, x: (label?.x ?? 0) + (label?.width ?? 0) / 2, y: (label?.y ?? 0) + (label?.height ?? 0) / 2 };
  });
  return { positions, lanes: [], routed };
}

function pathPoints(path) {
  const points = [];
  for (const [, command, x, y] of path.matchAll(/([MHV]) ([\d.eE+-]+)(?: ([\d.eE+-]+))?/g)) {
    const previous = points.at(-1);
    if (command === 'M') points.push({ x: Number(x), y: Number(y) });
    else if (command === 'H') points.push({ x: Number(x), y: previous.y });
    else points.push({ x: previous.x, y: Number(x) });
  }
  return points;
}

export function roundedProcessPath(points) {
  const path = points.filter((point, index) => !index || point.x !== points[index - 1].x || point.y !== points[index - 1].y);
  if (path.length < 2) return '';
  let result = `M ${path[0].x} ${path[0].y}`;
  for (let index = 1; index < path.length - 1; index += 1) {
    const [previous, point, next] = path.slice(index - 1, index + 2);
    const incoming = Math.hypot(point.x - previous.x, point.y - previous.y);
    const outgoing = Math.hypot(point.x - next.x, point.y - next.y);
    const radius = Math.min(10, incoming / 2, outgoing / 2);
    const before = { x: point.x + (previous.x - point.x) * radius / incoming, y: point.y + (previous.y - point.y) * radius / incoming };
    const after = { x: point.x + (next.x - point.x) * radius / outgoing, y: point.y + (next.y - point.y) * radius / outgoing };
    result += ` L ${before.x} ${before.y} Q ${point.x} ${point.y} ${after.x} ${after.y}`;
  }
  return result + ` L ${path.at(-1).x} ${path.at(-1).y}`;
}
