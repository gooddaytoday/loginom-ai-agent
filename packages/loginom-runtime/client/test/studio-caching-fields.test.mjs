import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const labels = ['Отключено', 'При активации', 'При обращении', 'Выбранные поля'];

function fixture({mode = 3, methods = [1, 0, 0], fieldNames = ['idx', 'group', 'amount'],
  renderLimit = fieldNames.length, offscreen = false, deactivation = false, fromInput = false,
  lostLinks = false, maskedWizardTeardown = false, closeLock = null, revealCallback = 'sync', revealFrames = [],
  storeFor = (rows, makeStore) => makeStore(rows), ...options} = {}) {
  const studio = createStudioFixture(options);
  const {addElement, addWizard, showCloseConfirm, makeStore, components, controller, document,
    globals, workflow, page, workspaceContext} = studio;
  page.evaluate = async expression => structuredClone(await runInNewContext(expression, {
    ...globals, Date:BrowserDate,
    setTimeout:revealCallback === 'late' ? (fn, ms) => setImmediate(() => {
      elapsed += ms;
      fn();
    }) : setTimeout,
    clearTimeout:revealCallback === 'late' ? clearImmediate : clearTimeout,
  }));
  const {workflowRef} = workspaceContext.studioWorkspace.metadata;
  const prefix = workflowRef.prefix;
  const form = addElement(document.body, 'div', {tid:prefix + ';ModelForm'});
  const canvas = addElement(form, 'div', {tid:prefix + ';ModelForm;cmpDiagram'});
  const original = controller.FController;
  const node = {
    FGuid:'fields', FCell:{}, FIconCls:'bg-vendor-icon-reformcolumns',
    FRunning:false, FLocked:false, data:{Status:2},
  };
  Object.assign(canvas, {scrollLeft:0, scrollTop:0});
  original.FView.el.dom = form;
  const graph = {container:canvas, getSelectionCells:() => [node.FCell],
    view:{scale:1, translate:{x:0, y:0}}};
  original.FDiagram = {FmxGraph:graph, FNodes:{FCollection:[node]}};
  addElement(form, 'button', {tid:prefix + ';ModelForm;btnWorkFlow', ext:{pressed:true}});

  const clicks = [];
  const revealEvents = [];
  const handlers = new Map();
  let pos = 0;
  const clockStart = Date.now();
  let elapsed = 0;
  let operation = 0;
  let saved = {mode, methods:[...methods]};
  let controlDown = false;
  let settleGraph = null;
  let settleReveal = null;
  const counters = {done:0, closes:0, wizard:0, save:0};
  const add = (parent, tid, attrs = {}) => {
    const el = addElement(parent, 'div', {tid, ...attrs});
    el.rect = {x:20 + (pos % 12) * 90, y:150 + Math.floor(pos / 12) * 24, width:78, height:20};
    pos++;
    return el;
  };
  const button = (parent, tid, handler) => {
    const el = add(parent, tid, {ext:{}});
    handlers.set(el, handler);
    return el;
  };
  studio.main.Save = studio.main.SaveAs = () => { counters.save++; };
  page.mouse = {click:async (x, y) => {
    const el = document.elementFromPoint(x, y);
    const tid = el.getAttribute('data-tid') ?? el.textContent;
    clicks.push(tid);
    assert.ok(handlers.has(el), 'Unexpected click at ' + tid);
    handlers.get(el)();
  }};
  page.keyboard = {
    down:async key => { assert.equal(key, 'Control'); controlDown = true; },
    up:async key => { assert.equal(key, 'Control'); controlDown = false; },
  };
  page.waitForTimeout = async ms => {
    if (settleGraph) {
      settleGraph();
      settleGraph = null;
      return;
    }
    if (settleReveal) {
      settleReveal();
      elapsed += ms;
      return;
    }
    elapsed += closeLock ? ms : 30_000;
  };
  class BrowserDate extends Date {
    static now() { return clockStart + elapsed; }
  }

  function open() {
    pos = 1;
    const root = addWizard(prefix + ';WizrdMCF');
    const base = prefix + ';WizrdMCF';
    const tree = {ParentNode:workflow, FGuid:node.FGuid, FModelNode:node.data};
    controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode:tree});
    controller.FController = {FModelNode:node.data, FView:{el:{dom:root}}};
    counters.wizard++;
    const returnToGraph = () => {
      root.remove();
      counters.wizard--;
      const restore = () => {
        controller.Node.data.node = workflow;
        controller.FController = original;
      };
      if (!maskedWizardTeardown) return restore();
      const mask = addElement(document.body, 'div', {className:'x-mask'});
      form.style.display = 'none';
      controller.FController = original;
      settleGraph = () => {
        mask.remove();
        form.style.display = '';
        restore();
      };
    };
    button(root, base + ';btnClose', () => {
      counters.closes++;
      const {mask, dialog, yesButton} = showCloseConfirm(root);
      yesButton.rect = {x:1000, y:610, width:80, height:20};
      handlers.set(yesButton, () => {
        mask.remove();
        dialog.remove();
        returnToGraph();
        if (closeLock) node.FLocked = true;
        if (closeLock === 'transient') settleGraph = () => { node.FLocked = false; };
      });
    });

    const pageTid = base + ';ReformColumnsWizard';
    const fields = add(root, pageTid, {ext:{}});
    const rows = fieldNames.map((Name, ID) => {
      const CachingMethod = saved.methods[ID];
      const Required = saved.mode === 3 && CachingMethod !== 0;
      return {isModel:true, internalId:'record-' + ID, data:{
        Name, ID, CachingMethod, Required, UsageType:Required ? 3 : 0, IsDerived:false,
        DefaultUsageType:0, DisplayName:Name, DataType:4, DataKind:1, Excluded:false,
      }};
    });
    let mode = saved.mode;
    const prop = pageTid + ';pedDataSourceCachingMethod;ValueControl';
    add(fields, prop, {ext:{
      getValue:() => mode, getRawValue:() => labels[mode], isDisabled:() => false, readOnly:false,
    }});
    const rendered = new Map();
    const innerCells = [];
    let selected = [];
    const grid = add(fields, pageTid + ';grdTargetColumns', {ext:{
      getStore:() => storeFor(rows, makeStore),
      getView:() => ({getNode:record => rendered.get(record)}),
      ensureVisible(record, options) {
        assert.equal(options.select, false);
        assert.equal(options.focus, false);
        const row = rendered.get(record);
        grid.appendChild(row);
        if (revealFrames.length) {
          const [nameCell] = row.children;
          let frame = 0;
          let cover;
          settleReveal = () => {
            revealEvents.push('poll');
            const state = revealFrames[frame++];
            if (!state) return;
            cover?.remove();
            if (state === 'shifted') {
              nameCell.rect.x += 4;
            } else if (state !== 'ready') {
              cover = addElement(document.body, 'div', {className:state === 'masked' ? 'x-mask-msg' : 'x-grid-view'});
              cover.rect = {...nameCell.rect};
            }
          };
        } else {
          settleReveal = () => {};
        }
        if (revealCallback !== 'sync') {
          setImmediate(() => {
            revealEvents.push('callback');
            options.callback?.();
          });
        } else {
          options.callback?.();
        }
      },
      getSelectionModel:() => ({getSelection:() => selected}),
    }});
    for (const [index, row] of rows.entries()) {
      const el = add(grid, null);
      rendered.set(row, el);
      const name = add(el, pageTid + ';colName_' + row.data.Name, {text:row.data.Name});
      handlers.set(name, () => {
        if (revealCallback !== 'sync' || revealFrames.length) revealEvents.push(row.data.Name);
        settleReveal = null;
        selected = controlDown ? [...selected, row] : [row];
      });
      const cell = add(el, pageTid + ';colCachingMethod_' + row.data.Name, {className:'x-grid-cell-colCachingMethod'});
      innerCells.push(add(cell, null, {
        className:mode === 3 ? 'x-grid-cell-inner' : 'x-grid-cell-inner bg-grid-cell-inner-disabled',
      }));
      if (index >= renderLimit) el.remove();
    }

    if (offscreen) rendered.get(rows[2]).remove();

    function picker(parent, tid, onSelect, count) {
      const field = [...components.values()].find(cmp => cmp.el.dom.getAttribute('data-tid') === tid &&
        parent.contains(cmp.el.dom));
      button(parent, tid + ';trg_picker', () => {
        const list = add(document.body, tid + ';boundlist', {ext:{}});
        field.isExpanded = true;
        field.getPicker = () => ({el:{dom:list}, pickerField:field});
        for (const [value, text] of labels.slice(0, count).entries()) {
          const option = add(list, null, {text, className:'x-boundlist-item'});
          handlers.set(option, () => {
            onSelect(value);
            field.isExpanded = false;
            list.remove();
          });
        }
      });
    }
    picker(fields, prop, nextMode => {
      mode = nextMode;
      for (const cell of innerCells) {
        if (mode === 3) cell.classList.remove('bg-grid-cell-inner-disabled');
        else cell.classList.add('bg-grid-cell-inner-disabled');
      }
    }, 4);
    button(fields, pageTid + ';btnEditMappingColumn', () => {
      const tid = 'EditReformColumnDefForm';
      const editor = add(document.body, tid, {className:'x-window', ext:{modal:true}});
      const cmp = components.get(editor.id);
      cmp.Controller = {FView:{el:{dom:editor}}, FAddMode:false, Records:[...selected]};
      const values = new Set(selected.map(row => row.data.CachingMethod));
      let value = values.size === 1 ? selected[0].data.CachingMethod : null;
      const field = tid + ';cntMain;cbxCachingMethod';
      add(editor, field, {ext:{
        getValue:() => value, getRawValue:() => value === null ? '' : labels[value],
        isDisabled:() => mode !== 3, readOnly:false,
      }});
      picker(editor, field, method => { value = method; }, 3);
      button(editor, tid + ';btnApply', () => {
        for (const row of selected) row.data.CachingMethod = value;
        editor.remove();
      });
      button(editor, tid + ';btnCancel', () => editor.remove());
    });
    const donePage = add(root, base + ';DoneWizard');
    const done = button(root, base + ';btnDone', () => {
      counters.done++;
      saved = {mode, methods:rows.map(row => row.data.CachingMethod)};
      returnToGraph();
    });
    donePage.style.display = done.style.display = 'none';
    let input = null;
    let title = null;
    let headerMask = null;
    if (fromInput === 'reopen' ? counters.done > 0 : fromInput) {
      fields.remove();
      const tid = base + ';TuneDataSourceInputPortWizard';
      input = add(root, tid);
      title = add(root, base + ';cardWizardPanel;p.h;p.t', {text:'Настройка входных столбцов'});
      const inputGrid = add(input, tid + ';grdTargetColumns', {ext:{getStore:() => storeFor(rows, makeStore)}});
      const header = add(inputGrid, tid + ';colTargetDelete', {ext:{disabled:true}});
      headerMask = add(header, null, {className:'x-mask x-border-box'});
    }
    const next = button(root, base + ';btnNext', () => {
      if (input?.isConnected) {
        if (lostLinks) {
          headerMask.remove();
          next.disabled = true;
          const {mask, dialog, yesButton} = showCloseConfirm(root, {message:''});
          yesButton.remove();
          add(dialog, 'msgbox;p.h;p.t', {text:'Loginom 7.4.2'});
          const body = add(dialog, null, {className:'x-message-box-text'});
          body.innerText = 'Обнаружены связи с несуществующими объектами.\nВы хотите удалить все потерянные связи и продолжить?';
          for (const [index, label] of ['Удалить и продолжить', 'Не удалять и продолжить', 'Отмена'].entries()) {
            const choice = addElement(dialog, 'a', {className:'x-btn', text:label, ext:{}});
            choice.rect = {x:700 + index * 190, y:580, width:170, height:20};
            handlers.set(choice, () => {
              assert.equal(label, 'Отмена');
              mask.remove();
              dialog.remove();
              root.classList.remove('bg-mask-message');
              next.disabled = false;
            });
          }
          return;
        }
        input.remove();
        title.remove();
        root.appendChild(fields);
        return;
      }
      fields.remove();
      donePage.style.display = done.style.display = '';
    });
  }

  button(form, prefix + ';ModelForm;btnSetup', () => {
    if (!deactivation) return open();
    const {mask, dialog, yesButton} = showCloseConfirm(null, {message:''});
    add(dialog, 'msgbox;cnt;cnt;cmp', {text:
      'Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?'});
    handlers.set(yesButton, () => assert.fail('Accepted deactivation'));
    button(dialog, 'msgbox;tlb;no', () => assert.fail('Accepted deactivation and suppressed its prompt'));
    const cancel = button(dialog, 'msgbox;tlb;cancel', () => {
      mask.remove();
      dialog.remove();
    });
    cancel.textContent = 'Нет';
  });
  let browserCalls = 0;
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    now:() => BrowserDate.now(),
    execute:async code => {
      browserCalls++;
      return structuredClone(await runInNewContext(code, {Date:BrowserDate})(page));
    },
  });
  const run = (tool, params = {}) => {
    elapsed = 0;
    const op = findStudioOp('dock_caching_fields_' + tool);
    assert.ok(op?.enabled({userProfile:true}), 'Caching fields operation is registered');
    return runtime.runStudioOp(op, {
      document_id:studio.prep.id, workflow_id:workflowRef.workflow_id,
      operation_id:'cache-' + ++operation, node_id:node.FGuid, ...params,
    });
  };
  return {
    ...studio, run, runtime, counters, clicks, node, revealEvents,
    get browserCalls() { return browserCalls; },
    get elapsedMs() { return elapsed; },
  };
}

test('rejects duplicate names in read fields before executing browser code', async () => {
  const f = fixture();
  const result = await f.run('read', {fields:['idx', 'idx']}).catch(error => f.runtime.requestFailure(error));
  assert.equal(f.browserCalls, 0, 'Invalid read entered the browser');
  assert.equal(f.runtime.hasActiveWork(), false);
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'REQUEST_REJECTED');
  assert.match(result.error.message, /^fields .*each field name only once/);
});

test('rejects duplicate names in a later edit step before executing browser code', async () => {
  const f = fixture();
  const result = await f.run('edit', {
    steps:[{fields:['group'], method:2, editor:'apply'}, {fields:['idx', 'idx'], method:0, editor:'apply'}],
    finish:'apply',
  }).catch(error => f.runtime.requestFailure(error));
  assert.equal(f.browserCalls, 0, 'Invalid edit entered the browser');
  assert.equal(f.runtime.hasActiveWork(), false);
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'REQUEST_REJECTED');
  assert.match(result.error.message, /^steps\[1\]\.fields .*each field name only once/);
});

test('matches technical names exactly when checking read fields for duplicates', async () => {
  const {run} = fixture({fieldNames:['idx', 'IDX', 'amount']});
  const result = await run('read', {fields:['idx', 'IDX']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.editor, {value:null, text:'', disabled:false});
});

test('reads owned field methods and locked cells in a general mode, then cancels its own wizard', async () => {
  const {run, counters, clicks} = fixture({mode:1});
  const result = await run('read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.current.mode, 1);
  assert.deepEqual(result.output.current.field_names, ['idx', 'group', 'amount']);
  assert.deepEqual(result.output.current.methods, [1, 0, 0]);
  assert.equal(result.output.current.cell_editable, '000');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(counters, {done:0, closes:1, wizard:0, save:0});
  assert.equal(clicks.at(-1), 'msgbox;tlb;yes');
});

function userReply(tool, outcome) {
  const result = compactActionResult(outcome);
  const reply = {...actionReply(result, {userProfile:true}), structuredContent:result};
  return {
    bytes:Buffer.byteLength(JSON.stringify(reply)),
    delivered:boundedUserToolReply(reply, {tool:'dock_caching_fields_' + tool, operationId:result.operation_id}),
  };
}

const wideFieldNames = Array.from({length:201}, (_, i) => 'field_' + i);

function wideFixture(options) {
  return fixture({mode:0, fieldNames:wideFieldNames, methods:wideFieldNames.map(() => 0), renderLimit:3, ...options});
}

function assertFieldLimit(f, {delivered}) {
  const result = delivered.structuredContent;
  assert.equal(result.status, 'NOT_APPLIED', delivered.content[0].text);
  assert.equal(result.error.code, 'CACHING_FIELDS_UNAVAILABLE');
  assert.match(result.error.message, /at most 200 fields.*Studio/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.wizard_count, 0);
  assert.equal(f.elapsedMs, 0);
  assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), ['btnSetup', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
}

test('closes the field wizard when read without fields finds a complete 201-field schema', async () => {
  assert.equal(findStudioOp('dock_caching_fields_read').mutates_package, false);
  const f = wideFixture();
  assertFieldLimit(f, userReply('read', await f.run('read')));
});

test('closes the field wizard before editing a complete 201-field schema', async () => {
  const f = wideFixture();
  assertFieldLimit(f, userReply('edit', await f.run('edit', {steps:[{mode:1}], finish:'apply'})));
});

test('closes the wizard on a complete 201-field input-columns card before advancing', async () => {
  const f = wideFixture({fromInput:true});
  assertFieldLimit(f, userReply('read', await f.run('read')));
});

test('cancels the lost-links warning after one Next and discards the input wizard', async () => {
  const f = fixture({fromInput:true, lostLinks:true, fieldNames:['idx'], methods:[1]});
  const result = await f.run('read');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.match(result.error.message, /Prepare or activate the input source/);
  assert.deepEqual(f.clicks.map(label => label.split(';').at(-1)), ['btnSetup', 'btnNext', 'Отмена', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
  assert.equal(f.controller.Node.data.node, f.workflow);
});

test('does not click a replaced warning or act on a different wizard', async t => {
  for (const change of ['dialog text', 'wizard before Cancel', 'wizard after Cancel']) {
    await t.test(change, async () => {
      const f = fixture({fromInput:true, lostLinks:true});
      const click = f.page.mouse.click;
      f.page.mouse.click = async (x, y) => {
        await click(x, y);
        const label = f.clicks.at(-1).split(';').at(-1);
        if (label !== (change === 'wizard after Cancel' ? 'Отмена' : 'btnNext')) return;
        if (change === 'dialog text') {
          const [body] = f.document.querySelectorAll('.x-message-box-text');
          body.innerText += ' Другая операция.';
          return;
        }
        const view = f.controller.FController.FView.el;
        const replacement = f.addWizard(view.dom.getAttribute('data-tid'));
        view.dom.remove();
        view.dom = replacement;
      };
      const result = await f.run('read');
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.cleanup_complete, false);
      assert.equal(result.effect_possible, true);
      const expected = change === 'wizard after Cancel'
        ? ['btnSetup', 'btnNext', 'Отмена'] : ['btnSetup', 'btnNext'];
      assert.deepEqual(f.clicks.map(label => label.split(';').at(-1)), expected);
      assert.deepEqual(f.counters, {done:0, closes:0, wizard:1, save:0});
    });
  }
});

test('keeps lost-links cancellation ambiguous when the graph does not settle by the deadline', async () => {
  const f = fixture({fromInput:true, lostLinks:true, closeLock:'persistent'});
  const click = f.page.mouse.click;
  f.page.mouse.click = async (x, y) => {
    await click(x, y);
    if (f.clicks.at(-1).endsWith(';btnNext')) await f.page.waitForTimeout(24_900);
  };
  const result = await f.run('read');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.effect_possible, true);
  assert.match(result.error.message, /^Timed out waiting for the original graph after discarding the wizard\./);
  assert.equal(f.elapsedMs, 25_000);
  assert.deepEqual(f.clicks.map(label => label.split(';').at(-1)), ['btnSetup', 'btnNext', 'Отмена', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
});

test('preserves the possible effect after Done when reopening is cancelled due to lost links', async () => {
  const f = fixture({fromInput:'reopen', lostLinks:true});
  const result = await f.run('edit', {steps:[{mode:1}], finish:'apply'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.clicks.slice(-5).map(label => label.split(';').at(-1)),
    ['btnSetup', 'btnNext', 'Отмена', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:1, closes:1, wizard:0, save:0});
});

test('waits for loaded, complete local stores before accepting or rejecting either page', async t => {
  const pendingStores = {
    unloaded: (rows, makeStore) => makeStore(rows, {loaded:false}),
    partial: (rows, makeStore) => makeStore(rows, {totalCount:rows.length + 1}),
    staleTotal: (rows, makeStore) => makeStore(rows, {totalCount:rows.length - 1}),
    countMismatch: (rows, makeStore) => ({...makeStore(rows), getCount:() => rows.length + 1}),
    filtered: (rows, makeStore) => makeStore([...rows, {}], {visibleRows:rows, filtered:true}),
    remote: (rows, makeStore) => makeStore(rows, {remoteFilter:true}),
  };
  for (const [label, pendingStore] of Object.entries(pendingStores)) {
    for (const fromInput of [false, true]) {
      await t.test(`${label} on the ${fromInput ? 'input' : 'fields'} page`, async () => {
        let pending = true;
        const f = wideFixture({fromInput, storeFor(rows, makeStore) {
          return pending ? pendingStore(rows, makeStore) : makeStore(rows.slice(0, 200));
        }});
        let waits = 0;
        f.page.waitForTimeout = async () => {
          assert.equal(++waits, 1, 'Expected one wait for the pending store');
          pending = false;
        };
        const result = await f.run('read');
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.equal(waits, 1);
        assert.deepEqual(result.output.current.field_names, wideFieldNames.slice(0, 200));
        const expected = fromInput ? ['btnSetup', 'btnNext', 'btnClose', 'yes'] : ['btnSetup', 'btnClose', 'yes'];
        assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), expected);
        assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
      });
    }
  }
});

test('preserves the graph confirmation error when cleaning up a wide wizard', async () => {
  const f = wideFixture({fromInput:true, closeLock:'persistent'});
  const result = await f.run('read');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'CACHING_FIELDS_UNCONFIRMED');
  assert.match(result.error.message, /^Timed out waiting for the original graph after discarding the wizard\./);
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), ['btnSetup', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
});

test('does not close a replacement wizard after observing the input-column limit', async () => {
  let observed = false;
  const f = wideFixture({fromInput:true, storeFor(rows, makeStore) {
    observed = true;
    return makeStore(rows);
  }});
  const evaluate = f.page.evaluate;
  let replacement;
  f.page.evaluate = async expression => {
    const result = await evaluate(expression);
    if (observed && !replacement) {
      const view = f.controller.FController.FView.el;
      replacement = f.addWizard(view.dom.getAttribute('data-tid'));
      view.dom.remove();
      view.dom = replacement;
    }
    return result;
  };
  const result = await f.run('read');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.match(result.error.message, /^The opened wizard owner changed\./);
  assert.equal(result.cleanup_complete, false);
  assert.ok(replacement.isConnected);
  assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), ['btnSetup']);
  assert.deepEqual(f.counters, {done:0, closes:0, wizard:1, save:0});
});

test('reports a possible effect if the reopened schema exceeds the field limit after Done', async () => {
  const f = wideFixture({storeFor(rows, makeStore) {
    return makeStore(f.counters.done ? rows : rows.slice(0, 200));
  }});
  const result = await f.run('edit', {steps:[{mode:1}], finish:'apply'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.match(result.error.message, /at most 200 fields.*Studio/);
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.wizard_count, 0);
  assert.deepEqual(f.counters, {done:1, closes:1, wizard:0, save:0});
});

test('delivers the verified mode change to MCP for an 80-field schema', async t => {
  const fieldNames = Array.from({length:80}, (_, i) => 'source_cache_column_' + i);
  const {run, counters} = fixture({fieldNames, methods:fieldNames.map((_, i) => i % 3)});
  const outcome = await run('edit', {steps:[{mode:1}], finish:'apply'});
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(counters, {done:1, closes:1, wizard:0, save:0});
  const {bytes, delivered} = userReply('edit', outcome);
  t.diagnostic('MCP wire bytes before the budget gate: ' + bytes);
  assert.equal(delivered.isError, undefined, delivered.content[0].text);
  assert.ok(bytes <= USER_PREVIEW_WIRE_BUDGET);
  const result = JSON.parse(delivered.content[0].text);
  assert.deepEqual(result, delivered.structuredContent);
  const {before, current, steps} = result.output;
  assert.equal(current.mode, 1);
  assert.deepEqual(current.field_names, fieldNames);
  assert.deepEqual(before, {mode:3, methods:fieldNames.map((_, i) => i % 3)});
  assert.deepEqual(steps, [{draft:{mode:1, methods_unchanged:true}, editor:null}]);
  assert.deepEqual(current.methods, before.methods);
});

test('delivers the verified mode change for 200 fields with 82-character ASCII names', async t => {
  const fieldNames = Array.from({length:200}, (_, i) => 'f'.repeat(79) + String(i).padStart(3, '0'));
  const methods = fieldNames.map((_, i) => i % 3);
  const {run, counters} = fixture({fieldNames, methods, renderLimit:3});
  const {bytes, delivered} = userReply('edit', await run('edit', {steps:[{mode:1}], finish:'apply'}));
  assert.equal(delivered.isError, undefined, delivered.content[0].text);
  const result = JSON.parse(delivered.content[0].text);
  assert.deepEqual(result, delivered.structuredContent);
  assert.equal(result.status, 'SUCCEEDED', delivered.content[0].text);
  t.diagnostic('200-field ASCII edit MCP wire bytes: ' + bytes);
  assert.ok(bytes <= USER_PREVIEW_WIRE_BUDGET);
  const {current, steps, package_saved} = result.output;
  assert.equal(current.mode, 1);
  assert.deepEqual(current.field_names, fieldNames);
  assert.deepEqual(current.methods, methods);
  assertFlags(current, fieldNames.map(() => false), fieldNames.map(() => 0), fieldNames.map(() => false));
  assert.deepEqual(steps, [{draft:{mode:1, methods_unchanged:true}, editor:null}]);
  assert.equal(package_saved, false);
  assert.deepEqual(counters, {done:1, closes:1, wizard:0, save:0});
});

test('delivers a complete 200-field Russian schema and eight verified edit steps', async t => {
  const fieldNames = Array.from({length:200}, (_, i) => 'Поле_с_длинным_русским_именем_' + i);
  const methods = fieldNames.map((_, i) => i % 3);
  const {run, counters} = fixture({fieldNames, methods, renderLimit:3, offscreen:true});
  const fields = [fieldNames[0], fieldNames[1]];
  const read = userReply('read', await run('read', {fields}));
  t.diagnostic('200-field read MCP wire bytes: ' + read.bytes);
  assert.equal(read.delivered.isError, undefined, read.delivered.content[0].text);
  const observed = read.delivered.structuredContent;
  assert.equal(observed.status, 'SUCCEEDED');
  assert.deepEqual(observed.output.current.field_names, fieldNames);
  assert.deepEqual(observed.output.current.methods, methods);
  assert.equal(observed.output.current.cell_editable, '11' + '?'.repeat(198));
  assert.deepEqual(observed.output.editor, {value:null, text:'', disabled:false});

  const edit = userReply('edit', await run('edit', {steps:[
    {mode:0}, {mode:3}, {mode:1}, {mode:3}, {mode:2}, {mode:3},
    {fields, method:1, editor:'cancel'}, {fields, method:2, editor:'apply'},
  ], finish:'apply'}));
  t.diagnostic('200-field, eight-step edit MCP wire bytes: ' + edit.bytes);
  assert.equal(edit.delivered.isError, undefined, edit.delivered.content[0].text);
  const result = edit.delivered.structuredContent;
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  const {before, current, steps} = result.output;
  assert.deepEqual(before, {mode:3, methods});
  assert.deepEqual(steps.map(step => step.draft.mode), [0, 3, 1, 3, 2, 3, 3, 3]);
  for (const {draft} of steps.slice(0, -1)) assert.equal(draft.methods_unchanged, true);
  assert.deepEqual(steps[6].editor, {value:null, text:'', disabled:false});
  const reopened = [2, 2, ...methods.slice(2)];
  assert.deepEqual(steps[7].draft.methods, reopened);
  assert.deepEqual(current.field_names, fieldNames);
  assert.deepEqual(current.methods, reopened);
  assert.deepEqual(current.required, reopened.map(method => method !== 0));
  assert.deepEqual(current.usage_type, reopened.map(method => method ? 3 : 0));
  assert.deepEqual(current.is_derived, fieldNames.map(() => false));
  assert.deepEqual(counters, {done:1, closes:2, wizard:0, save:0});
});

test('refuses oversized read and edit reports with confirmed cleanup and no Done', async () => {
  const fieldNames = Array.from({length:200}, (_, i) => 'Я'.repeat(125) + String(i).padStart(3, '0'));
  const {run, counters, clicks} = fixture({fieldNames, methods:fieldNames.map(() => 0), renderLimit:3});
  for (const [tool, params] of [
    ['read', {}],
    ['edit', {steps:[{mode:1}], finish:'apply'}],
    ['edit', {steps:[{mode:1}], finish:'cancel'}],
  ]) {
    const {delivered} = userReply(tool, await run(tool, params));
    assert.equal(delivered.isError, undefined, delivered.content[0].text);
    const result = delivered.structuredContent;
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'CACHING_FIELDS_RESPONSE_BUDGET');
    assert.match(result.error.message, /directly in Studio/);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(counters.wizard, 0);
  }
  assert.ok(!clicks.some(tid => tid?.endsWith(';btnDone')));
  assert.deepEqual(counters, {done:0, closes:4, wizard:0, save:0});
});

function assertFlags(current, required, usageType, isDerived) {
  assert.deepEqual(current.required, required);
  assert.deepEqual(current.usage_type, usageType);
  assert.deepEqual(current.is_derived, isDerived);
}

test('waits for the graph after Done and confirmed close in CACHE-18', async () => {
  const {run, counters, clicks} = fixture({mode:0, maskedWizardTeardown:true});
  const result = await run('edit', {steps:[{mode:1}], finish:'apply'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.before.mode, 0);
  assert.equal(result.output.current.mode, 1);
  assert.deepEqual(result.output.current.field_names, ['idx', 'group', 'amount']);
  assert.deepEqual(result.output.current.methods, result.output.before.methods);
  assert.equal(result.output.wizard_count, 0);
  assert.equal(clicks.filter(tid => tid?.endsWith(';btnSetup')).length, 2);
  assert.equal(clicks.filter(tid => tid === 'msgbox;tlb;yes').length, 1);
  assert.deepEqual(counters, {done:1, closes:1, wizard:0, save:0});
});

const cache07Edit = {steps:[{fields:['idx'], method:1, editor:'apply'}], finish:'apply'};

test('waits for the node to unlock after confirmed close in CACHE-07', async () => {
  const {run, node, clicks, counters} = fixture({mode:0, closeLock:'transient'});
  const {delivered} = userReply('edit', await run('edit', cache07Edit));
  const result = delivered.structuredContent;
  assert.equal(result.status, 'NOT_APPLIED', delivered.content[0].text);
  assert.equal(result.error.code, 'CACHING_FIELDS_UNAVAILABLE');
  assert.match(result.error.message, /^Select general mode 3 before editing field methods\./);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(node.FLocked, false);
  assert.deepEqual(clicks.map(tid => tid.split(';').at(-1)), ['btnSetup', 'btnClose', 'yes']);
  assert.deepEqual(counters, {done:0, closes:1, wizard:0, save:0});
});

test('reports uncertain cleanup at the deadline if the node stays locked after close in CACHE-07', async () => {
  const f = fixture({mode:0, closeLock:'persistent'});
  const {delivered} = userReply('edit', await f.run('edit', cache07Edit));
  const result = delivered.structuredContent;
  assert.equal(result.status, 'AMBIGUOUS', delivered.content[0].text);
  assert.equal(result.error.code, 'CACHING_FIELDS_UNCONFIRMED');
  assert.match(result.error.message, /^Timed out waiting for the original graph after discarding the wizard\./);
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.effect_possible, true);
  assert.equal(f.elapsedMs, findStudioOp('dock_caching_fields_edit').action.timeout_ms);
  assert.equal(f.node.FLocked, true);
  assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), ['btnSetup', 'btnClose', 'yes']);
  assert.deepEqual(f.counters, {done:0, closes:1, wizard:0, save:0});
});

test('immediately refuses a locked node on the entry graph', async () => {
  const f = fixture({mode:0});
  f.node.FLocked = true;
  const {delivered} = userReply('edit', await f.run('edit', cache07Edit));
  const result = delivered.structuredContent;
  assert.equal(result.status, 'NOT_APPLIED', delivered.content[0].text);
  assert.equal(result.error.code, 'CACHING_FIELDS_UNAVAILABLE');
  assert.match(result.error.message, /^Select one idle Parameters of Fields node\./);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(f.elapsedMs, 0);
  assert.deepEqual(f.clicks, []);
  assert.deepEqual(f.counters, {done:0, closes:0, wizard:0, save:0});
});

test('refuses to interact with a visible foreign wizard after Done', async () => {
  const {run, counters, clicks, page, controller, addWizard} = fixture({mode:0});
  const click = page.mouse.click;
  let foreignWizard;
  let clicksAtDone;
  page.mouse.click = async (x, y) => {
    const active = controller.Node.data.node;
    const done = counters.done;
    await click(x, y);
    if (counters.done === done) return;
    clicksAtDone = clicks.length;
    foreignWizard = addWizard();
    controller.Node.data.node = active;
    controller.FController = {FModelNode:{}, FView:{el:{dom:foreignWizard}}};
  };

  const result = await run('edit', {steps:[{mode:1}], finish:'apply'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'CACHING_FIELDS_UNCONFIRMED');
  assert.match(result.error.message, /^The visible wizard belongs to another node\./);
  assert.equal(clicks.length, clicksAtDone);
  assert.equal(foreignWizard.isConnected, true);
  assert.equal(counters.done, 1);
  assert.equal(counters.save, 0);
});

test('applies one Ctrl-selected group, preserves the other field, and reads actual usage after reopening', async () => {
  const {run, counters, clicks} = fixture();
  const result = await run('edit', {
    steps:[{fields:['group', 'amount'], method:2, editor:'apply'}], finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.steps[0].editor, {value:0, text:'Отключено', disabled:false});
  assert.deepEqual(result.output.current.methods, [1, 2, 2]);
  assertFlags(result.output.current, [true, true, true], [3, 3, 3], [false, false, false]);
  assert.equal(clicks.filter(tid => tid === 'EditReformColumnDefForm;btnApply').length, 1);
  assert.deepEqual(counters, {done:1, closes:1, wizard:0, save:0});
});

test('keeps individual methods through draft mode changes and after applying general modes 0 and 1', async () => {
  const {run, counters} = fixture({methods:[1, 2, 0]});
  const draft = await run('edit', {
    steps:[{mode:0}, {mode:3}, {mode:1}, {mode:3}, {mode:2}, {mode:3}], finish:'cancel',
  });
  assert.equal(draft.status, 'SUCCEEDED', JSON.stringify(draft));
  assert.deepEqual(draft.output.steps.map(step => step.draft.mode), [0, 3, 1, 3, 2, 3]);
  assert.deepEqual(draft.output.before.methods, [1, 2, 0]);
  assert.ok(draft.output.steps.every(step => step.draft.methods_unchanged));
  assert.equal(counters.done, 0);
  for (const mode of [0, 1]) {
    const general = await run('edit', {steps:[{mode}], finish:'apply'});
    assert.equal(general.status, 'SUCCEEDED', JSON.stringify(general));
    assert.equal(general.output.current.mode, mode);
    const individual = await run('edit', {steps:[{mode:3}], finish:'apply'});
    assert.equal(individual.status, 'SUCCEEDED', JSON.stringify(individual));
    assert.deepEqual(individual.output.current.methods, [1, 2, 0]);
  }
  assert.equal(counters.wizard, 0);
  assert.equal(counters.save, 0);
});

test('distinguishes mixed null from zero and cancels the real edit at the requested level', async () => {
  const {run, clicks, counters} = fixture({methods:[1, 2, 0]});
  const result = await run('edit', {
    steps:[
      {fields:'all', method:0, editor:'cancel'},
      {fields:['idx'], method:0, editor:'apply'},
      {mode:2},
    ],
    finish:'cancel',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.steps[0].editor, {value:null, text:'', disabled:false});
  assert.deepEqual(result.output.before.methods, [1, 2, 0]);
  assert.equal(result.output.steps[0].draft.methods_unchanged, true);
  assert.deepEqual(result.output.steps[1].draft.methods, [0, 2, 0]);
  assert.equal(result.output.steps[2].draft.mode, 2);
  assert.equal(result.output.current.mode, result.output.before.mode);
  assert.deepEqual(result.output.current.methods, result.output.before.methods);
  assert.equal(result.output.current.mode, 3);
  assert.equal(clicks.filter(tid => tid === 'EditReformColumnDefForm;btnCancel').length, 1);
  assert.equal(clicks.filter(tid => tid === 'msgbox;tlb;yes').length, 2);
  assert.deepEqual(counters, {done:0, closes:2, wizard:0, save:0});
});

test('applies all fields, then reads UsageType and Required independently of DefaultUsageType', async () => {
  const {run, counters} = fixture({methods:[1, 2, 0]});
  const all = await run('edit', {steps:[{fields:'all', method:1, editor:'apply'}], finish:'apply'});
  assert.equal(all.status, 'SUCCEEDED', JSON.stringify(all));
  assert.deepEqual(all.output.current.methods, [1, 1, 1]);
  const result = await run('edit', {
    steps:[{fields:['group'], method:2, editor:'apply'}, {fields:['amount'], method:0, editor:'apply'}],
    finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.current.methods, [1, 2, 0]);
  assertFlags(result.output.current, [true, true, false], [3, 3, 0], [false, false, false]);
  const cleared = await run('edit', {steps:[{fields:['idx'], method:0, editor:'apply'}], finish:'apply'});
  assert.equal(cleared.status, 'SUCCEEDED', JSON.stringify(cleared));
  assert.deepEqual(cleared.output.current.methods, [0, 2, 0]);
  assertFlags(cleared.output.current, [false, true, false], [0, 3, 0], [false, false, false]);
  assert.deepEqual(counters, {done:3, closes:3, wizard:0, save:0});
});

test('reads the disabled field combobox under each general mode and refuses a field change', async () => {
  for (const mode of [0, 1, 2]) {
    const {run, counters} = fixture({mode, methods:[0, 0, 0]});
    const result = await run('read', {fields:['idx']});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.editor, {value:0, text:'Отключено', disabled:true});
    const rejected = await run('edit', {steps:[{fields:['idx'], method:2, editor:'apply'}], finish:'apply'});
    assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected));
    assert.match(rejected.error.message, /mode 3/);
    assertFlags(result.output.current, [false, false, false], [0, 0, 0], [false, false, false]);
    assert.deepEqual(counters, {done:0, closes:2, wizard:0, save:0});
  }
});

test('waits for the asynchronous reveal callback before clicking a rendered field', async () => {
  const {run, revealEvents} = fixture({offscreen:true, revealCallback:'async'});
  const result = await run('read', {fields:['amount']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(revealEvents, ['callback', 'amount']);
});

for (const state of ['covered', 'masked']) {
  test(`reconfirms the revealed hit after the field is temporarily ${state}`, async () => {
    const {run, revealEvents} = fixture({offscreen:true, revealFrames:[state, 'ready']});
    const result = await run('read', {fields:['amount']});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(revealEvents, ['poll', 'poll', 'poll', 'amount']);
  });
}

test('reconfirms the revealed hit after the field coordinates shift', async () => {
  const {run, revealEvents} = fixture({offscreen:true, revealFrames:['shifted']});
  const result = await run('read', {fields:['amount']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(revealEvents, ['poll', 'poll', 'amount']);
});

for (const [options, stage] of [
  [{revealCallback:'late'}, 'the owned grid scroll'],
  [{revealFrames:['covered']}, 'the exact field row'],
]) {
  test(`times out waiting for ${stage} without clicking the field or applying changes`, async () => {
    const f = fixture({offscreen:true, ...options});
    const result = await f.run('edit', {
      steps:[{fields:['amount'], method:2, editor:'apply'}], finish:'apply',
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, 'CACHING_FIELDS_UNCONFIRMED');
    assert.ok(result.error.message.startsWith('Timed out waiting for ' + stage + ' for amount.'));
    assert.equal(f.elapsedMs, findStudioOp('dock_caching_fields_edit').action.timeout_ms);
    assert.deepEqual(f.clicks.map(tid => tid.split(';').at(-1)), ['btnSetup']);
    assert.deepEqual(f.counters, {done:0, closes:0, wizard:1, save:0});
  });
}

test('reveals an offscreen field without changing the existing Ctrl selection', async () => {
  const {run, clicks} = fixture({offscreen:true});
  const result = await run('edit', {
    steps:[{fields:['group', 'amount'], method:2, editor:'apply'}], finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.current.methods, [1, 2, 2]);
  assert.ok(clicks.some(tid => tid.endsWith(';colName_amount')));
});

test('refuses the exact E8010 deactivation question with cancel, leaving the graph inactive', async () => {
  const {run, node, clicks, counters} = fixture({deactivation:true});
  const result = await run('read');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(node.data.Status, 2);
  assert.deepEqual(clicks.map(tid => tid.split(';').at(-1)), ['btnSetup', 'cancel']);
  assert.deepEqual(counters, {done:0, closes:0, wizard:0, save:0});
});

test('advances the owned input-columns card with its disabled delete-header mask', async () => {
  const {run, clicks, counters} = fixture({fromInput:true});
  const result = await run('read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(clicks.filter(tid => tid.endsWith(';btnNext')).length, 1);
  assert.deepEqual(counters, {done:0, closes:1, wizard:0, save:0});
});
