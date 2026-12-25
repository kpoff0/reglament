import assert from 'node:assert/strict';
import test from 'node:test';
import ELK from 'elkjs/lib/elk.bundled.js';
import { layoutProcess, roundedProcessPath } from './process-layout.js';

const elk = new ELK();

test('ELK fits a large legacy sequence into a finite graph without dropping operations', async () => {
  const nodes = Array.from({ length: 105 }, (_, index) => ({ id: `step-${index}`, actor: 'Сотрудник' }));
  for (const flowchart of [false, true]) {
    const layout = await layoutProcess(elk, nodes, null, flowchart);
    assert.equal(layout.positions.length, 105);
    assert.equal(layout.routed.length, 104);
    assert.ok(layout.positions.every(({ x, y, width, height }) => Number.isFinite(x) && Number.isFinite(y) && width > 0 && height > 0));
    assert.ok(layout.routed.every((edge) => roundedProcessPath(edge.points).startsWith('M ')));
  }
});

test('both layouts preserve a conditional return and the two paths out of the decision', async () => {
  const nodes = [
    { id: 'start', actor: 'Координатор' }, { id: 'review', actor: 'LLM (проект)' },
    { id: 'decision', actor: 'LLM (проект)' }, { id: 'clarify', actor: 'Координатор' },
    { id: 'end', actor: 'Инженер' },
  ];
  const edges = [
    { source: 'start', target: 'review' }, { source: 'review', target: 'decision' },
    { source: 'decision', target: 'clarify', label: 'Не хватает данных' },
    { source: 'clarify', target: 'review' },
    { source: 'decision', target: 'end', label: 'Данных достаточно' },
  ];
  const lanes = await layoutProcess(elk, nodes, edges, false);
  assert.deepEqual(lanes.lanes.map((lane) => lane.actor), ['Координатор', 'LLM (проект)', 'Инженер']);
  const flow = await layoutProcess(elk, nodes, edges, true);
  assert.equal(flow.lanes.length, 0);
  assert.ok(flow.positions.find((node) => node.id === 'start').y < flow.positions.find((node) => node.id === 'end').y);
  for (const result of [lanes, flow]) {
    assert.deepEqual(result.routed.filter((edge) => edge.returning).map((edge) => edge.source), ['clarify']);
    const branches = result.routed.filter((edge) => edge.source === 'decision');
    assert.deepEqual(branches.map((edge) => edge.label), ['Не хватает данных', 'Данных достаточно']);
    assert.notEqual(roundedProcessPath(branches[0].points), roundedProcessPath(branches[1].points));
  }
});

test('parallel branches keep their separate lanes and meet again after both operations', async () => {
  const nodes = [
    { id: 'split', actor: 'Система', kind: 'parallel' },
    { id: 'invoice', actor: 'Бухгалтерия' },
    { id: 'dispatch', actor: 'Склад' },
    { id: 'join', actor: 'Система', kind: 'parallel' },
  ];
  const edges = [
    { source: 'split', target: 'invoice' }, { source: 'split', target: 'dispatch' },
    { source: 'invoice', target: 'join' }, { source: 'dispatch', target: 'join' },
  ];
  for (const flowchart of [false, true]) {
    const layout = await layoutProcess(elk, nodes, edges, flowchart);
    const { split, invoice, dispatch, join } = Object.fromEntries(layout.positions.map((node) => [node.id, node]));
    const direction = flowchart ? 'y' : 'x';
    const across = flowchart ? 'x' : 'y';
    assert.ok(split[direction] < Math.min(invoice[direction], dispatch[direction]));
    assert.ok(join[direction] > Math.max(invoice[direction], dispatch[direction]));
    assert.notEqual(invoice[across], dispatch[across]);
    assert.equal(layout.routed.length, 4);
    assert.ok(layout.routed.every((edge) => !edge.returning));
  }
});
