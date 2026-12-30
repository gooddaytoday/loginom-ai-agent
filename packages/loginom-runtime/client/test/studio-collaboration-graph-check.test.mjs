import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const menuTid = 'MF;MainMenuForm';
const canvasTid = 'MF;TF-1;ModelForm;cmpDiagram';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';

function graphFixture(options = {}) {
  const f = createStudioFixture({tabTid, ...options});
  const body = f.document.body;
  const form = f.addElement(body, 'div', {tid: 'MF;TF-1;ModelForm'});
  const canvas = f.addElement(form, 'div', {tid: canvasTid});
  const svg = f.addElement(canvas, 'svg');
  const nodes = [];
  const labels = new Map();
  const events = [];
  const model = f.controller.FController;
  model.FView.el.dom = form;
  model.FDiagram = {
    FNodes: {FCollection: nodes},
    FmxGraph: {container: canvas, view: {getState: cell => labels.get(cell)}},
  };
  const button = f.addElement(body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnPackagesMenu', ext: {pressed: false}});
  const buttonComponent = f.components.get(button.id);
  button.rect = {x: 300, y: 20, width: 120, height: 28};
  const addControl = (root, name, disabled) => {
    const control = f.addElement(root, 'button', {
      tid: menuTid + ';' + name,
      ext: {isDisabled: () => disabled},
    });
    control.click = () => assert.fail('Unexpected click on ' + name);
    return control;
  };
  const openMenu = () => {
    const menu = f.addElement(body, 'div', {tid: menuTid, className: 'x-menu', ext: {
      hide() {
        events.push('close menu');
        menu.remove();
      },
    }});
    addControl(menu, 'btnSavePackage', options.readOnly === true);
    addControl(menu, 'btnSaveAsPackage', false);
    return menu;
  };
  let ownedMenu;
  buttonComponent.toggle = pressed => {
    if (buttonComponent.pressed === pressed) return;
    buttonComponent.pressed = pressed;
    if (!pressed) {
      button.classList.remove('x-btn-pressed');
      if (ownedMenu?.isConnected) f.components.get(ownedMenu.id).hide();
      return;
    }
    button.classList.add('x-btn-pressed');
    events.push('open menu');
    ownedMenu = openMenu();
    return ownedMenu;
  };
  button.click = () => buttonComponent.toggle(!buttonComponent.pressed);
  const addLabel = (label, {hidden = false, delayed = false, renderedText} = {}) => {
    const cell = {};
    nodes.push({FLabel: {FRawValue: label, FCell: cell}});
    const render = () => {
      const directHtml = renderedText !== undefined;
      const drawing = f.addElement(directHtml ? canvas : svg, directHtml ? 'div' : 'g', {
        tid: 'MF;TF-1;Graph;' + label + ';Label;Label', text: label,
      });
      if (directHtml) drawing.innerText = renderedText;
      else drawing.namespaceURI = 'http://www.w3.org/2000/svg';
      if (hidden) drawing.style.visibility = 'hidden';
      labels.set(cell, {text: {node: drawing}});
      return drawing;
    };
    return delayed ? render : render();
  };
  const page = {
    ...f.page,
    evaluate: code => runInNewContext(code, {...f.globals, setTimeout}),
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code)(page),
  });
  const run = async (parameters = {}) => {
    const operation = findStudioOp('dock_collaboration_graph_check');
    assert.ok(operation, 'Dock must publish the collaboration graph check');
    return runtime.runStudioOp(operation, {
      document_id: 'doc-1', workflow_id: 'wf-1', operation_id: 'graph-check', ...parameters,
    }).catch(error => runtime.requestFailure(error));
  };
  return {...f, body, canvas, button, buttonComponent, events, addLabel, openMenu, run};
}

test('reads the active saved reader graph and both native menu states without clicking either write control', async () => {
  const f = graphFixture({packagePath: '/team/flow.lgp', readOnly: true});
  f.addLabel('Input data');
  f.addLabel('Hidden', {hidden: true});
  f.addElement(f.body, 'g', {tid: 'MF;TF-2;Graph;Foreign;Label;Label', text: 'Foreign'});
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {
    document_id: 'doc-1', workflow_id: 'wf-1', active_tab_tid: tabTid, canvas_tid: canvasTid,
    package_ref: {path: '/team/flow.lgp', persisted: true, read_only: true},
    save_enabled: false, save_as_enabled: true, labels: ['Input data'], label_count: 1,
    read_only_warning: null, comparison: null, package_saved: false,
  });
  assert.deepEqual(f.events, ['open menu', 'close menu']);
});

test('compares labels by multiplicity in any order and returns missing and extra copies as data', async () => {
  const f = graphFixture({packagePath: '/team/flow.lgp'});
  for (const label of ['B', 'A', 'B']) f.addLabel(label);

  const same = await f.run({expected_labels: ['B', 'B', 'A']});
  assert.equal(same.status, 'SUCCEEDED', same.error?.message);
  assert.deepEqual(same.output.comparison, {matches: true, missing_labels: [], extra_labels: []});

  const different = await f.run({operation_id: 'graph-check-2', expected_labels: ['A', 'A', 'B', 'C', 'C']});
  assert.equal(different.status, 'SUCCEEDED', different.error?.message);
  assert.deepEqual(different.output.comparison, {matches: false, missing_labels: ['A', 'C', 'C'], extra_labels: ['B']});

  const empty = await f.run({operation_id: 'graph-check-3', expected_labels: []});
  assert.equal(empty.status, 'SUCCEEDED', empty.error?.message);
  assert.deepEqual(empty.output.comparison, {matches: false, missing_labels: [], extra_labels: ['A', 'B', 'B']});
});

test('distinguishes rendered line breaks from a single line and preserves repeated labels', async () => {
  const f = graphFixture();
  const addHtmlLabel = renderedText => {
    // The SVG group carries data-tid and exposes only the collapsed textContent.
    const group = f.addLabel('AB');
    const foreignObject = f.addElement(group, 'foreignObject', {attrs: {width: 460, height: 80}});
    const wrapper = f.addElement(foreignObject, 'div', {text: 'AB'});
    const content = f.addElement(wrapper, 'div', {text: 'AB'});
    if (renderedText.includes('\n')) f.addElement(content, 'br');
    wrapper.innerText = content.innerText = renderedText;
  };
  addHtmlLabel('A\nB');
  addHtmlLabel('AB');
  addHtmlLabel('A\nB');
  f.addLabel('Mixed  case', {renderedText: 'Mixed\u00a0 case'});

  const same = await f.run({expected_labels: ['A\nB', 'A\nB', 'Mixed\u00a0 case', 'AB']});
  assert.equal(same.status, 'SUCCEEDED', same.error?.message);
  assert.deepEqual(same.output.labels, ['A\nB', 'AB', 'A\nB', 'Mixed\u00a0 case']);
  assert.equal(same.output.label_count, 4);
  assert.deepEqual(same.output.comparison, {matches: true, missing_labels: [], extra_labels: []});

  const different = await f.run({operation_id: 'graph-single-line', expected_labels: ['AB', 'AB', 'A\nB', 'Mixed  case']});
  assert.equal(different.status, 'SUCCEEDED', different.error?.message);
  assert.deepEqual(different.output.comparison, {
    matches: false, missing_labels: ['AB', 'Mixed  case'], extra_labels: ['A\nB', 'Mixed\u00a0 case'],
  });
});

test('restores the Packages toggle between two checks of the same multiline label', async () => {
  const f = graphFixture();
  const group = f.addLabel('AB');
  const foreignObject = f.addElement(group, 'foreignObject');
  const html = f.addElement(foreignObject, 'div', {text: 'AB'});
  f.addElement(html, 'br');
  html.innerText = 'A\nB';
  const menuState = () => ({
    pressed: f.buttonComponent.pressed,
    pressedClass: f.button.classList.contains('x-btn-pressed'),
    open: Boolean(f.document.querySelectorAll(`[data-tid="${menuTid}"]`).length),
  });
  const closed = {pressed: false, pressedClass: false, open: false};

  const same = await f.run({operation_id: 'multiline-label', expected_labels: ['A\nB']});
  const afterFirst = menuState();
  const different = await f.run({operation_id: 'single-line-label', expected_labels: ['AB']});

  assert.equal(same.status, 'SUCCEEDED', same.error?.message);
  assert.deepEqual(same.output.comparison, {matches: true, missing_labels: [], extra_labels: []});
  assert.deepEqual(afterFirst, closed);
  assert.equal(different.status, 'SUCCEEDED', different.error?.message);
  assert.deepEqual(different.output.comparison, {matches: false, missing_labels: ['AB'], extra_labels: ['A\nB']});
  assert.deepEqual(menuState(), closed);
});

test('waits for native labels to render after its menu closes and accepts a ready empty draft', async () => {
  const f = graphFixture();
  const render = f.addLabel('Late label', {delayed: true});
  const click = f.button.click;
  f.button.click = () => {
    if (f.buttonComponent.pressed) return click();
    const menu = click();
    const component = f.components.get(menu.id);
    const hide = component.hide;
    component.hide = () => {
      hide();
      setTimeout(render, 140);
    };
  };

  const delayed = await f.run({expected_labels: ['Late label']});
  assert.equal(delayed.status, 'SUCCEEDED', delayed.error?.message);
  assert.deepEqual(delayed.output.labels, ['Late label']);
  assert.equal(delayed.output.comparison.matches, true);

  const draft = graphFixture();
  const empty = await draft.run({expected_labels: []});
  assert.equal(empty.status, 'SUCCEEDED', empty.error?.message);
  assert.deepEqual(empty.output.package_ref, {path: null, persisted: false, read_only: false});
  assert.equal(empty.output.label_count, 0);
  assert.deepEqual(empty.output.comparison, {matches: true, missing_labels: [], extra_labels: []});
});

test('reports only a visible read-only warning for the exact package path from the toast root', async () => {
  const path = '/team/flow.lgp';
  const f = graphFixture({packagePath: path, readOnly: true});
  const message = file => 'Пакет "' + file + '" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение. Сохранение возможно только под другим именем.';
  const toast = (id, file) => f.addElement(f.body, 'div', {
    tid: id, text: 'Предупреждение\n' + message(file), className: 'x-window bg-notify-msg-color-warning',
    ext: {$className: 'Ext.window.Toast'},
  });
  toast('toast', '/other/flow.lgp');
  const matching = toast('toast-2', path);
  f.addElement(matching, 'div', {tid: 'toast-2;cnt;cnt;cmp'});
  const first = await f.run();
  assert.equal(first.status, 'SUCCEEDED', first.error?.message);
  assert.equal(first.output.read_only_warning, message(path));
  assert.equal(matching.isConnected, true);

  matching.style.display = 'none';
  const second = await f.run({operation_id: 'after-toast'});
  assert.equal(second.status, 'SUCCEEDED', second.error?.message);
  assert.equal(second.output.read_only_warning, null);
});

test('refuses a tab change observed while the Packages menu opens and closes its own menu', async () => {
  const f = graphFixture({packagePath: '/team/flow.lgp'});
  f.addLabel('Original');
  const workspace = f.main.Items.Workspace;
  const click = f.button.click;
  const foreignTab = f.addElement(f.body, 'div', {tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2', className: 'x-tab'});
  f.button.click = () => {
    if (f.buttonComponent.pressed) return click();
    f.tab.classList.remove('x-tab-active');
    foreignTab.classList.add('x-tab-active');
    workspace.getActiveTab = () => ({tab: {el: {dom: foreignTab}}});
    setTimeout(() => {
      foreignTab.classList.remove('x-tab-active');
      f.tab.classList.add('x-tab-active');
      workspace.getActiveTab = () => f.card;
      click();
    }, 140);
  };

  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'COLLABORATION_GRAPH_TARGET_CHANGED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {});
  assert.deepEqual(f.events, ['open menu', 'close menu']);
});

test('distinguishes invalid input, a different prepared workflow and missing preparation before touching Studio', async () => {
  const f = graphFixture();
  const invalid = await f.run({expected_labels: ['A', 1]});
  assert.equal(invalid.error.code, 'REQUEST_REJECTED');
  assert.match(invalid.error.message, /expected_labels/);

  const operation = findStudioOp('dock_collaboration_graph_check');
  assert.throws(() => operation.prepare({
    document_id: 'doc-1', workflow_id: 'wf-other', operation_id: 'graph-check',
  }, f.workspaceContext), error => {
    assert.ok(error.cause instanceof Error, 'prepare must retain the original Error as its cause');
    assert.equal(error.cause.message, 'A matching prepared Studio scenario is required');
    return true;
  });

  const wrongWorkflow = await f.run({workflow_id: 'wf-other'});
  assert.equal(wrongWorkflow.error.code, 'REQUEST_REJECTED');
  assert.match(wrongWorkflow.error.message, /IDs do not match the prepared Studio scenario/);
  assert.match(wrongWorkflow.error.message, /Use both IDs from the preparation/);
  assert.doesNotMatch(JSON.stringify(wrongWorkflow), /A matching prepared Studio scenario is required/);

  const metadata = f.workspaceContext.studioWorkspace.metadata;
  metadata.workspaceReady = false;
  metadata.workspacePreparation = null;
  const unprepared = await f.run();
  assert.equal(unprepared.error.code, 'REQUEST_REJECTED');
  assert.match(unprepared.error.message, /No Studio scenario is prepared/);
  assert.match(unprepared.error.message, /prepare the intended Studio 7\.4\.2 scenario/);
  assert.deepEqual(f.events, []);
});

test('distinguishes a changed workflow from a lost Studio session before opening the menu', async () => {
  const f = graphFixture();
  const original = f.controller.Node.data.node;
  f.controller.Node.data.node = {};
  const changed = await f.run();
  assert.equal(changed.status, 'NOT_APPLIED');
  assert.equal(changed.error.code, 'COLLABORATION_GRAPH_TARGET_CHANGED');
  assert.match(changed.error.message, /The active Studio workflow changed/);
  assert.match(changed.error.message, /Select and prepare the intended workflow/);

  f.controller.Node.data.node = original;
  f.main.FMapTree.FServerConnection.Connected = false;
  const unavailable = await f.run({operation_id: 'session-lost'});
  assert.equal(unavailable.status, 'NOT_APPLIED');
  assert.equal(unavailable.error.code, 'COLLABORATION_GRAPH_TARGET_CHANGED');
  assert.match(unavailable.error.message, /The original Studio session is unavailable/);
  assert.match(unavailable.error.message, /Check the Studio connection and active tab/);
  assert.deepEqual(f.events, []);
});

test('refuses a pre-existing dialog or Packages menu without interacting with it', async () => {
  const f = graphFixture();
  const dialog = f.showErrorDialog();
  const blocked = await f.run();
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.error.code, 'COLLABORATION_GRAPH_UI_BLOCKED');
  assert.equal(dialog.isConnected, true);

  dialog.remove();
  const menu = f.openMenu();
  const preExisting = await f.run({operation_id: 'menu-blocked'});
  assert.equal(preExisting.status, 'NOT_APPLIED');
  assert.equal(preExisting.error.code, 'COLLABORATION_GRAPH_UI_BLOCKED');
  assert.equal(menu.isConnected, true);
  assert.deepEqual(f.events, []);
});

test('refuses to click a Packages button that is already pressed while its menu is hidden', async () => {
  for (const nativePressed of [true, false]) {
    const f = graphFixture();
    f.buttonComponent.pressed = nativePressed;
    if (!nativePressed) f.button.classList.add('x-btn-pressed');
    let clicks = 0;
    const click = f.button.click;
    f.button.click = () => {
      clicks++;
      return click();
    };

    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(clicks, 0);
    assert.equal(result.error.code, 'COLLABORATION_GRAPH_UI_BLOCKED');
    assert.match(result.error.message, /Release the Packages button in Studio/);
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.effect_possible, false);
  }
});

test('allows a new observation after the Packages button fails to open a menu', async () => {
  const f = graphFixture();
  const click = f.button.click;
  f.button.click = () => f.events.push('attempt to open menu');
  const absent = await f.run();
  assert.equal(absent.status, 'NOT_APPLIED');
  assert.equal(absent.error.code, 'COLLABORATION_GRAPH_MENU_UNAVAILABLE');
  assert.equal(absent.cleanup_complete, true);
  assert.equal(absent.effect_possible, false);

  f.button.click = click;
  const next = await f.run({operation_id: 'menu-available'});
  assert.equal(next.status, 'SUCCEEDED', next.error?.message);
  assert.deepEqual(f.events, ['attempt to open menu', 'open menu', 'close menu']);
});

test('closes the owned menu through the native toggle when its backdrop covers the Packages button', async () => {
  const f = graphFixture();
  const click = f.button.click;
  let backdrop;
  f.button.click = () => {
    assert.equal(f.buttonComponent.pressed, false, 'The backdrop blocks the second click');
    const menu = click();
    backdrop = f.addElement(f.body, 'div', {className: 'x-mask'});
    backdrop.rect = f.button.rect;
    const component = f.components.get(menu.id);
    component.zIndexManager = {getActive: () => component, mask: {dom: backdrop}};
    const hide = component.hide;
    component.hide = () => {
      hide();
      backdrop.remove();
    };
  };

  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.buttonComponent.pressed, false);
  assert.equal(backdrop.isConnected, false);
  assert.deepEqual(f.events, ['open menu', 'close menu']);
});

test('reports incomplete cleanup if the Packages button stays pressed with no menu', async () => {
  for (const opened of [true, false]) {
    const f = graphFixture();
    const click = f.button.click;
    let menu;
    f.button.click = () => {
      if (!opened) {
        f.buttonComponent.pressed = true;
        return;
      }
      if (f.buttonComponent.pressed) {
        f.components.get(menu.id).hide();
        return;
      }
      menu = click();
    };

    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'COLLABORATION_GRAPH_MENU_NOT_CLOSED');
    assert.match(result.error.message, /release the Packages button in Studio/);
    assert.equal(result.cleanup_complete, false);
    assert.equal(result.effect_possible, false);
    assert.equal(f.buttonComponent.pressed, true);
    assert.equal(menu?.isConnected ?? false, false);
  }
});

test('waits for the original canvas to become visible again after the owned menu closes', async () => {
  const f = graphFixture();
  f.addLabel('Original');
  const click = f.button.click;
  f.button.click = () => {
    if (f.buttonComponent.pressed) return click();
    const menu = click();
    f.canvas.style.visibility = 'hidden';
    const component = f.components.get(menu.id);
    const hide = component.hide;
    component.hide = () => {
      hide();
      setTimeout(() => { f.canvas.style.visibility = ''; }, 120);
    };
  };
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.labels, ['Original']);
  assert.deepEqual(f.events, ['open menu', 'close menu']);
});
