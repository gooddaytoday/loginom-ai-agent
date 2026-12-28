import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const toolName = 'dock_visualizer_table_wizard_preview';
const request = {
  operation_id: 'wizard-preview-1', document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'node-1', action: 'read',
};

test('registers wizard preview with the guarded Studio action runtime', () => {
  const operation = findStudioOp(toolName);
  assert.equal(operation?.action.action_key, 'visualizer.table.wizard_preview');
  const studio = createStudioFixture();
  assert.equal(operation.prepare(request, studio.workspaceContext).browserTask.documentId, 'doc-1');
  assert.throws(() => operation.prepare(request, createStudioFixture({readOnly: true}).workspaceContext),
    /WIZARD_PREVIEW_SCENARIO_REQUIRED/);
});

test('describes index precedence and how to target numeric labels within the Studio tool budget', () => {
  const description = findStudioOp(toolName).tool.description;
  assert.match(description, /zero-based string index takes precedence over an exact label/i);
  assert.match(description, /numeric labels.*own index from the returned columns/i);
  assert.ok(Buffer.byteLength(description) <= 564);
});

function makePreview({
  startInWizard = false, active = false, noPreview = false, disabledPreview = false,
  scriptError = false, closeConfirm = false, beforeCloseConfirm, onReadCell, rowText = () => '', sourceRows = 120,
  wizardMasks = false, loadingMask, closeLoadingMask, deactivationMask,
  physicalOnly = false, missNext = false, coverNext = false, modalRace = false, strictMenu = false,
  buffered = false, missingRow, storeCounts = {}, wrappedCell = false, unknownHeaders = false, virtualRow,
  declared = false, delayedRefresh = false,
  labels = ['ID', 'Precise amount', 'Event date', 'Category', 'Spare'],
} = {}) {
  const fixture = createStudioFixture();
  const {document, addElement, controller, components, workflow, globals} = fixture;
  const prefix = 'MF;TF-1';
  const base = prefix + ';WizrdMCF';
  const formTid = base + ';JavaScriptOutputPreviewForm';
  const graph = controller.FController;
  const tab = addElement(document.body, 'div', {tid: prefix});
  graph.FView.el.dom = addElement(tab, 'div', {tid: prefix + ';ModelForm'});
  const node = {FGuid: request.node_id, data: {Status: active ? 4 : 0}};
  const events = [];
  let selection = [];
  let statusAfterSetup = active ? 4 : 0;
  graph.FDiagram = {
    FNodes: {FCollection: [node]},
    GetSelectedNodes: () => selection, GetSelectedAnnotations: () => [],
    SelectItems: nodes => { events.push('select'); selection = nodes; },
  };
  const handlers = new Map();
  const wireButton = (element, handler, mouseOnly = physicalOnly) => {
    element.rect = {x: 400, y: 30 + handlers.size * 25, width: 100, height: 20};
    element.click = mouseOnly ? () => {} : handler;
    handlers.set(element, handler);
    return element;
  };
  const button = (parent, tid, handler, text) =>
    wireButton(addElement(parent, 'button', {tid, text, ext: {}}), handler);
  const records = Array.from({length: sourceRows}, (_, i) => ({
    data: declared ? [17.13, 'kept', 23] : [i + 1, 123.456789, '2025-01-02T09:15:37', i ? '' : null, rowText(i)],
  })).slice(0, 100);
  let columns;
  let wizard, preview;
  let fields;
  let pendingRefresh, refreshStore;
  const refreshSubscriptions = [];
  const cmp = el => components.get(el.id);
  const closeWizard = () => {
    events.push('close-wizard');
    wizard.remove();
    if (declared) {
      preview?.remove();
      preview = null;
    }
    controller.FController = graph;
    controller.Node.data.node = workflow;
  };

  function hidePreview() {
    cmp(preview).hidden = true;
    preview.style.display = 'none';
    cmp(preview).emit('hide');
  }

  function showPreview() {
    events.push('open-preview');
    const cached = Boolean(preview);
    if (!preview) {
      preview = addElement(document.body, 'div', {tid: formTid, className: 'x-window', ext: {}});
      const listeners = {hide: new Set(), destroy: new Set()};
      Object.assign(cmp(preview), {
        on: (event, listener) => listeners[event].add(listener),
        un: (event, listener) => listeners[event].delete(listener),
        emit: event => { for (const listener of listeners[event]) listener(); },
      });
      button(preview, formTid + ';p.h;close', () => {
        events.push('close-preview');
        hidePreview();
      });
    }
    preview.style.display = 'block';
    Object.assign(cmp(preview), {hidden: false, Controller: {FLoaded: true}});
    if (cached && delayedRefresh) {
      pendingRefresh = () => {
        cmp(preview).Controller.FLoaded = false;
        refreshStore.emit('clear');
        pendingRefresh = () => {
          loadPreview();
          cmp(preview).Controller.FLoaded = true;
        };
      };
      return;
    }
    if (!cached || !declared) loadPreview();
  }

  function observeRefresh(target, names) {
    const listeners = new Map(names.map(name => [name, new Set()]));
    Object.assign(target, {
      on(event, listener) {
        refreshSubscriptions.push(['on', event]);
        listeners.get(event).add(listener);
      },
      un(event, listener) {
        assert.ok(listeners.get(event).delete(listener));
        refreshSubscriptions.push(['un', event]);
      },
      emit(event) { for (const listener of listeners.get(event)) listener(); },
    });
  }

  function loadPreview() {
    for (const panel of preview.querySelectorAll(`[data-tid="${formTid};PreviewPanel;cntErrorInfo"]`)) panel.remove();
    if (scriptError) {
      events.push('error');
      const toast = addElement(document.body, 'div', {className: 'x-window bg-notify-msg-color-error',
        text: 'Script preview failed', ext: {$className: 'Ext.window.Toast'}});
      cmp(toast).close = () => { events.push('close-toast'); toast.remove(); };
      addElement(preview, 'div', {tid: formTid + ';PreviewPanel;cntErrorInfo', text: 'Script preview failed'});
      return;
    }
    const grid = addElement(preview, 'div', {tid: formTid + ';grdPreview', ext: {}});
    for (const previous of preview.children.filter(el => el !== grid && el.getAttribute('data-tid') === formTid + ';grdPreview')) {
      previous.remove();
    }
    columns = labels.map((text, index) => {
      const el = addElement(grid, 'div', {ext: {}});
      const cell = addElement(grid, 'td');
      const inner = addElement(cell, 'div', {className: 'x-grid-cell-inner'});
      return {id: el.id, text, dataIndex: unknownHeaders ? text : String(index), el: {dom: el}, hidden: false, locked: false, cell, inner};
    });
    let row = records[0];
    const part = locked => {
      const getGridColumns = () => columns.filter(col => col.locked === locked);
      let anchor, menuEl;
      const menu = {
        hide() {
          menuEl.remove();
          anchor = undefined;
        },
        getComponent(id) {
          assert.ok(anchor);
          if (id === 'columnItem') return {
            getMenu: () => ({items: {findBy: predicate => getGridColumns().map(col => ({
              headerId: col.id,
              setChecked(value) { events.push(value ? 'show' : 'hide'); col.hidden = !value; },
            })).find(predicate)}}),
          };
          const el = addElement(menuEl, 'button');
          wireButton(el, () => {
            assert.equal(menuEl.isConnected, true);
            events.push(id);
            anchor.locked = id === 'lockItem';
            menu.hide();
          }, physicalOnly || strictMenu);
          return {el: {dom: el}};
        },
      };
      return {
        headerCt: {
          getGridColumns, getVisibleGridColumns: () => getGridColumns().filter(col => !col.hidden),
          showMenuBy(_event, el, column) {
            assert.equal(el, column.el.dom);
            anchor = column;
            menuEl = addElement(document.body, 'div', {className: 'x-menu'});
          },
          getMenu: () => menu,
        },
        getView: () => ({
          getNode: record => record === row ? grid : null,
          getCell(record, column) {
            if (record === records[virtualRow] && record !== row) {
              throw TypeError("Cannot read properties of null (reading 'down')");
            }
            if (record !== row) return null;
            onReadCell?.(record);
            const display = declared ? record.data.map(String) : [String(record.data[0]), '123,46', '02.01.2025, 09:15', '\u00a0',
              record.data[4] || '\u00a0'];
            column.inner.textContent = display[Number(column.dataIndex)];
            return wrappedCell ? {dom: column.cell} : column.cell;
          },
        }),
        ensureVisible(record) { row = record; },
      };
    };
    Object.assign(cmp(grid), {lockedGrid: part(true), normalGrid: part(false), getStore: () => store});
    const store = buffered ? {
      isBufferedStore: true, remoteFilter: true,
      isLoaded: () => false, isLoading: () => Boolean(storeCounts.loading),
      getCount: () => 'count' in storeCounts ? storeCounts.count : records.length,
      getTotalCount: () => 'total' in storeCounts ? storeCounts.total : records.length,
      getAt: i => i === missingRow ? undefined : records[i],
    } : fixture.makeStore(records);
    if (delayedRefresh) {
      refreshStore = store;
      observeRefresh(cmp(grid), ['reconfigure']);
      observeRefresh(refreshStore, ['clear', 'beforeload', 'load']);
    }
  }

  function showWizard() {
    events.push('open-wizard');
    wizard = fixture.addWizard();
    const owner = {FGuid: node.FGuid, FModelNode: node.data, ParentNode: workflow};
    controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode: owner});
    controller.FController = {FView: {el: {dom: wizard}}, FModelNode: node.data};
    button(wizard, base + ';btnClose', () => {
      if (!closeConfirm) return closeWizard();
      beforeCloseConfirm?.(fields);
      const confirmation = fixture.showCloseConfirm(wizard);
      if (closeLoadingMask) addElement(wizard, 'div', {className: closeLoadingMask});
      const dismiss = () => {
        confirmation.mask.remove();
        confirmation.dialog.remove();
        fixture.WindowManager.front = null;
        fixture.WindowManager.mask = null;
        wizard.className = wizard.className.replace('bg-mask-message', '').trim();
      };
      button(confirmation.dialog, 'msgbox;tlb;cancel', () => {
        events.push('keep-draft');
        dismiss();
      }, 'Нет');
      wireButton(confirmation.yesButton, () => {
        dismiss();
        closeWizard();
      });
    });
    const first = addElement(wizard, 'div', {tid: base + ';JavaScriptColumnsWizard'});
    if (wizardMasks) {
      wizard.className = 'bg-mask-message';
      const disabledColumns = addElement(wizard, 'div', {className: 'x-item-disabled'});
      addElement(disabledColumns, 'div', {className: 'x-mask'});
    }
    if (loadingMask) addElement(first, 'div', {className: loadingMask});
    const columnSettings = {DefaultUsageType: 'Input'};
    const columnStore = fixture.makeStore([{data: columnSettings}]);
    addElement(first, 'div', {tid: base + ';JavaScriptColumnsWizard;grdColumns',
      ext: {getStore: () => columnStore}});
    if (noPreview) return;
    const next = button(wizard, base + ';btnNext', () => {
      if (missNext) return;
      events.push('next');
      first.style.display = 'none';
      next.remove();
      const code = addElement(wizard, 'div', {tid: base + ';JavaScriptCodeWizard'});
      const editor = addElement(code, 'div', {className: 'CodeMirror'});
      editor.value = 'original script';
      editor.CodeMirror = {getValue: () => editor.value};
      const input = Object.assign(addElement(code, 'input'), {type: 'text', value: 'original text'});
      const checkbox = Object.assign(addElement(code, 'input'), {type: 'checkbox', value: 'on', checked: false});
      const radio = Object.assign(addElement(code, 'input'), {type: 'radio', value: 'on', checked: false});
      const extCheck = addElement(code, 'input', {tid: base + ';BooleanPropEdit;ValueControl',
        attrs: {type: 'button', role: 'checkbox'}, className: 'x-form-type-checkbox'});
      extCheck.type = 'button';
      fields = {code, editor, input, checkbox, radio, extCheck, columnSettings};
      button(code, base + ';JavaScriptCodeWizard;btnPreview', showPreview).disabled = disabledPreview;
    });
    if (coverNext) {
      const cover = addElement(wizard, 'div');
      cover.rect = next.rect;
    }
  }

  button(graph.FView.el.dom, prefix + ';ModelForm;btnSetup', () => {
    events.push('setup');
    if (modalRace) statusAfterSetup = 4;
    if (statusAfterSetup !== 4) return showWizard();
    const dialog = addElement(document.body, 'div', {className: 'x-window x-message-box', ext: {}});
    addElement(dialog, 'div', {tid: 'msgbox;cnt;cnt', text: 'Настройка узла приведет к его деактивации.'});
    if (deactivationMask) tab.className = deactivationMask;
    const dismiss = () => {
      tab.className = '';
      dialog.remove();
    };
    const activate = () => {
      events.push('deactivate');
      node.data.Status = 0;
      statusAfterSetup = 0;
      dismiss();
      showWizard();
    };
    button(dialog, 'msgbox;tlb;yes', activate, 'Да');
    button(dialog, 'msgbox;tlb;no', activate, 'Да, больше не спрашивать');
    button(dialog, 'msgbox;tlb;cancel', () => {
      events.push('decline-deactivation');
      dismiss();
    }, 'Нет');
  });
  if (startInWizard) showWizard();
  let elapsed = 0;
  const clock = {now: () => Date.now() + elapsed};
  const page = {
    ...fixture.page,
    mouse: {
      async click(x, y) {
        const element = document.elementFromPoint(x, y);
        const handler = handlers.get(element);
        assert.ok(handler, 'physical pointer must hit the intended button');
        handler();
      },
    },
    async waitForTimeout(ms) {
      elapsed += ms;
      const refresh = pendingRefresh;
      pendingRefresh = undefined;
      refresh?.();
    },
    async evaluate(code) {
      return structuredClone(await runInNewContext(code, globals));
    },
  };
  const runtime = createActionRuntime({
    studioWorkspace: fixture.workspaceContext.studioWorkspace,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: async code => {
      elapsed = 0;
      return structuredClone(await runInNewContext(code, {Buffer: undefined, Date: clock})(page));
    },
  });
  let operation = 0;
  const run = (args = {}) => {
    const input = {...request, operation_id: 'preview-call-' + ++operation, ...args};
    if (input.node_id === undefined) delete input.node_id;
    return runtime.runStudioOp(findStudioOp(toolName), input);
  };
  return {run, events, document, prefix: formTid, preview: () => preview, columns: () => columns, node,
    closeWizard, showWizard, wizard: () => wizard, fields: () => fields, refreshSubscriptions,
    reopenManually(replace) {
      if (replace) {
        cmp(preview).emit('destroy');
        preview.remove();
        preview = null;
      } else {
        hidePreview();
      }
      showPreview();
    },
    setScriptError: value => { scriptError = value; },
  };
}

test('reads displayed cells across the entire capped preview and returns to the graph', async () => {
  const studio = makePreview({closeConfirm: true});
  const result = await studio.run({max_rows: 100});
  assert.equal(result.status, 'SUCCEEDED');
  const output = result.output;
  assert.equal(output.row_cap, 100);
  assert.equal(output.row_count, 100);
  assert.equal(output.rows.length, 100);
  assert.equal(output.row_cap_reached, true);
  assert.equal(output.rows_truncated, true);
  assert.deepEqual(output.rows[0], ['1', '123,46', '02.01.2025, 09:15', null, '']);
  assert.deepEqual(output.rows[99], ['100', '123,46', '02.01.2025, 09:15', '', '']);
  assert.deepEqual(output.capabilities, {
    sort: false, filter: false, format: false, search: false, column_visibility: true, column_pin: true,
  });
  assert.equal(output.returned_to_scenario, true);
  assert.equal(output.wizard_open, false);
  assert.equal(output.package_saved, false);
  assert.deepEqual(studio.events, ['select', 'setup', 'open-wizard', 'next', 'open-preview', 'close-preview', 'close-wizard']);
  assert.equal(studio.preview().isConnected, true);
  assert.equal(studio.preview().style.display, 'none');
});

test('renders BufferedRenderer row 56 before reading its cells', async () => {
  const studio = makePreview({buffered: true, virtualRow: 56});
  const result = await studio.run({max_rows: 100});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.rows.length, 100);
  assert.deepEqual(result.output.rows[56], ['57', '123,46', '02.01.2025, 09:15', '', '']);
});

test('reads from the graph with the wizard root mask and disabled columns mask', async () => {
  const studio = makePreview({wizardMasks: true});
  const result = await studio.run({max_rows: 1});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows, [['1', '123,46', '02.01.2025, 09:15', null, '']]);
  assert.equal(result.output.wizard_open, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 0);
});

test('blocks wizard navigation while a loading mask is visible', async t => {
  for (const loadingMask of ['x-mask-msg', 'x-mask']) {
    await t.test(loadingMask, async () => {
      const studio = makePreview({wizardMasks: true, loadingMask});
      const result = await studio.run();
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'WIZARD_PREVIEW_UNCONFIRMED');
      assert.deepEqual(studio.events, ['select', 'setup', 'open-wizard']);
    });
  }
});

test('reports complete rows only when the preview store is below its cap', async () => {
  for (const sourceRows of [99, 100]) {
    const result = await makePreview({sourceRows}).run({max_rows: 100});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.row_count, sourceRows);
    assert.equal(result.output.rows.length, sourceRows);
    assert.equal(result.output.row_cap_reached, sourceRows === 100);
    assert.equal(result.output.rows_truncated, sourceRows === 100);
  }
});

test('uses the open header menu to hide, show, pin and unpin by exact label or index', async () => {
  const studio = makePreview({startInWizard: true, strictMenu: true});
  const first = await studio.run({
    action: 'columns', columns: {hide: ['Spare'], pin: ['1']}, close_preview: false,
  });
  assert.equal(first.status, 'SUCCEEDED');
  assert.equal(first.output.preview_open, true);
  assert.deepEqual(first.output.columns[0], {index: '1', label: 'Precise amount', visible: true, pinned: true});
  assert.equal(first.output.columns.find(c => c.index === '4').visible, false);
  assert.deepEqual(first.output.rows[0], ['123,46', '1', '02.01.2025, 09:15', null]);

  const second = await studio.run({
    operation_id: 'wizard-preview-2', action: 'columns', columns: {show: ['4'], unpin: ['Precise amount']},
  });
  assert.equal(second.status, 'SUCCEEDED');
  assert.ok(second.output.columns.every(c => c.visible && !c.pinned));
  assert.equal(second.output.rows[0].length, 5);
  assert.equal(second.output.wizard_open, true);
  assert.deepEqual(studio.events.filter(e => ['show', 'hide', 'lockItem', 'unlockItem'].includes(e)),
    ['lockItem', 'hide', 'show', 'unlockItem']);
});

test('reopens the preview with reset columns and keeps the original wizard open', async () => {
  const studio = makePreview({startInWizard: true});
  const result = await studio.run({
    node_id: undefined, action: 'columns', columns: {hide: ['Spare'], pin: ['ID']},
    reopen_preview: true, return_to_scenario: false,
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.node_id, request.node_id);
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.wizard_open, true);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, false);
  assert.ok(result.output.columns.every(col => col.visible && !col.pinned));
  assert.equal(studio.events.filter(e => e === 'open-preview').length, 2);
  assert.equal(studio.events.filter(e => e === 'close-preview').length, 2);
});

const declaredLabels = ['Amount', 'Note', 'Code'];
const leavePreviewOpen = {return_to_scenario: false, close_preview: false};

async function changeDeclaredLayout(studio) {
  const changed = await studio.run({
    ...leavePreviewOpen, action: 'columns', columns: {hide: ['Amount'], pin: ['Note']}, max_rows: 0,
  });
  assert.equal(changed.status, 'SUCCEEDED');
  assert.deepEqual(changed.output.columns.map(({label, visible, pinned}) => [label, visible, pinned]),
    [['Note', true, true], ['Code', true, false], ['Amount', false, false]]);
}

test('resets the cached declared layout in a later call and returns to the graph', async () => {
  const studio = makePreview({declared: true, labels: declaredLabels, closeConfirm: true, sourceRows: 1});
  await changeDeclaredLayout(studio);

  const result = await studio.run({reopen_preview: true, return_to_scenario: true});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.wizard_open, false);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.deepEqual(result.output.columns, declaredLabels.map((label, index) =>
    ({index: String(index), label, visible: true, pinned: false})));
  assert.deepEqual(result.output.rows, [['17.13', 'kept', '23']]);
  assert.equal(studio.events.filter(event => event === 'setup').length, 2);
});

test('keeps ownership of the replacement declared wizard for a later return', async () => {
  const studio = makePreview({declared: true, labels: declaredLabels, closeConfirm: true, sourceRows: 1});
  await changeDeclaredLayout(studio);
  const wizard = studio.fields().editor;
  const preview = studio.preview();

  const reopened = await studio.run({...leavePreviewOpen, reopen_preview: true});
  assert.equal(reopened.status, 'SUCCEEDED');
  assert.equal(reopened.output.wizard_opened_by_tool, false);
  assert.equal(reopened.output.wizard_open, true);
  assert.equal(reopened.output.preview_open, true);
  assert.equal(reopened.output.returned_to_scenario, false);
  assert.equal(wizard.isConnected, false);
  assert.notEqual(studio.preview(), preview);

  const returned = await studio.run({return_to_scenario: true});
  assert.equal(returned.status, 'SUCCEEDED');
  assert.equal(returned.output.returned_to_scenario, true);
  assert.equal(returned.output.wizard_opened_by_tool, false);
  assert.equal(studio.events.filter(event => event === 'close-wizard').length, 2);
});

test('preserves manual drafts when reopening a declared preview', async t => {
  await t.test('edit during reset confirmation', async () => {
    const studio = makePreview({declared: true, labels: declaredLabels, closeConfirm: true,
      beforeCloseConfirm: ({editor}) => { editor.value = 'edited script'; }});
    await changeDeclaredLayout(studio);
    const editor = studio.fields().editor;

    const result = await studio.run({...leavePreviewOpen, reopen_preview: true});
    assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
    assert.equal(result.output.wizard_open, true);
    assert.equal(result.output.preview_open, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(studio.events.at(-1), 'keep-draft');
    assert.equal(editor.isConnected, true);
    assert.equal(editor.value, 'edited script');
  });
  await t.test('edit before reopening', async () => {
    const studio = makePreview({declared: true, labels: declaredLabels, closeConfirm: true});
    await changeDeclaredLayout(studio);
    const editor = studio.fields().editor;
    editor.value = 'edited script';

    const result = await studio.run({reopen_preview: true, return_to_scenario: true});
    assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
    assert.equal(result.output.wizard_open, true);
    assert.equal(result.output.preview_open, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(studio.events.at(-1), 'close-preview');
    assert.equal(editor.isConnected, true);
    assert.equal(editor.value, 'edited script');
  });
  for (const [options, status] of [
    [{action: 'read'}, 'NOT_APPLIED'],
    [{action: 'columns', columns: {show: ['Amount']}}, 'FAILED'],
  ]) {
    await t.test(`wizard opened by the user (${options.action})`, async () => {
      let confirmations = 0;
      const studio = makePreview({declared: true, labels: declaredLabels, closeConfirm: true, startInWizard: true,
        beforeCloseConfirm: () => { confirmations++; }});
      await changeDeclaredLayout(studio);
      assert.equal(studio.wizard().contains(studio.preview()), false);
      const editor = studio.fields().editor;
      editor.value = 'edited script';

      const result = await studio.run({...leavePreviewOpen, ...options, reopen_preview: true});
      assert.equal(result.status, status);
      assert.equal(result.effect_possible, options.action === 'columns');
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
      assert.equal(result.output.package_saved, false);
      assert.equal(result.output.wizard_open, true);
      assert.equal(result.output.preview_open, false);
      assert.equal(result.output.returned_to_scenario, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(editor.isConnected, true);
      assert.equal(editor.value, 'edited script');
      assert.equal(confirmations, 0);
    });
  }
});

test('waits for the reopened preview to refresh before reading a cached loaded grid', async () => {
  const studio = makePreview({delayedRefresh: true, closeConfirm: true, sourceRows: 1});
  const changed = await studio.run({
    ...leavePreviewOpen, action: 'columns', columns: {hide: ['Spare'], pin: ['ID']},
  });
  assert.equal(changed.status, 'SUCCEEDED');
  assert.equal(changed.output.columns.find(col => col.label === 'Spare').visible, false);
  assert.equal(changed.output.columns.find(col => col.label === 'ID').pinned, true);
  assert.equal(studio.wizard().contains(studio.preview()), false);

  const reopened = await studio.run({...leavePreviewOpen, reopen_preview: true});
  assert.equal(reopened.status, 'SUCCEEDED');
  assert.ok(reopened.output.columns.every(col => col.visible && !col.pinned));
  assert.equal(studio.events.filter(event => event === 'setup').length, 1);
  for (const event of ['clear', 'beforeload', 'load', 'reconfigure']) {
    assert.deepEqual(studio.refreshSubscriptions.filter(([, name]) => name === event),
      [['on', event], ['un', event]]);
  }
});

test('returns from a clean pre-existing wizard on explicit request', async () => {
  const studio = makePreview({startInWizard: true});
  const result = await studio.run({return_to_scenario: true, close_preview: false, max_rows: 0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.wizard_open, false);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.rows.length, 0);
  assert.equal(result.output.rows_truncated, true);
  assert.ok(studio.events.includes('close-wizard'));
});

test('keeps the draft after preview continuity is broken', async t => {
  for (const [mode, closePreview, replace] of [
    ['tool closes preview', true, false],
    ['user hides and reopens the same dialog', false, false],
    ['user destroys and replaces the dialog', false, true],
  ]) {
    await t.test(mode, async () => {
      const studio = makePreview({closeConfirm: true});
      const opened = await studio.run({
        close_preview: closePreview, return_to_scenario: false, max_rows: 0,
      });
      assert.equal(opened.status, 'SUCCEEDED');
      assert.equal(opened.output.preview_open, !closePreview);
      if (!closePreview) {
        const dialog = studio.preview();
        studio.reopenManually(replace);
        assert.equal(studio.preview() === dialog, !replace);
      }

      const result = await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
      assert.equal(result.output.wizard_open, true);
      assert.equal(studio.events.at(-1), 'keep-draft');
    });
  }
});

test('returns from the same tool-opened wizard on a later explicit request', async () => {
  const studio = makePreview({closeConfirm: true});
  const opened = await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0});
  assert.equal(opened.status, 'SUCCEEDED');
  assert.equal(opened.output.wizard_opened_by_tool, true);
  assert.equal(opened.output.wizard_open, true);

  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.wizard_open, false);
  assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 0);
  assert.equal(studio.events.at(-1), 'close-wizard');
});

test('keeps ownership through a successful column call in the same unchanged wizard', async () => {
  const studio = makePreview({closeConfirm: true});
  const opened = await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0});
  assert.equal(opened.status, 'SUCCEEDED');
  const configured = await studio.run({
    action: 'columns', columns: {hide: ['Spare']}, return_to_scenario: false, close_preview: false, max_rows: 0,
  });
  assert.equal(configured.status, 'SUCCEEDED');
  assert.equal(configured.output.wizard_open, true);
  assert.equal(configured.output.wizard_opened_by_tool, false);
  assert.ok(studio.events.includes('hide'));

  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.wizard_open, false);
  assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 0);
});

test('tracks a tool-reopened preview when it stays open for the next call', async t => {
  for (const manualReopen of [false, true]) {
    await t.test(manualReopen ? 'user breaks continuity' : 'preview stays open', async () => {
      const studio = makePreview({closeConfirm: true});
      const stay = {return_to_scenario: false, close_preview: false, max_rows: 0};
      assert.equal((await studio.run(stay)).status, 'SUCCEEDED');
      const reopened = await studio.run({...stay, reopen_preview: true});
      assert.equal(reopened.status, 'SUCCEEDED');
      assert.equal(reopened.output.preview_open, true);
      assert.equal(studio.events.filter(event => event === 'open-preview').length, 2);
      if (manualReopen) studio.reopenManually(false);

      const result = await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, manualReopen ? 'WIZARD_PREVIEW_UNSAVED_CHANGES' : undefined);
      assert.equal(result.output.returned_to_scenario, !manualReopen);
    });
  }
});

test('keeps the wizard after a manual preview reopen during row reads', async t => {
  for (const returns of [true, false]) {
    await t.test(returns ? 'return in the same call' : 'return in the next call', async () => {
      let manuallyReopened = false;
      const studio = makePreview({closeConfirm: true, onReadCell: record => {
        if (manuallyReopened || record.data[0] !== 2) return;
        manuallyReopened = true;
        studio.reopenManually(false);
      }});
      const read = await studio.run({
        reopen_preview: true, max_rows: 100, return_to_scenario: returns, close_preview: false,
      });
      assert.equal(manuallyReopened, true);
      if (!returns) {
        assert.equal(read.status, 'SUCCEEDED');
        assert.equal(read.output.preview_open, true);
      }

      const result = returns ? read : await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES', result.status);
      assert.equal(result.output.wizard_open, true);
      assert.equal(studio.events.at(-1), 'keep-draft');
      assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 1);
    });
  }
});

test('declines discarding edits to a wizard left open by the tool', async t => {
  for (const [field, property, value] of [
    ['editor', 'value', 'edited script'],
    ['input', 'value', 'edited text'],
    ['checkbox', 'checked', true],
    ['radio', 'checked', true],
  ]) {
    await t.test(field, async () => {
      const studio = makePreview({closeConfirm: true});
      assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');
      const control = studio.fields()[field];
      control[property] = value;

      const result = await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
      assert.equal(result.output.wizard_open, true);
      assert.equal(studio.events.at(-1), 'keep-draft');
      assert.equal(control.isConnected, true);
      assert.equal(control[property], value);
    });
  }
});

test('keeps edits to mounted ExtJS wizard controls and stores', async t => {
  for (const [label, change, value] of [
    ['hidden column settings', ({columnSettings}) => { columnSettings.DefaultUsageType = 'Output'; },
      ({columnSettings}) => columnSettings.DefaultUsageType === 'Output'],
    ['ExtJS checkbox', ({extCheck}) => extCheck.classList.add('x-form-cb-checked'),
      ({extCheck}) => extCheck.classList.contains('x-form-cb-checked')],
  ]) {
    await t.test(label, async () => {
      const studio = makePreview({closeConfirm: true});
      const opened = await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0});
      assert.equal(opened.status, 'SUCCEEDED');
      change(studio.fields());

      const result = await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
      assert.equal(result.output.wizard_open, true);
      assert.equal(studio.events.at(-1), 'keep-draft');
      assert.ok(value(studio.fields()));
    });
  }
});

test('keeps a late edit when returning to the graph in one call', async () => {
  const studio = makePreview({closeConfirm: true, beforeCloseConfirm: ({editor}) => {
    editor.value = 'late edit from the graph';
  }});
  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.output.wizard_open, true);
  assert.equal(studio.events.at(-1), 'keep-draft');
  assert.equal(studio.fields().editor.CodeMirror.getValue(), 'late edit from the graph');
});

test('keeps the wizard open when the editor snapshot cannot be read', async () => {
  const studio = makePreview({closeConfirm: true, beforeCloseConfirm: ({editor}) => {
    editor.CodeMirror.getValue = () => { throw Error('editor unavailable'); };
  }});
  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.output.wizard_open, true);
  assert.equal(studio.events.at(-1), 'keep-draft');
});

test('keeps the preview and ownership after a pre-mutation refusal and returns on reopen', async t => {
  for (const [suffix, hide] of [
    ['INVALID', ['ID']],
    ['COLUMN_UNAVAILABLE', ['missing']],
    ['COLUMN_AMBIGUOUS', ['Category']],
  ]) {
    await t.test(suffix, async () => {
      const studio = makePreview({closeConfirm: true,
        labels: ['ID', 'Precise amount', 'Event date', 'Category', 'Category']});
      const stay = {return_to_scenario: false, close_preview: false, max_rows: 0};
      const opened = await studio.run({...stay, action: 'columns', columns: {pin: ['ID'], hide: ['4']}});
      assert.equal(opened.status, 'SUCCEEDED');
      assert.equal(opened.output.preview_open, true);
      const dialog = studio.preview();
      const events = [...studio.events];

      const refused = await studio.run({...stay, action: 'columns', columns: {hide}});
      assert.equal(refused.status, 'NOT_APPLIED');
      assert.equal(refused.error?.code, 'WIZARD_PREVIEW_' + suffix);
      assert.deepEqual(refused.output, {
        wizard_open: true, preview_open: true, returned_to_scenario: false, package_saved: false,
      });
      assert.equal(dialog.style.display, 'block');
      assert.equal(studio.columns()[0].locked, true);
      assert.equal(studio.columns()[4].hidden, true);
      assert.deepEqual(studio.events, events);

      const result = await studio.run({reopen_preview: true, return_to_scenario: true, max_rows: 0});
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.equal(result.output.wizard_opened_by_tool, false);
      assert.equal(result.output.returned_to_scenario, true);
      assert.equal(result.output.wizard_open, false);
      assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 0);
    });
  }
});

test('rechecks edits made after entry before choosing a close confirmation', async () => {
  const studio = makePreview({closeConfirm: true, beforeCloseConfirm: ({editor}) => {
    editor.value = 'late edit';
  }});
  assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');

  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.output.wizard_open, true);
  assert.equal(studio.events.at(-1), 'keep-draft');
  assert.equal(studio.fields().editor.CodeMirror.getValue(), 'late edit');
});

test('revokes ownership when the wizard page changes, even if it is restored later', async () => {
  const studio = makePreview({closeConfirm: true});
  assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');
  const {code} = studio.fields();
  const originalPage = code.getAttribute('data-tid');
  code.setAttribute('data-tid', originalPage.replace(/;[^;]+$/, ';OtherWizard'));
  assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');
  code.setAttribute('data-tid', originalPage);

  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.output.wizard_open, true);
  assert.equal(studio.events.at(-1), 'keep-draft');
});

test('revokes wizard ownership after a preview error leaves the wizard open', async t => {
  for (const previouslyOpened of [false, true]) {
    await t.test(previouslyOpened ? 'error on a later call' : 'error on the opening call', async () => {
      const studio = makePreview({closeConfirm: true});
      if (previouslyOpened) {
        assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');
      }
      studio.setScriptError(true);
      const failed = await studio.run({return_to_scenario: false, reopen_preview: previouslyOpened, max_rows: 0});
      assert.equal(failed.error?.code, 'WIZARD_PREVIEW_ERROR');
      assert.equal(studio.fields().editor.isConnected, true);
      studio.setScriptError(false);

      const result = await studio.run({return_to_scenario: true, max_rows: 0});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
      assert.equal(result.output.wizard_open, true);
      assert.equal(studio.events.at(-1), 'keep-draft');
    });
  }
});

test('keeps the tool-opened wizard when a later call omits return_to_scenario', async () => {
  const studio = makePreview({closeConfirm: true});
  assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');

  const result = await studio.run({max_rows: 0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.wizard_opened_by_tool, false);
  assert.equal(result.output.returned_to_scenario, false);
  assert.equal(result.output.wizard_open, true);
});

test('keeps a user wizard reopened for the same node after closing the tool-owned instance', async () => {
  const studio = makePreview({closeConfirm: true});
  assert.equal((await studio.run({return_to_scenario: false, close_preview: false, max_rows: 0})).status, 'SUCCEEDED');
  studio.closeWizard();
  studio.showWizard();

  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.output.wizard_open, true);
  assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 1);
  assert.equal(studio.events.at(-1), 'keep-draft');
});

test('keeps the existing draft and permits a follow-up read in the same Dock session', async () => {
  const studio = makePreview({startInWizard: true, closeConfirm: true});
  const result = await studio.run({return_to_scenario: true, max_rows: 0});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {
    wizard_open: true, preview_open: false, returned_to_scenario: false, package_saved: false,
  });
  assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 1);
  assert.equal(studio.document.querySelectorAll('.x-message-box').length, 0);
  assert.deepEqual(studio.events.slice(-2), ['close-preview', 'keep-draft']);
  assert.ok(!studio.events.includes('close-wizard'));
  const next = await studio.run({return_to_scenario: false, max_rows: 0});
  assert.equal(next.status, 'SUCCEEDED');
  assert.equal(next.output.wizard_open, true);
  assert.equal(result.cleanup_complete, true);
});

test('reports the column effect if a draft prevents the return to the graph', async () => {
  const studio = makePreview({startInWizard: true, closeConfirm: true});
  const result = await studio.run({
    action: 'columns', columns: {hide: ['Spare']}, return_to_scenario: true, max_rows: 0,
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {
    wizard_open: true, preview_open: false, returned_to_scenario: false, package_saved: false,
  });
  assert.ok(studio.events.includes('hide'));
  assert.equal(studio.events.at(-1), 'keep-draft');
  const next = await studio.run({return_to_scenario: false, max_rows: 0});
  assert.equal(next.status, 'SUCCEEDED');
});

test('refuses an active graph node before selection and deactivates only with opt-in', async () => {
  const studio = makePreview({active: true});
  const refused = await studio.run();
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'WIZARD_DEACTIVATION_REQUIRED');
  assert.equal(refused.effect_possible, false);
  assert.equal(studio.node.data.Status, 4);
  assert.deepEqual(studio.events, []);

  const result = await studio.run({allow_deactivate: true, max_rows: 1});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(studio.node.data.Status, 0);
  assert.equal(studio.events.filter(e => e === 'deactivate').length, 1);
});

test('awaits an active node status before clicking Setup', async () => {
  const studio = makePreview({active: true});
  studio.node.data.Status = Promise.resolve(4);
  const result = await studio.run({max_rows: 0});
  assert.deepEqual(studio.events, []);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_DEACTIVATION_REQUIRED');
  assert.equal(result.effect_possible, false);
  assert.equal(await studio.node.data.Status, 4);
});

test('script failure closes the error toast and preview, then cancels the tool-owned wizard', async () => {
  const studio = makePreview({scriptError: true});
  const result = await studio.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.match(result.error.message, /Script preview failed/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(studio.events.slice(-4), ['error', 'close-toast', 'close-preview', 'close-wizard']);
});

test('script failure reports the effect of an opted-in deactivation', async () => {
  const studio = makePreview({active: true, scriptError: true});
  const result = await studio.run({allow_deactivate: true});
  assert.equal(studio.node.data.Status, 0);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
});

test('script failure returns from a clean pre-existing wizard when requested', async () => {
  const studio = makePreview({startInWizard: true, scriptError: true});
  const result = await studio.run({return_to_scenario: true});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.wizard_open, false);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.deepEqual(studio.events.slice(-4), ['error', 'close-toast', 'close-preview', 'close-wizard']);
});

test('script failure preserves the original error and the user draft', async () => {
  const studio = makePreview({startInWizard: true, scriptError: true, closeConfirm: true});
  const result = await studio.run({return_to_scenario: true});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.wizard_open, true);
  assert.equal(result.output.preview_open, false);
  assert.equal(result.output.returned_to_scenario, false);
  assert.deepEqual(studio.events.slice(-4), ['error', 'close-toast', 'close-preview', 'keep-draft']);

  const blocked = makePreview({
    startInWizard: true, scriptError: true, closeConfirm: true, closeLoadingMask: 'x-mask',
  });
  const uncertain = await blocked.run({return_to_scenario: true});
  assert.equal(uncertain.status, 'AMBIGUOUS');
  assert.equal(uncertain.error.code, 'WIZARD_PREVIEW_ERROR');
  assert.match(uncertain.error.message, /Script preview failed/);
  assert.equal(uncertain.cleanup_complete, false);
  assert.ok(!blocked.events.includes('close-wizard'));
});

test('refuses missing and disabled Preview buttons and closes the tool-owned wizard', async () => {
  for (const options of [{noPreview: true}, {disabledPreview: true}]) {
    const studio = makePreview(options);
    const result = await studio.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_UNAVAILABLE');
    assert.equal(studio.events.includes('open-preview'), false);
    assert.equal(studio.events.at(-1), 'close-wizard');
  }
});

test('confirms closing the tool-owned wizard when Preview is unavailable', async t => {
  for (const [label, options] of [
    ['missing Preview and Next', {noPreview: true}],
    ['disabled Preview after Next', {disabledPreview: true}],
  ]) {
    await t.test(label, async () => {
      const studio = makePreview({...options, closeConfirm: true});
      const result = await studio.run({return_to_scenario: true});
      assert.equal(result.error?.code, 'WIZARD_PREVIEW_UNAVAILABLE');
      assert.equal(result.output.wizard_open, false);
      assert.equal(result.output.returned_to_scenario, true);
      assert.equal(result.cleanup_complete, true);
      assert.equal(studio.events.at(-1), 'close-wizard');
      assert.equal(studio.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length, 0);
    });
  }
});

test('refuses a mismatched wizard owner and a missing graph node id', async () => {
  for (const [options, node_id] of [[{startInWizard: true}, 'wrong-node'], [{}, undefined]]) {
    const studio = makePreview(options);
    const before = [...studio.events];
    const result = await studio.run({node_id});
    assert.equal(result.error.code, 'WIZARD_PREVIEW_SCENARIO_REQUIRED');
    assert.deepEqual(studio.events, before);
  }
});

test('rejects invalid column plans before any menu command', async () => {
  for (const [columns, suffix] of [
    [{hide: ['missing']}, 'COLUMN_UNAVAILABLE'],
    [{hide: ['Category']}, 'COLUMN_AMBIGUOUS'],
    [{hide: ['1', 'ID', '2', '3', '4']}, 'INVALID'],
    [{hide: ['Precise amount'], pin: ['1']}, 'INVALID'],
    [{hide: ['1', 'Precise amount']}, 'INVALID'],
  ]) {
    const studio = makePreview({labels: ['ID', 'Precise amount', 'Event date', 'Category', 'Category']});
    const result = await studio.run({action: 'columns', columns});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_' + suffix);
    assert.ok(studio.columns().every(c => !c.hidden && !c.locked));
  }
  const op = findStudioOp(toolName);
  const context = createStudioFixture().workspaceContext;
  for (const columns of [{pin: ['ID'], unpin: ['ID']}, {hide: ['ID'], show: ['ID']},
    {hide: ['ID'], pin: ['ID']}, {show: ['ID', 'ID']}]) {
    assert.throws(() => op.prepare({...request, action: 'columns', columns}, context), /WIZARD_PREVIEW_INVALID/);
  }
  assert.throws(() => op.prepare({...request, columns: {hide: ['ID']}}, context), /WIZARD_PREVIEW_INVALID/);
});

test('targets a numeric label by its returned index after hiding column zero', async () => {
  const studio = makePreview({startInWizard: true, labels: ['Col0', '0', '1', '2']});
  const hide = index => studio.run({action: 'columns', columns: {hide: [index]}, close_preview: false, max_rows: 0});
  const first = await hide('0');
  assert.equal(first.status, 'SUCCEEDED');
  assert.deepEqual(first.output.columns.filter(c => !c.visible).map(c => c.label), ['Col0']);

  const target = first.output.columns.find(c => c.label === '0');
  assert.equal(target.index, '1');
  const second = await hide(target.index);
  assert.equal(second.status, 'SUCCEEDED');
  assert.deepEqual(second.output.columns.filter(c => c.visible).map(c => c.label), ['1', '2']);
});

test('resolves numeric column indices before matching labels', async () => {
  const labels = ['Col0', '0', '1', '2'];
  const studio = makePreview({startInWizard: true, strictMenu: true, labels});
  const columns = changes => studio.run({action: 'columns', columns: changes, close_preview: false, max_rows: 0});

  for (let i = 0; i < labels.length; i++) {
    const pinnedIndex = String(i);
    const hiddenIndex = String((i + 1) % labels.length);
    const changed = await columns({pin: [pinnedIndex], hide: [hiddenIndex]});
    assert.equal(changed.status, 'SUCCEEDED', changed.error?.code);
    assert.deepEqual(changed.output.columns.find(col => col.index === pinnedIndex),
      {index: pinnedIndex, label: labels[i], visible: true, pinned: true});
    assert.deepEqual(changed.output.columns.find(col => col.index === hiddenIndex),
      {index: hiddenIndex, label: labels[(i + 1) % labels.length], visible: false, pinned: false});
    const reset = await columns({show: [hiddenIndex], unpin: [pinnedIndex]});
    assert.equal(reset.status, 'SUCCEEDED', reset.error?.code);
  }

  const duplicate = await columns({hide: ['0', 'Col0']});
  assert.equal(duplicate.status, 'NOT_APPLIED');
  assert.equal(duplicate.error?.code, 'WIZARD_PREVIEW_INVALID');

  const repeated = makePreview({startInWizard: true, labels: ['Col0', 'Value', 'Value', '2']});
  const ambiguous = await repeated.run({
    action: 'columns', columns: {hide: ['Value']}, close_preview: false, max_rows: 0,
  });
  assert.equal(ambiguous.status, 'NOT_APPLIED');
  assert.equal(ambiguous.error?.code, 'WIZARD_PREVIEW_COLUMN_AMBIGUOUS');
});

for (const [side, hide] of [
  ['locked', ['ID']],
  ['normal', ['Precise amount', 'Event date', 'Category', 'Spare']],
]) {
  test('refuses to hide the last visible header on the ' + side + ' side', async () => {
    const studio = makePreview({startInWizard: true});
    const columns = changes => studio.run({action: 'columns', columns: changes, close_preview: false, max_rows: 0});
    const pinned = await columns({pin: ['ID']});
    assert.equal(pinned.status, 'SUCCEEDED');
    assert.equal(pinned.output.preview_open, true);

    const result = await columns({hide});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_INVALID');
    assert.equal(result.effect_possible, false);
    assert.ok(!studio.events.includes('hide'));

    const layout = await studio.run({close_preview: false, max_rows: 0});
    assert.equal(layout.status, 'SUCCEEDED');
    assert.deepEqual(layout.output.columns, pinned.output.columns);
    assert.equal(studio.events.filter(event => event === 'open-preview').length, 1);
    assert.equal((await columns({unpin: ['ID']})).status, 'SUCCEEDED');
  });
}

test('hides and restores a pinned column while another locked header stays visible', async () => {
  const studio = makePreview({startInWizard: true});
  const columns = changes => studio.run({action: 'columns', columns: changes, close_preview: false, max_rows: 0});
  assert.equal((await columns({pin: ['ID', 'Precise amount']})).status, 'SUCCEEDED');
  const hidden = await columns({hide: ['ID']});
  assert.equal(hidden.status, 'SUCCEEDED');
  assert.deepEqual(hidden.output.columns.find(col => col.index === '0'),
    {index: '0', label: 'ID', visible: false, pinned: true});
  const shown = await columns({show: ['ID']});
  assert.equal(shown.status, 'SUCCEEDED');
  assert.deepEqual(shown.output.columns.find(col => col.index === '0'),
    {index: '0', label: 'ID', visible: true, pinned: true});
});

test('requires a pinned column to be visible before unpinning it', async () => {
  const studio = makePreview({startInWizard: true});
  const columns = changes => studio.run({action: 'columns', columns: changes, close_preview: false, max_rows: 0});
  assert.equal((await columns({pin: ['ID', 'Precise amount']})).status, 'SUCCEEDED');
  const hidden = await columns({hide: ['ID']});
  assert.equal(hidden.status, 'SUCCEEDED');

  const refused = await columns({unpin: ['ID']});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'WIZARD_PREVIEW_INVALID');
  assert.equal(refused.effect_possible, false);
  assert.ok(!studio.events.includes('unlockItem'));

  const layout = await studio.run({close_preview: false, max_rows: 0});
  assert.equal(layout.status, 'SUCCEEDED');
  assert.deepEqual(layout.output.columns, hidden.output.columns);

  const shown = await columns({show: ['ID'], unpin: ['ID']});
  assert.equal(shown.status, 'SUCCEEDED');
  assert.deepEqual(shown.output.columns.find(col => col.index === '0'),
    {index: '0', label: 'ID', visible: true, pinned: false});
  assert.deepEqual(shown.output.columns.find(col => col.index === '1'),
    {index: '1', label: 'Precise amount', visible: true, pinned: true});
});

test('truncates the UTF-8 wire receipt in a browserCode VM without Buffer', async () => {
  const studio = makePreview({rowText: () => 'я"'.repeat(3700)});
  const result = await studio.run({max_rows: 100});
  assert.equal(result.status, 'SUCCEEDED');
  assert.ok(previewWireSize(result) + Buffer.byteLength(JSON.stringify(result)) <= USER_PREVIEW_WIRE_BUDGET - 1000);
  assert.equal(result.output.rows.length, 1);
  assert.equal(result.output.rows[0][4], 'я"'.repeat(3700));
  assert.equal(result.output.rows_truncated, true);

  const limited = await makePreview().run({max_rows: 1, max_columns: 2});
  assert.equal(limited.output.columns_total, 5);
  assert.equal(limited.output.columns_truncated, true);
  assert.equal(limited.output.columns.length, 2);
  assert.deepEqual(limited.output.rows, [['1', '123,46']]);
});


test('drops the final row when a complete receipt would exceed the wire budget by one byte', async () => {
  const budget = USER_PREVIEW_WIRE_BUDGET - 1000;
  const wireBytes = result => previewWireSize(result) + Buffer.byteLength(JSON.stringify(result));
  const complete = await makePreview({sourceRows: 20}).run();
  assert.equal(complete.status, 'SUCCEEDED');
  assert.equal(complete.output.rows.length, 20);
  assert.equal(complete.output.rows_truncated, false);
  const lastCell = 'a'.repeat((budget + 1 - wireBytes(complete)) / 2);
  complete.output.rows[19][4] = lastCell;
  assert.equal(wireBytes(complete), 45_001);
  complete.output.rows_truncated = true;
  assert.equal(wireBytes(complete), 44_999);

  const result = await makePreview({sourceRows: 20, rowText: i => i === 19 ? lastCell : ''}).run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.row_count, 20);
  assert.equal(result.output.rows_truncated, true);
  assert.deepEqual(result.output.rows, complete.output.rows.slice(0, 19));
  assert.ok(wireBytes(result) <= budget);
});

test('uses physical mouse clicks from Setup through deactivation to closing both windows', async () => {
  const studio = makePreview({active: true, physicalOnly: true, closeConfirm: true});
  const result = await studio.run({allow_deactivate: true, max_rows: 1});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(studio.events, [
    'select', 'setup', 'deactivate', 'open-wizard', 'next', 'open-preview', 'close-preview', 'close-wizard',
  ]);
});

test('accepts disabled page masks during close confirmation and blocks real loading masks', async () => {
  for (const startInWizard of [false, true]) {
    const studio = makePreview({startInWizard, wizardMasks: true, closeConfirm: true});
    const result = await studio.run({return_to_scenario: true, max_rows: 0});
    assert.equal(result.error?.code, startInWizard ? 'WIZARD_PREVIEW_UNSAVED_CHANGES' : undefined);
    assert.equal(result.output.wizard_open, startInWizard);
    assert.equal(studio.events.at(-1), startInWizard ? 'keep-draft' : 'close-wizard');
    assert.equal(studio.document.querySelectorAll('.x-message-box').length, 0);
  }
  for (const closeLoadingMask of ['x-mask-msg', 'x-mask']) {
    const studio = makePreview({wizardMasks: true, closeConfirm: true, closeLoadingMask});
    const result = await studio.run({max_rows: 0});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.cleanup_complete, false);
    assert.equal(studio.events.at(-1), 'close-preview');
    assert.equal(studio.document.querySelectorAll('.x-message-box').length, 1);
  }
});

test('keeps failure ambiguous when a Next gesture has no effect or is intercepted', async () => {
  for (const options of [{missNext: true}, {coverNext: true}]) {
    const studio = makePreview({startInWizard: true, closeConfirm: true, ...options});
    const result = await studio.run({return_to_scenario: true});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.deepEqual(studio.events, ['open-wizard', 'keep-draft']);
  }
});

test('rejects a nonempty preview with no recognized data headers', async () => {
  const studio = makePreview({unknownHeaders: true});
  const result = await studio.run({max_rows: 0});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WIZARD_PREVIEW_UNCONFIRMED');
  assert.equal(result.output.returned_to_scenario, true);
});

test('reopens a capped preview with reset columns and the original displayed values', async () => {
  for (const sourceRows of [0, 1, 99, 100, 105]) {
    const studio = makePreview({sourceRows, strictMenu: true});
    const result = await studio.run({
      action: 'columns', columns: {hide: ['Spare'], pin: ['ID']}, reopen_preview: true, max_rows: 100,
    });
    const count = Math.min(sourceRows, 100);
    assert.equal(result.status, 'SUCCEEDED', 'source row count ' + sourceRows);
    assert.equal(result.output.row_count, count);
    assert.equal(result.output.rows.length, count);
    assert.equal(result.output.row_cap_reached, count === 100);
    assert.equal(result.output.rows_truncated, count === 100);
    assert.ok(result.output.columns.every(col => col.visible && !col.pinned));
    assert.deepEqual(result.output.rows.slice(0, 2), [
      ['1', '123,46', '02.01.2025, 09:15', null, ''],
      ['2', '123,46', '02.01.2025, 09:15', '', ''],
    ].slice(0, count));
    assert.ok(studio.events.includes('hide'));
    assert.ok(studio.events.includes('lockItem'));
    assert.equal(studio.events.filter(e => e === 'open-preview').length, 2);
  }
});

test('reads fully cached BufferedStores and refuses gaps, incomplete counts and loading', async () => {
  for (const sourceRows of [0, 1, 99, 100]) {
    const studio = makePreview({buffered: true, sourceRows});
    const result = await studio.run({max_rows: 100});
    assert.equal(result.status, 'SUCCEEDED', 'buffered row count ' + sourceRows);
    assert.equal(result.output.row_count, sourceRows);
    assert.equal(result.output.rows.length, sourceRows);
  }
  for (const options of [
    {missingRow: 98}, {storeCounts: {total: 101}}, {storeCounts: {count: 101}},
    {storeCounts: {count: -1}}, {storeCounts: {count: 1.5}}, {storeCounts: {loading: true}},
  ]) {
    const studio = makePreview({buffered: true, ...options});
    const result = await studio.run({max_rows: 1});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'WIZARD_PREVIEW_UNCONFIRMED');
    assert.equal(result.output.returned_to_scenario, true);
  }
});

test('refuses BufferedStores with an unknown total', async t => {
  for (const sourceRows of [0, 1]) {
    for (const total of [undefined, null]) {
      await t.test(`count=${sourceRows}, total=${total}`, async () => {
        const result = await makePreview({buffered: true, sourceRows, storeCounts: {total}}).run();
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WIZARD_PREVIEW_UNCONFIRMED');
        assert.equal(result.output.returned_to_scenario, true);
      });
    }
  }
});

test('reads formatted cell text when Ext returns an element wrapper', async () => {
  const result = await makePreview({wrappedCell: true}).run({max_rows: 2});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows, [
    ['1', '123,46', '02.01.2025, 09:15', null, ''],
    ['2', '123,46', '02.01.2025, 09:15', '', ''],
  ]);
});

test('handles the tab deactivation mask and declines with the actual Нет button', async () => {
  const allowed = makePreview({active: true, deactivationMask: 'bg-mask-message'});
  assert.equal((await allowed.run({allow_deactivate: true, max_rows: 0})).status, 'SUCCEEDED');
  assert.equal(allowed.events.includes('deactivate'), true);

  const raced = makePreview({modalRace: true, deactivationMask: 'bg-mask-message'});
  const refused = await raced.run();
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'WIZARD_DEACTIVATION_REQUIRED');
  assert.equal(refused.effect_possible, false);
  assert.deepEqual(raced.events, ['select', 'setup', 'decline-deactivation']);
  assert.equal(raced.document.querySelectorAll('.x-message-box').length, 0);

  for (const deactivationMask of ['bg-mask-message x-mask', 'bg-mask-message x-mask-msg']) {
    const studio = makePreview({active: true, deactivationMask});
    const result = await studio.run({allow_deactivate: true});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(studio.node.data.Status, 4);
    assert.deepEqual(studio.events, ['select', 'setup']);
  }
});
