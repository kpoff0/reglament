import assert from 'node:assert/strict';
import test from 'node:test';
import { processLayout } from './process-layout.js';
import { routeProcessEdges } from './process-routing.js';

test('90 blocks in a narrow comparison pane stay inside the diagram with positive dimensions', () => {
  const nodes = Array.from({ length: 90 }, (_, index) => ({ id: `step-${index}`, actor: 'Сотрудник' }));
  const edges = nodes.slice(1).map((node, index) => ({ source: nodes[index].id, target: node.id, label: '' }));
  for (const connections of [edges, null]) {
    const layout = processLayout(nodes, 266, 180, connections);
    assert.equal(layout.positions.length, 90);
    assert.equal(layout.dense, true);
    for (const block of layout.positions) {
      assert.ok(block.width > 0 && block.height > 0);
      assert.ok(block.x >= 0 && block.y >= 0);
      assert.ok(block.x + block.width <= layout.width && block.y + block.height <= layout.height);
    }
  }
});

test('a condition returns to the original operation and has a separate onward route', () => {
  const nodes = [
    { id: 'start', kind: 'start', actor: 'Координатор' },
    { id: 'prepare', kind: 'task', actor: 'Координатор' },
    { id: 'review', kind: 'task', actor: 'LLM (проект)' },
    { id: 'decision', kind: 'decision', actor: 'LLM (проект)' },
    { id: 'handle', kind: 'task', actor: 'Инженер' },
    { id: 'end', kind: 'end', actor: 'Инженер' },
  ];
  const edges = [
    { source: 'start', target: 'prepare' },
    { source: 'prepare', target: 'review' },
    { source: 'review', target: 'decision' },
    { source: 'decision', target: 'prepare', label: 'Нужна доработка' },
    { source: 'decision', target: 'handle', label: 'Проверка пройдена' },
    { source: 'handle', target: 'end' },
  ];
  for (const width of [1000, 330]) {
    const layout = processLayout(nodes, width, 370, edges);
    const returns = layout.routed.filter((edge) => edge.returning);
    assert.equal(returns.length, 1);
    assert.equal(returns[0].target, 'prepare');
    assert.equal(returns[0].label, 'Нужна доработка');
    assert.ok(returns[0].y >= 10);
    assert.equal(layout.routed.find((edge) => edge.target === 'handle').returning, false);
  }
});

test('overlapping branches use separate ports and tracks', () => {
  const positions = ['condition', 'step-a', 'step-b'].map((id, index) => ({
    id, x: 20 + 150 * index, y: 54, width: 130, height: 66,
  }));
  const edges = [
    { source: 'condition', target: 'step-a', label: 'Не хватает данных' },
    { source: 'condition', target: 'step-b', label: 'Данных достаточно' },
  ];
  const [first, second] = routeProcessEdges(positions, edges, null, new Map([['condition', ['step-a', 'step-b']]]), 470, 160, 0);
  assert.ok(Math.abs(first.y - second.y) >= 10);
  assert.notEqual(first.d.split(' V ')[0], second.d.split(' V ')[0]);
});
