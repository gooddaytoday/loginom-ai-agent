import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('reads an empty Reports root without node visualizers and returns to the original scenario', async () => {
  const ui = reportsFixture({readOnly: true});
  const tool = findStudioOp('dock_reports_list');
  assert.ok(tool, 'A package-level Reports reader must be registered');
  assert.equal(tool.mutates_package, false);
  const result = await ui.run('dock_reports_list', {group_path: []});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.cards, []);
  assert.deepEqual(result.output.group_path, []);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(ui.visits, [ui.reports, ui.workflow]);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('reads the Reports root with the Navigator closed', async () => {
  const ui = reportsFixture({readOnly: true});
  ui.addReport(ui.reports, 'Revenue');
  const result = await ui.run('dock_reports_list', {group_path: []});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.cards, [{kind: 'report', name: 'Revenue'}]);
  assert.deepEqual(ui.visits, [ui.reports, ui.workflow]);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.deepEqual(ui.navigatorToggles, []);
  assert.equal(ui.navigator.checkVisibility(), false);
});

test('reads with the Navigator mask and QuickTip, then restores the Navigator on the original scenario', async () => {
  const ui = reportsFixture({navigatorOpen: true, readOnly: true});
  ui.addReport(ui.reports, 'Revenue');
  const result = await ui.run('dock_reports_list', {group_path: []});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.cards, [{kind: 'report', name: 'Revenue'}]);
  assert.deepEqual(ui.visits, [ui.reports, ui.workflow]);
  assert.deepEqual(ui.navigatorToggles, [ui.workflow, ui.workflow]);
  assert.equal(ui.navigator.checkVisibility(), true);
});

test('creates an empty group at the Reports root with the Navigator closed', async () => {
  const ui = reportsFixture();
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.package_saved, false);
  assert.equal(ui.commits(), 1);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Monthly']);
  assert.deepEqual(ui.reports.children[0].children, []);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.deepEqual(ui.navigatorToggles, []);
  assert.equal(ui.navigator.checkVisibility(), false);
});

test('creates exactly one group with the Navigator open and restores it after verification', async () => {
  const ui = reportsFixture({navigatorOpen: true});
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.package_saved, false);
  assert.equal(ui.commits(), 1);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Monthly']);
  assert.deepEqual(result.output.members, []);
  assert.deepEqual(ui.navigatorToggles, [ui.workflow, ui.workflow]);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.equal(ui.navigator.checkVisibility(), true);
});

test('refuses to write or toggle the Navigator when the lookalike mask is foreign', async () => {
  const ui = reportsFixture({navigatorOpen: true});
  ui.globals.Ext.WindowManager.mask = null;
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.match(result.error.message, /foreign mask/);
  assert.deepEqual(ui.navigatorToggles, []);
  assert.deepEqual(ui.visits, []);
  assert.equal(ui.prompts(), 0);
  assert.equal(ui.commits(), 0);
  assert.equal(ui.navigator.checkVisibility(), true);
});

test('refuses to write when the open Navigator cannot be closed before the first click', async () => {
  const ui = reportsFixture({navigatorOpen: true, navigatorDisabled: true});
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.match(result.error.message, /Cannot safely toggle the Navigator/);
  assert.equal(result.cleanup_complete, true, result.error.message);
  assert.doesNotMatch(result.error.message, /Timed out/);
  assert.deepEqual(ui.navigatorToggles, []);
  assert.deepEqual(ui.visits, []);
  assert.equal(ui.prompts(), 0);
  assert.equal(ui.commits(), 0);
  assert.equal(ui.navigator.checkVisibility(), true);
});

test('reports incomplete cleanup without repeating the write if the Navigator button becomes disabled', async () => {
  const ui = reportsFixture({navigatorOpen: true, disableNavigatorOnReturn: true});
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.match(result.error.message, /Cannot safely toggle the Navigator/);
  assert.equal(ui.commits(), 1);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Monthly']);
  assert.deepEqual(ui.navigatorToggles, [ui.workflow]);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.equal(ui.navigator.checkVisibility(), false);
});

test('reads exact paths across four levels and neighboring groups', async () => {
  const ui = reportsFixture();
  const fourth = ui.addGroup(ui.addGroup(ui.addGroup(ui.addGroup(ui.reports, 'A'), 'B'), 'C'), 'D');
  ui.addReport(fourth, 'Revenue');
  ui.addGroup(ui.reports, 'B');
  ui.addReport(ui.reports, 'A');
  for (const [group_path, cards] of [
    [['A', 'B', 'C', 'D'], [{kind: 'report', name: 'Revenue'}]],
    [['A', 'B', 'C'], [{kind: 'group', name: 'D'}]],
    [['A', 'B', 'C', 'D'], [{kind: 'report', name: 'Revenue'}]],
    [['B'], []],
  ]) {
    const result = await ui.run('dock_reports_list', {group_path});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.cards, cards);
    assert.equal(ui.controller.Node.data.node, ui.workflow);
  }
  const rejected = await ui.run('dock_reports_list', {group_path: ['A', 'D']});
  assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected));
  assert.equal(rejected.cleanup_complete, true);
  assert.match(rejected.error.message, /path segment is missing/);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('creates exactly one empty group under the requested parent', async () => {
  const ui = reportsFixture();
  const left = ui.addGroup(ui.reports, 'Left');
  const right = ui.addGroup(ui.reports, 'Right');
  ui.addReport(left, 'Neighbor');
  ui.addGroup(right, 'Monthly');
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: ['Left'], name: 'Monthly'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(left.children.map(row => row.FDisplayName), ['Neighbor', 'Monthly']);
  assert.deepEqual(right.children.map(row => row.FDisplayName), ['Monthly']);
  assert.deepEqual(left.children.at(-1).children, []);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('groups exactly two reports, clears stale selection and verifies the delayed redraw', async () => {
  const ui = reportsFixture({staleSelection: 'Keep', delayGrouping: true});
  for (const name of ['First', 'Keep', 'Second']) ui.addReport(ui.reports, name);
  const members = ['First', 'Second'].map(name => ({kind: 'report', name}));
  const result = await ui.run('dock_reports_groups', {action: 'group', group_path: [], name: 'Bundle', members});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.members, members);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Keep', 'Bundle']);
  assert.deepEqual(ui.reports.children.at(-1).children.map(row => row.FDisplayName), ['First', 'Second']);
  assert.equal(ui.commits(), 1);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('preserves the full 5,000-unit name and rejects blank and oversized names before navigation', async () => {
  const ui = reportsFixture();
  const name = 'А'.repeat(4998) + '😀';
  assert.equal(name.length, 5000);
  for (const invalid of ['', '   ', name + 'Б']) {
    await assert.rejects(ui.run('dock_reports_groups', {action: 'create', group_path: [], name: invalid}),
      /non-blank group name of up to 5,000 UTF-16 code units/);
  }
  assert.deepEqual(ui.visits, []);
  assert.equal(ui.prompts(), 0);
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(ui.reports.children[0].FDisplayName, name);
  assert.equal(ui.commits(), 1);
});

for (const kinds of [['group', 'group'], ['report', 'group']]) {
  test('groups direct cards of types ' + kinds.join(' and '), async () => {
    const ui = reportsFixture();
    const members = kinds.map((kind, index) => ({kind, name: 'Item ' + index}));
    for (const {kind, name} of members) {
      if (kind === 'group') ui.addReport(ui.addGroup(ui.reports, name), 'Nested');
      else ui.addReport(ui.reports, name);
    }
    const result = await ui.run('dock_reports_groups', {action: 'group', group_path: [], name: 'Bundle', members});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.members, [...members].sort((a, b) => a.kind.localeCompare(b.kind)));
    const movedGroup = await ui.run('dock_reports_list', {group_path: ['Bundle', 'Item 1']});
    assert.deepEqual(movedGroup.output.cards, [{kind: 'report', name: 'Nested'}]);
  });
}

test('rejects short, duplicate, unavailable and ambiguous selections and occupied names before any prompt', async () => {
  const ui = reportsFixture({groupingDisabled: true});
  ui.addReport(ui.reports, 'Report');
  ui.addGroup(ui.reports, 'Selected group');
  const members = [{kind: 'report', name: 'Report'}, {kind: 'group', name: 'Selected group'}];
  const base = {action: 'group', group_path: [], name: 'Bundle', members};
  const run = patch => ui.run('dock_reports_groups', {...base, ...patch});
  for (const invalid of [[], members.slice(0, 1), [members[0], members[0]]])
    await assert.rejects(run({members: invalid}), /at least two distinct direct cards/);
  assert.deepEqual(ui.visits, []);
  for (const name of ['Selected group', 'Report']) {
    const result = await run({name});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.match(result.error.message, /already occupied/);
  }
  const disabled = await run({});
  assert.equal(disabled.status, 'NOT_APPLIED');
  assert.match(disabled.error.message, /command is unavailable/);
  const missing = await run({members: [members[0], {kind: 'report', name: 'Selected group'}]});
  assert.equal(missing.status, 'NOT_APPLIED');
  assert.match(missing.error.message, /missing or ambiguous/);
  ui.addReport(ui.reports, 'Report');
  const ambiguous = await run({});
  assert.equal(ambiguous.status, 'NOT_APPLIED');
  assert.match(ambiguous.error.message, /missing or ambiguous/);
  const incomplete = await run({group_path: ['Missing']});
  assert.equal(incomplete.status, 'NOT_APPLIED');
  assert.equal(ui.prompts(), 0);
  assert.equal(ui.commits(), 0);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Report', 'Selected group', 'Report']);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('a Studio name-conflict toast is a refusal when the parent confirms no changes', async () => {
  const ui = reportsFixture({conflictOnConfirm: true});
  ui.addReport(ui.reports, 'Neighbor');
  const result = await ui.run('dock_reports_groups', {action: 'create', group_path: [], name: 'Monthly'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.match(result.error.message, /choose a free name/i);
  assert.deepEqual(ui.reports.children.map(row => row.FDisplayName), ['Neighbor']);
  assert.equal(ui.commits(), 1);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

function reportsFixture(options) {
  const ui = createStudioFixture(options);
  const {card, controller, pkg, workflow, main, globals, document, addElement} = ui;
  const prefix = 'MF;TF-1';
  const formTid = prefix + ';ReportsForm';
  const scenario = controller.FController;
  const canvas = addElement(document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  class ReportsForm {}
  const reports = Object.assign(new ReportsTreeNode(), {ParentNode: pkg, children: []});
  const addGroup = (parent, name) => {
    const child = Object.assign(new ReportsGroupTreeNode(), {ParentNode: parent, FDisplayName: name, children: []});
    parent.children.push(child);
    return child;
  };
  const addReport = (parent, name) => parent.children.push({FDisplayName: name, ParentNode: parent});
  const record = node => ({data: {node}});
  const reportRecord = record(reports);
  const packageRecord = {...record(pkg), childNodes: [reportRecord]};
  const mask = addElement(document.body, 'div', {className: 'x-mask x-border-box'});
  mask.rect = {x: 100, y: 0, width: 1180, height: 800};
  const manager = globals.Ext.WindowManager;
  const tip = addElement(document.body, 'div', {tid: 'qtip', ext: {$className: 'Ext.tip.QuickTip'}});
  tip.rect = {x: 400, y: 700, width: 100, height: 24};
  manager.front = globals.Ext.getCmp(tip.id);
  manager.mask = {dom: mask};
  const panel = addElement(document.body, 'div', {
    tid: 'MF;MapTreeForm',
    ext: {$className: 'bg.app.view.MapTreeForm', zIndexManager: manager},
  });
  panel.rect = {x: 100, y: 0, width: 240, height: 500};
  const navigator = addElement(panel, 'div', {
    tid: 'MF;MapTreeForm;tree',
    ext: {getStore: () => ({getRoot: () => ({cascadeBy: visit => visit(packageRecord)})})},
  });
  const button = addElement(document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator', ext: {}});
  button.rect = {x: 0, y: 0, width: 80, height: 24};
  const toggle = globals.Ext.getCmp(button.id);
  toggle.disabled = options?.navigatorDisabled === true;
  const showNavigator = open => {
    toggle.pressed = open;
    for (const el of [mask, panel, navigator, tip]) el.style.display = open ? 'block' : 'none';
  };
  showNavigator(options?.navigatorOpen === true);
  main.FMapStore = {GetNodeByRef: node => node === pkg ? packageRecord : null};
  const visits = [];
  const navigatorToggles = [];
  let form;
  let commits = 0;
  let prompts = 0;
  let control = false;
  let redraw;
  button.click = () => {
    navigatorToggles.push(controller.Node.data.node);
    const open = !toggle.pressed;
    redraw = () => { redraw = () => showNavigator(open); };
  };
  const showPrompt = apply => {
    prompts++;
    const dialog = addElement(document.body, 'div', {className: 'x-window x-message-box'});
    addElement(dialog, 'div', {tid: 'msgbox;p.h;p.t', text: 'Создание группы'});
    const field = addElement(dialog, 'div', {
      tid: 'msgbox;cnt;cnt;txt',
      ext: {setValue: value => { input.value = value; }, getValue: () => input.value},
    });
    const input = addElement(field, 'input', {attrs: {maxlength: '5000'}});
    input.value = '';
    for (const [index, [button, click]] of [
      ['ok', () => {
        commits++;
        dialog.remove();
        if (options?.conflictOnConfirm) {
          const toast = addElement(document.body, 'div', {className: 'x-window bg-notify-msg-color-error'});
          addElement(toast, 'div', {
            className: 'bg-notify-msg-text', text: 'Элемент с именем уже существует в этой группе',
          });
          redraw = () => toast.remove();
        } else {
          apply(input.value);
        }
      }],
      ['cancel', () => dialog.remove()],
    ].entries()) {
      const el = addElement(dialog, 'button', {tid: 'msgbox;tlb;' + button, ext: {}});
      el.rect = {x: 100 + index * 100, y: 240, width: 90, height: 24};
      el.click = click;
    }
  };
  class TabForm {
    SetNode(entry) {
      assert.equal(mask.checkVisibility(), false);
      const node = entry.data.node;
      visits.push(node);
      canvas.style.display = node === workflow ? 'block' : 'none';
      form?.remove();
      controller.Node = entry;
      controller.FController = scenario;
      if (node === workflow) {
        if (options?.disableNavigatorOnReturn) toggle.disabled = true;
        return;
      }
      assert.ok(node === reports || node instanceof ReportsGroupTreeNode);
      form = addElement(document.body, 'div', {tid: formTid});
      const views = addElement(form, 'div', {tid: formTid + ';cntViews'});
      const container = addElement(views, 'div', {tid: formTid + ';cntViewCard'});
      const model = Object.assign(new ReportsForm(), {
        FView: {el: {dom: form}}, FReportCards: {}, FGroupCards: {},
      });
      controller.FController = model;
      const add = addElement(form, 'button', {tid: formTid + ';btnAddGroup', ext: {}});
      add.rect = {x: 30, y: 64, width: 100, height: 26};
      add.click = () => showPrompt(name => {
        addGroup(node, name);
        this.SetNode(entry);
      });
      const selection = new Map();
      const grouping = addElement(form, 'button', {tid: formTid + ';btnGrouping', ext: {
        isDisabled: () => options?.groupingDisabled || [...selection.values()].filter(el => el.classList.contains('bg-visualizers-card-selected')).length < 2,
      }});
      grouping.rect = {x: 150, y: 64, width: 100, height: 26};
      grouping.click = () => showPrompt(name => {
        const selected = node.children.filter(child => selection.get(child).classList.contains('bg-visualizers-card-selected'));
        const created = addGroup(node, name);
        this.SetNode(entry);
        const finish = () => {
          node.children = node.children.filter(child => !selected.includes(child));
          for (const child of selected) child.ParentNode = created;
          created.children = selected;
          this.SetNode(entry);
        };
        if (options?.delayGrouping) redraw = finish;
        else finish();
      });
      for (const [index, child] of node.children.entries()) {
        const group = child instanceof ReportsGroupTreeNode;
        const tid = formTid + ';Report' + (group ? 'Group' : 'Analytic') + 'Card-' + index;
        const el = addElement(container, 'div', {tid, className: group ? 'bg-reports-form-group' : ''});
        el.rect = {x: 150 + index * 150, y: 120, width: 120, height: 60};
        const info = addElement(el, 'div', {tid: tid + ';cntInfo'});
        info.rect = {...el.rect, height: 20};
        const display = addElement(info, 'div', {tid: tid + ';dspViewerDisplayName', text: child.FDisplayName});
        display.rect = info.rect;
        selection.set(child, el);
        if (options?.staleSelection === child.FDisplayName) el.classList.add('bg-visualizers-card-selected');
        el.click = ({clickCount} = {}) => {
          if (clickCount === 2) {
            assert.equal(group, true);
            this.SetNode(record(child));
            return;
          }
          assert.equal(control, true);
          if (el.classList.contains('bg-visualizers-card-selected')) el.classList.remove('bg-visualizers-card-selected');
          else el.classList.add('bg-visualizers-card-selected');
        };
        (group ? model.FGroupCards : model.FReportCards)[index] = {
          FId: index, FDisplayName: child.FDisplayName, FView: {el: {dom: el}},
        };
      }
    }
  }
  globals.bg.app.TabForm = TabForm;
  Object.setPrototypeOf(controller, TabForm.prototype);
  controller.FMapStore = {GetNodeByRef: node => node === workflow ? record(workflow) : reportRecord};
  assert.equal(card.Controller, controller);
  const page = {
    ...ui.page,
    mouse: {click: async (x, y, options) => document.elementFromPoint(x, y).click(options)},
    keyboard: {
      down: async key => { assert.equal(key, 'Control'); control = true; },
      up: async key => { assert.equal(key, 'Control'); control = false; },
    },
    evaluate: async code => structuredClone(await runInNewContext(code, globals)),
    waitForTimeout: async ms => {
      if (redraw) {
        const finish = redraw;
        redraw = null;
        finish();
      }
      await new Promise(resolve => setTimeout(resolve, ms));
    },
  };
  const runtime = createActionRuntime({
    ...ui.workspaceContext,
    execute: async code => structuredClone(await runInNewContext(code)(page)),
    pinned: {actions: new Map(), selectors: new Map()},
  });
  let calls = 0;
  const run = (tool, args) => runtime.runStudioOp(findStudioOp(tool), {
    operation_id: 'reports-' + ++calls, document_id: 'doc-1', workflow_id: 'wf-1', ...args,
  });
  return {...ui, navigator, navigatorToggles, reports, visits, run, addGroup, addReport,
    commits: () => commits, prompts: () => prompts};
}
