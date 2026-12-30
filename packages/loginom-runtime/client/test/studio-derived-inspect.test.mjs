import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const tool = 'dock_derived_inspect';

function fixture(options) {
  const ui = createStudioFixture(options);
  ui.page.evaluate = async expression => structuredClone(await runInNewContext(expression, ui.globals));
  const { prefix } = ui.workspaceContext.studioWorkspace.metadata.workflowRef;
  const model = ui.controller.FController;
  const cardRoot = ui.addElement(ui.document.body, 'div');
  ui.card.el = { dom: cardRoot };
  const root = ui.addElement(cardRoot, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const states = new Map();
  const nodes = [];
  const links = [];
  const vendors = new Map();
  const selection = [];
  const graph = { container: root, view: { getState: cell => states.get(cell) }, getSelectionCells: () => selection };
  const button = (name, state) => ui.addElement(cardRoot, 'button', {
    tid: prefix + ';ModelForm;' + name, ext: state,
  });
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: nodes }, FLinks: { FCollection: links } };
  model.FModelUnit = { GetReferringVendorItem: async vendor => vendors.get(vendor) };
  class GenericNode {}
  class InheritedNode extends GenericNode {}
  class GenericInheritedNode extends InheritedNode {}
  class ExecuteNode extends InheritedNode {}
  class LoopNode extends ExecuteNode {}
  class ReferenceNode extends GenericNode {}
  class InheritanceLink {}
  class InheritancePort {}
  const classes = { GenericNode, InheritedNode, GenericInheritedNode, ExecuteNode, LoopNode, ReferenceNode };
  ui.globals.mx = { node: classes, link: { InheritanceLink } };

  function addNode(id, {
    type = 'GenericInheritedNode', label = 'Same caption', key = label, vendorId, modified,
    vendor = vendorId ? {} : undefined,
  } = {}) {
    if (vendorId) vendors.set(vendor, { VendorGuid: vendorId });
    const data = Object.freeze({ GlobalNodeID: 'global-' + id, Vendor: vendor, VendorModified: modified });
    const node = Object.assign(new classes[type](), {
      FGuid: id, FCell: {}, FLabel: { FRawValue: label, FCell: {} }, GetData: () => data,
    });
    const tid = prefix + ';Graph;' + key;
    states.set(node.FCell, { shape: { node: ui.addElement(root, 'g', { tid }) } });
    states.set(node.FLabel.FCell, { text: { node: ui.addElement(root, 'text', { tid: tid + ';Label', text: label }) } });
    nodes.push(node);
    return node;
  }
  function marker(node, suffix, tag = 'g', attrs) {
    const tid = states.get(node.FCell).shape.node.getAttribute('data-tid');
    return ui.addElement(root, tag, { tid: tid + ';' + suffix, attrs });
  }
  function line(base, target, { inheritance = true } = {}) {
    // Studio places the port cell under graph cells separate from the node cell.
    const endpoint = FNode => Object.assign(new InheritancePort(), {
      FNode, FCell: { parent: { parent: { parent: {} } } },
    });
    const FSourcePort = inheritance ? (base.FInheritanceOutputPort ??= endpoint(base)) : endpoint(base);
    const FTargetPort = inheritance ? (target.FInheritanceInputPort ??= endpoint(target)) : endpoint(target);
    const FCell = { source: FSourcePort.FCell, target: FTargetPort.FCell };
    links.push(Object.assign(inheritance ? new InheritanceLink() : {}, { FSourcePort, FTargetPort, FCell }));
    const key = node => states.get(node.FCell).shape.node.getAttribute('data-tid').slice((prefix + ';Graph;').length);
    const tid = prefix + ';Graph;' + key(base) + '|Inheritance|' + key(target) + '|Inheritance';
    const drawing = ui.addElement(root, 'path', { tid });
    states.set(FCell, { shape: { node: drawing } });
    return drawing;
  }
  const runtime = createActionRuntime({
    ...ui.workspaceContext,
    pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date })(ui.page),
  });
  let calls = 0;
  function run(nodeIds, fields = {}) {
    const op = findStudioOp(tool);
    assert.ok(op, 'operation must be registered in Dock');
    return runtime.runStudioOp(op, {
      operation_id: 'inspect-' + ++calls, document_id: 'doc-1', workflow_id: 'wf-1', node_ids: nodeIds, ...fields,
    });
  }
  return { ...ui, model, graph, nodes, links, root, prefix, states, selection, button, addNode, marker, line, run };
}

test('reads per-instance change and definition identity for identical captions in one snapshot', async () => {
  const ui = fixture({ readOnly: true });
  ui.addNode('waiting', { vendorId: 'v1', modified: true });
  ui.addNode('current', { vendorId: 'v2', modified: false });
  ui.addNode('unknown', { vendorId: 'v1' });

  const result = await ui.run(['current', 'waiting', 'unknown']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.equal(findStudioOp(tool).mutates_package, false);
  assert.deepEqual(result.output.nodes.map(n => [n.node_id, n.global_node_id, n.vendor_id, n.vendor_modified]), [
    ['current', 'global-current', 'v2', false],
    ['waiting', 'global-waiting', 'v1', true],
    ['unknown', 'global-unknown', 'v1', null],
  ]);
});

test('keeps the mixed snapshot when an external definition has no local item', async () => {
  const ui = fixture({ readOnly: true });
  const external = { Guid: '{External}' };
  const local = ui.addNode('local', { vendor: { Guid: 'different-guid' }, vendorId: 'v1', modified: false });
  const derived = ui.addNode('external', { label: 'External', vendor: external, modified: true });
  ui.line(local, derived);
  ui.marker(derived, 'InheritanceInfo');
  ui.marker(derived, 'Status', 'image', { href: 'images/status.svg' });
  const lookup = ui.model.FModelUnit.GetReferringVendorItem;
  ui.model.FModelUnit.GetReferringVendorItem = vendor => {
    if (vendor === external) throw Error('External vendor has no local item');
    return lookup(vendor);
  };

  const result = await ui.run(['external', 'local']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.nodes.map(n => [
    n.node_id, n.vendor_id, n.vendor_modified, n.status_svg_visible,
    n.inheritance_info_visible, n.canvas_base_node_id, n.inheritance_line_visible,
  ]), [
    ['external', 'external', true, true, true, 'local', true],
    ['local', 'v1', false, false, false, null, false],
  ]);
});

test('tries each definition ID independently when proxy reads fail', async () => {
  const ui = fixture();
  ui.addNode('fallback', {
    vendor: {
      get Guid() { throw Error('Definition Guid is unavailable'); },
      VendorGuid: '{External}',
    },
  });
  ui.addNode('unknown', {
    vendor: {
      Guid: 'invalid id',
      get VendorGuid() { return Promise.reject(Error('Definition VendorGuid is unavailable')); },
    },
  });
  ui.model.FModelUnit.GetReferringVendorItem = () => ({
    get VendorGuid() { return Promise.reject(Error('Local VendorGuid is unavailable')); },
  });

  const result = await ui.run(['fallback', 'unknown']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.nodes.map(n => [n.node_id, n.vendor_id]), [
    ['fallback', 'external'],
    ['unknown', null],
  ]);
});

test('reads displayed captions, native instance types and the current toolbar without acting on the selection', async () => {
  const ui = fixture();
  const base = ui.addNode('base', { type: 'GenericNode', label: 'Base' });
  ui.addNode('derived', { label: 'Same' });
  ui.addNode('execute', { type: 'ExecuteNode', label: 'Same (выполнение)', key: 'Same@1' });
  ui.addNode('loop', { type: 'LoopNode', label: 'Same (итерационный)', key: 'Same@2' });
  ui.selection.push(base.FCell);
  const derive = ui.button('btnDeriveModelNode', { disabled: false });
  const show = ui.button('btnShowDerivedNodes', { pressed: false });
  const forbidden = () => assert.fail('A read-only snapshot must never invoke Studio actions');
  for (const control of [derive, show]) {
    control.click = forbidden;
    ui.components.get(control.id).handler = forbidden;
  }
  ui.page.mouse = { click: forbidden };
  ui.page.keyboard = { press: forbidden };
  ui.model.FDiagram.SelectItems = forbidden;
  ui.model.OnDeriveModelNode = ui.model.OnUpdateConfiguration = ui.model.OnSave = forbidden;

  const result = await ui.run(['derived', 'execute', 'loop']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.nodes.map(n => [n.kind, n.label]), [
    ['derived', 'Same'], ['execute', 'Same (выполнение)'], ['loop', 'Same (итерационный)'],
  ]);
  assert.deepEqual(result.output.selected_node_ids, ['base']);
  assert.equal(result.output.derive_enabled, true);
  assert.equal(result.output.show_derived_nodes, false);
  assert.deepEqual(ui.selection, [base.FCell]);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.effect_possible, false);
});

test('keeps canvas ancestry, current vendor state and the status SVG separate for each same-caption node', async () => {
  const ui = fixture();
  const base = ui.addNode('base', { type: 'GenericNode', label: 'Base' });
  const a = ui.addNode('first', { label: 'Same', key: 'Same', vendorId: 'v1', modified: false });
  const b = ui.addNode('second', { label: 'Same', key: 'Same@1', vendorId: 'v2', modified: true });
  const ref = ui.addNode('reference', { type: 'ReferenceNode', label: 'Same', key: 'Same@2' });
  ui.marker(a, 'InheritanceInfo');
  ui.marker(a, 'Status', 'image', { href: 'images/status.svg' });
  ui.marker(b, 'InheritanceInfo').style.display = 'none';
  ui.marker(ref, 'ReferenceInfo');
  ui.line(base, a);
  ui.line(a, b).style.display = 'none';
  ui.line(base, ref, { inheritance: false });
  ui.button('btnShowDerivedNodes', { pressed: false });

  const result = await ui.run(['first', 'second', 'reference']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.show_derived_nodes, false);
  assert.deepEqual(result.output.nodes.map(n => [
    n.node_id, n.vendor_modified, n.status_visible, n.status_svg_visible, n.inheritance_info_visible,
    n.reference_info_visible, n.canvas_base_node_id, n.inheritance_line_visible,
  ]), [
    ['first', false, true, true, true, false, 'base', true],
    ['second', true, false, false, false, false, 'first', false],
    ['reference', null, false, false, false, true, null, null],
  ]);
});

test('confirms both visible inheritance lines from a shared output port to same-caption nodes', async () => {
  const ui = fixture();
  const base = ui.addNode('base', { type: 'GenericNode', label: 'Base' });
  const a = ui.addNode('first', { label: 'Same', key: 'Same one' });
  const b = ui.addNode('second', { label: 'Same', key: 'Same two' });
  ui.line(base, a);
  ui.line(base, b);
  ui.button('btnShowDerivedNodes', { pressed: true });

  const result = await ui.run(['second', 'first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.show_derived_nodes, true);
  assert.deepEqual(result.output.nodes.map(n => [
    n.node_id, n.label, n.canvas_base_node_id, n.inheritance_line_visible,
  ]), [
    ['second', 'Same', 'base', true],
    ['first', 'Same', 'base', true],
  ]);
});

test('leaves a visible inheritance line unconfirmed when native binding is ambiguous or inconsistent', async t => {
  const cases = [
    ['second incoming line', (ui, base, node) => { ui.line(base, node).style.display = 'none'; }],
    ['source owner outside the diagram with the same cell', (ui, base) => {
      ui.links[0].FSourcePort.FNode = { ...base };
    }],
    ['source port without a matching owner port', (ui, base) => { base.FInheritanceOutputPort = null; }],
    ['target port without a matching owner port', (ui, base, node) => { node.FInheritanceInputPort = null; }],
    ['edge terminal differs from the native port cell', (ui, base) => { ui.links[0].FCell.target = base.FCell; }],
  ];
  for (const [name, change] of cases) {
    await t.test(name, async () => {
      const ui = fixture();
      const base = ui.addNode('base', { type: 'GenericNode', label: 'Base' });
      const node = ui.addNode('derived', { label: 'Derived' });
      ui.line(base, node);
      change(ui, base, node);

      const result = await ui.run(['derived']);
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.output.nodes[0].canvas_base_node_id, null);
      assert.equal(result.output.nodes[0].inheritance_line_visible, null);
    });
  }
});

test('leaves visual evidence unknown when two rendered node keys collide', async () => {
  const ui = fixture();
  const a = ui.addNode('first', { vendorId: 'v1', modified: false });
  ui.addNode('second', { vendorId: 'v2' });
  ui.marker(a, 'InheritanceInfo');
  ui.marker(a, 'Status', 'image', { href: 'images/status.svg' });

  const result = await ui.run(['first', 'second']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.nodes.map(n => [
    n.vendor_id, n.vendor_modified, n.inheritance_info_visible, n.status_visible, n.inheritance_line_visible,
  ]), [
    ['v1', false, null, null, null],
    ['v2', null, null, null, null],
  ]);
});

test('rejects malformed, missing, duplicate and ambiguous IDs without returning a partial snapshot', async () => {
  const ui = fixture();
  ui.addNode('First');
  await assert.rejects(ui.run(['First', 'wrong id']), /parameters.node_ids\[1\]/);
  await assert.rejects(ui.run(['First', 'First']), /only once/);
  await assert.rejects(ui.run(['First'], { workflow_id: 'wf-other' }), /Prepare the intended scenario/);

  const missing = await ui.run(['First', 'first']);
  assert.equal(missing.status, 'NOT_APPLIED');
  assert.match(missing.error.message, /absent from the active scenario: first/);
  assert.equal(missing.effect_possible, false);
  assert.deepEqual(missing.output, {});

  ui.addNode('First');
  const ambiguous = await ui.run(['First']);
  assert.equal(ambiguous.status, 'NOT_APPLIED');
  assert.match(ambiguous.error.message, /ambiguous in the active scenario: First/);
  assert.deepEqual(ambiguous.output, {});
});

test('refuses another active tab, including a switch while native instance data is being read', async () => {
  const ui = fixture();
  ui.addNode('first', { vendorId: 'v1' });
  const workspace = ui.main.Items.Workspace;
  const foreignTab = ui.addElement(ui.document.body, 'div', { tid: 'MF;Workspace;t.br;tb-2', className: 'x-tab-active' });
  const foreign = { ...ui.card, tab: { el: { dom: foreignTab } } };
  workspace.getActiveTab = () => foreign;
  const wrongTab = await ui.run(['first']);
  assert.equal(wrongTab.status, 'NOT_APPLIED');
  assert.match(wrongTab.error.message, /original Studio session is unavailable/);

  workspace.getActiveTab = () => ui.card;
  ui.model.FModelUnit.GetReferringVendorItem = async () => {
    workspace.getActiveTab = () => foreign;
    throw Error('External vendor has no local item');
  };
  const changedTab = await ui.run(['first']);
  assert.equal(changedTab.status, 'NOT_APPLIED');
  assert.match(changedTab.error.message, /original Studio session is unavailable/);
  assert.deepEqual(changedTab.output, {});
});

test('reads nested canvas controls in the prepared tab and refuses an open wizard', async () => {
  const ui = fixture();
  const node = ui.addNode('first', { modified: false });
  ui.selection.push(node.FLabel.FCell);
  ui.controller.Node = { data: { node: { ParentNode: ui.workflow } } };
  const otherPrefix = 'MF;TF-2';
  ui.addElement(ui.document.body, 'button', { tid: otherPrefix + ';ModelForm;btnShowDerivedNodes', ext: { pressed: true } });
  const ownShow = ui.button('btnShowDerivedNodes', { pressed: false });
  ui.button('btnDeriveModelNode', { disabled: true });

  const result = await ui.run(['first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.show_derived_nodes, false);
  assert.equal(result.output.derive_enabled, false);
  assert.deepEqual(result.output.selected_node_ids, ['first']);
  assert.equal(ui.components.get(ownShow.id).pressed, false);

  ui.addWizard();
  const covered = await ui.run(['first']);
  assert.equal(covered.status, 'NOT_APPLIED');
  assert.match(covered.error.message, /dialog, menu or wizard/);
});

test('reads the off state from the hidden toolbar toggle in the active nested scenario', async () => {
  const ui = fixture();
  ui.addNode('first');
  ui.controller.Node = { data: { node: { ParentNode: ui.workflow } } };
  const show = ui.button('btnShowDerivedNodes', { pressed: false });
  show.style.display = 'none';
  ui.button('btnDeriveModelNode', { disabled: true }).style.display = 'none';

  const result = await ui.run(['first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.show_derived_nodes, false);
  assert.equal(result.output.derive_enabled, false);
});

test('reads the on state and derive availability from hidden native buttons', async () => {
  const ui = fixture();
  ui.addNode('first');
  ui.button('btnShowDerivedNodes', { pressed: true }).style.display = 'none';
  ui.button('btnDeriveModelNode', { disabled: false }).style.display = 'none';

  const result = await ui.run(['first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.show_derived_nodes, true);
  assert.equal(result.output.derive_enabled, true);
});

test('does not infer derive availability from a hidden button’s DOM disabled state', async () => {
  const ui = fixture();
  ui.addNode('first');
  const derive = ui.button('btnDeriveModelNode', {});
  derive.style.display = 'none';
  derive.disabled = true;

  const result = await ui.run(['first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.derive_enabled, null);
});

test('prefers the visible toggle and does not fall back when its state is unknown', async () => {
  const ui = fixture();
  ui.addNode('first');
  const shown = ui.button('btnShowDerivedNodes', { pressed: false });
  ui.button('btnShowDerivedNodes', { pressed: true }).style.display = 'none';

  for (const pressed of [false, null]) {
    ui.components.get(shown.id).pressed = pressed;
    const result = await ui.run(['first']);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.show_derived_nodes, pressed);
  }
});

test('leaves toolbar state unknown without unique native evidence in the active card', async t => {
  const cases = [
    ['missing exact button', (ui, button) => { button.remove(); }],
    ['duplicate hidden button', ui => {
      ui.button('btnShowDerivedNodes', { pressed: true }).style.display = 'none';
    }],
    ['duplicate visible button', (ui, button) => {
      button.style.display = '';
      ui.button('btnShowDerivedNodes', { pressed: false });
    }],
    ['same exact button in a different card', (ui, button) => {
      const foreignCard = ui.addElement(ui.document.body, 'div');
      foreignCard.appendChild(button);
    }],
    ['card does not contain the active canvas', (ui, button) => {
      ui.card.el.dom = ui.addElement(ui.document.body, 'div');
      ui.card.el.dom.appendChild(button);
    }],
    ['native component owns another element', (ui, button) => {
      ui.components.get(button.id).el.dom = ui.root;
    }],
    ['non-boolean native state', (ui, button) => {
      ui.components.get(button.id).pressed = 'false';
    }],
  ];
  for (const [name, change] of cases) {
    await t.test(name, async () => {
      const ui = fixture();
      ui.addNode('first');
      const button = ui.button('btnShowDerivedNodes', { pressed: true });
      button.style.display = 'none';
      change(ui, button);

      const result = await ui.run(['first']);
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.output.show_derived_nodes, null);
    });
  }
});

test('does not publish an ambiguous base ID even when a native line identifies the source cell', async () => {
  const ui = fixture();
  const base = ui.addNode('base', { type: 'GenericNode', label: 'Base' });
  ui.addNode('base', { type: 'GenericNode', label: 'Second base' });
  const a = ui.addNode('derived', { label: 'Derived', vendorId: 'v1' });
  ui.line(base, a);

  const result = await ui.run(['derived']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.nodes[0].inheritance_line_visible, true);
  assert.equal(result.output.nodes[0].canvas_base_node_id, null);
});

test('reports an owned Status marker without guessing the SVG asset', async () => {
  const ui = fixture();
  const a = ui.addNode('first');
  ui.marker(a, 'Status');

  const result = await ui.run(['first']);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.nodes[0].status_visible, true);
  assert.equal(result.output.nodes[0].status_svg_visible, null);
});
