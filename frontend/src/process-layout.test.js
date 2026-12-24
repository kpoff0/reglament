import assert from 'node:assert/strict';
import test from 'node:test';
import { processLayout } from './process-layout.js';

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
