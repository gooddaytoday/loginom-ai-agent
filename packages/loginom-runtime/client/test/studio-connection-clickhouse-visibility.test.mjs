import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const connectionId = 'c0000000-0000-4000-8000-000000000001';
const otherId = 'c0000000-0000-4000-8000-000000000002';

async function visibility({ current, other }) {
  const f = createStudioFixture({ readOnly: true });
  const base = f.addElement(f.document.body, 'div');
  const canvas = f.addElement(base, 'div', { tid: 'MF;TF-1;ModelForm;cmpDiagram' });
  const view = f.addElement(base, 'div', { tid: 'MF;TF-1;ModelForm;pnlConnections' });
  const provider = 'bg-vendor-icon-clickhousedbconnection';
  const leaf = id => ({ data: { modelNode: { Guid: id, IconCls: provider } }, isLeaf: () => true });
  const branch = (text, children) => ({
    data: { text }, childNodes: children, isLeaf: () => false, isExpanded() { return this.expanded; },
    isLoaded() { return this.loaded === true; }, expand() { this.expanded = this.loaded = true; },
    collapse() { this.expanded = false; }, expanded: false,
  });
  const local = branch('Текущий модуль', [leaf(current ? connectionId : otherId)]);
  const source = branch('Source module', [leaf(other ? connectionId : otherId)]);
  const packages = branch('Package', [source]);
  const root = { childNodes: [local, packages], isLoaded: () => true };
  const makePanel = () => ({
    collapsed: true,
    expand() { this.collapsed = false; },
    collapse() { this.collapsed = true; },
  });
  const accordion = makePanel(), section = makePanel();
  const model = f.controller.FController, store = { getRoot: () => root };
  model.FView.el.dom = base;
  model.FDiagram = { FmxGraph: { container: canvas } };
  model.Items = { pnlConnections: { el: { dom: view }, getStore: () => store },
    pnlConnectionsContainer: section, pnlVendorsAccordeon: accordion };
  let clock = Date.now();
  f.globals.Date = { now: () => clock };
  f.page.waitForTimeout = async ms => { clock += ms; };
  f.page.evaluateHandle = async expression => {
    const dispatch = runInNewContext(expression, f.globals);
    return { evaluate: async (cb, arg) => structuredClone(await cb(dispatch, arg)), dispose: async () => {} };
  };
  const op = findStudioOp('dock_connection_clickhouse');
  const opId = 'ch-visibility';
  const prepared = op.prepare({
    operation_id: opId, document_id: 'doc-1', workflow_id: 'wf-1', action: 'inspect_visibility', connection_id: connectionId,
  }, f.workspaceContext);
  const code = op.browserCode({ ...prepared.browserTask, operationId: opId, deadline: clock + 15000 });
  const result = await Function('page', 'return ' + code)(f.page);
  if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output, 'output');
  op.validateReceipt(prepared, result);
  assert.equal(accordion.collapsed, true);
  assert.equal(section.collapsed, true);
  assert.ok([local, source, packages].every(record => !record.expanded));
  return result;
}

test('reads visibility of one ClickHouse GUID in both scenario palette branches', async () => {
  for (const [current, other] of [[false, false], [false, true], [true, true]]) {
    const result = await visibility({ current, other });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.visibility, { current_module: current, other_module: other });
    assert.equal(result.effect_possible, false);
  }
});
