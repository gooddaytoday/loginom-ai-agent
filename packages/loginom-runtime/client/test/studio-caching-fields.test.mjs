import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const labels = ['Отключено', 'При активации', 'При обращении', 'Выбранные поля'];

function fixture({mode = 3, methods = [1, 0, 0], offscreen = false, deactivation = false, fromInput = false, ...options} = {}) {
  const studio = createStudioFixture(options);
  const {addElement, addWizard, showCloseConfirm, makeStore, components, controller, document,
    globals, workflow, page, workspaceContext} = studio;
  page.evaluate = async expression => structuredClone(await runInNewContext(expression, {...globals, Date:BrowserDate}));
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
  const handlers = new Map();
  let pos = 0;
  let elapsed = 0;
  let operation = 0;
  let saved = {mode, methods:[...methods]};
  let controlDown = false;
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
    const tid = el.getAttribute('data-tid');
    clicks.push(tid);
    assert.ok(handlers.has(el), 'Unexpected click at ' + tid);
    handlers.get(el)();
  }};
  page.keyboard = {
    down:async key => { assert.equal(key, 'Control'); controlDown = true; },
    up:async key => { assert.equal(key, 'Control'); controlDown = false; },
  };
  page.waitForTimeout = async () => { elapsed += 30_000; };
  class BrowserDate extends Date {
    static now() { return Date.now() + elapsed; }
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
      controller.Node.data.node = workflow;
      controller.FController = original;
      root.remove();
      counters.wizard--;
    };
    button(root, base + ';btnClose', () => {
      counters.closes++;
      const {mask, dialog, yesButton} = showCloseConfirm(root);
      yesButton.rect = {x:1000, y:610, width:80, height:20};
      handlers.set(yesButton, () => {
        mask.remove();
        dialog.remove();
        returnToGraph();
      });
    });

    const pageTid = base + ';ReformColumnsWizard';
    const fields = add(root, pageTid, {ext:{}});
    const rows = ['idx', 'group', 'amount'].map((Name, ID) => {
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
      getStore:() => makeStore(rows),
      getView:() => ({getNode:record => rendered.get(record)}),
      ensureVisible(record, options) {
        assert.equal(options.select, false);
        assert.equal(options.focus, false);
        grid.appendChild(rendered.get(record));
      },
      getSelectionModel:() => ({getSelection:() => selected}),
    }});
    for (const row of rows) {
      const el = add(grid, null);
      rendered.set(row, el);
      const name = add(el, pageTid + ';colName_' + row.data.Name, {text:row.data.Name});
      handlers.set(name, () => { selected = controlDown ? [...selected, row] : [row]; });
      const cell = add(el, pageTid + ';colCachingMethod_' + row.data.Name, {className:'x-grid-cell-colCachingMethod'});
      innerCells.push(add(cell, null, {
        className:mode === 3 ? 'x-grid-cell-inner' : 'x-grid-cell-inner bg-grid-cell-inner-disabled',
      }));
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
    if (fromInput) {
      fields.remove();
      const tid = base + ';TuneDataSourceInputPortWizard';
      input = add(root, tid);
      title = add(root, base + ';cardWizardPanel;p.h;p.t', {text:'Настройка входных столбцов'});
      const inputGrid = add(input, tid + ';grdTargetColumns', {ext:{getStore:() => makeStore(rows)}});
      const header = add(inputGrid, tid + ';colTargetDelete', {ext:{disabled:true}});
      add(header, null, {className:'x-mask x-border-box'});
    }
    button(root, base + ';btnNext', () => {
      if (input?.isConnected) {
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
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:async code => structuredClone(await runInNewContext(code, {Date:BrowserDate})(page)),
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
  return {...studio, run, counters, clicks, node};
}

test('reads owned field methods and locked cells in a general mode, then cancels its own wizard', async () => {
  const {run, counters, clicks} = fixture({mode:1});
  const result = await run('read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.current.mode, 1);
  assert.deepEqual(result.output.current.fields.map(f => [f.name, f.method, f.cell_editable]),
    [['idx', 1, false], ['group', 0, false], ['amount', 0, false]]);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(counters, {done:0, closes:1, wizard:0, save:0});
  assert.equal(clicks.at(-1), 'msgbox;tlb;yes');
});

test('applies one Ctrl-selected group, preserves the other field, and reads actual usage after reopening', async () => {
  const {run, counters, clicks} = fixture();
  const result = await run('edit', {
    steps:[{fields:['group', 'amount'], method:2, editor:'apply'}], finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.steps[0].editor, {value:0, text:'Отключено', disabled:false});
  assert.deepEqual(result.output.current.fields.map(f => [f.method, f.required, f.usage_type, f.is_derived]),
    [[1, true, 3, false], [2, true, 3, false], [2, true, 3, false]]);
  assert.equal(clicks.filter(tid => tid === 'EditReformColumnDefForm;btnApply').length, 1);
  assert.deepEqual(counters, {done:1, closes:1, wizard:0, save:0});
});

test('keeps individual methods through draft mode changes and after applying general modes 0 and 1', async () => {
  const {run, counters} = fixture({methods:[1, 2, 0]});
  const enumerate = snapshot => snapshot.fields.map(field => field.method);
  const draft = await run('edit', {
    steps:[{mode:0}, {mode:3}, {mode:1}, {mode:3}, {mode:2}, {mode:3}], finish:'cancel',
  });
  assert.equal(draft.status, 'SUCCEEDED', JSON.stringify(draft));
  assert.deepEqual(draft.output.steps.map(step => step.draft.mode), [0, 3, 1, 3, 2, 3]);
  assert.ok(draft.output.steps.every(step => enumerate(step.draft).join() === '1,2,0'));
  assert.equal(counters.done, 0);
  for (const mode of [0, 1]) {
    const general = await run('edit', {steps:[{mode}], finish:'apply'});
    assert.equal(general.status, 'SUCCEEDED', JSON.stringify(general));
    assert.equal(general.output.current.mode, mode);
    const individual = await run('edit', {steps:[{mode:3}], finish:'apply'});
    assert.equal(individual.status, 'SUCCEEDED', JSON.stringify(individual));
    assert.deepEqual(enumerate(individual.output.current), [1, 2, 0]);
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
  assert.deepEqual(result.output.steps[0].draft.fields.map(f => f.method), [1, 2, 0]);
  assert.deepEqual(result.output.steps[1].draft.fields.map(f => f.method), [0, 2, 0]);
  assert.equal(result.output.steps[2].draft.mode, 2);
  assert.deepEqual(result.output.current, result.output.before);
  assert.equal(result.output.current.mode, 3);
  assert.equal(clicks.filter(tid => tid === 'EditReformColumnDefForm;btnCancel').length, 1);
  assert.equal(clicks.filter(tid => tid === 'msgbox;tlb;yes').length, 2);
  assert.deepEqual(counters, {done:0, closes:2, wizard:0, save:0});
});

test('applies all fields, then reads UsageType and Required independently of DefaultUsageType', async () => {
  const {run, counters} = fixture({methods:[1, 2, 0]});
  const all = await run('edit', {steps:[{fields:'all', method:1, editor:'apply'}], finish:'apply'});
  assert.equal(all.status, 'SUCCEEDED', JSON.stringify(all));
  assert.deepEqual(all.output.current.fields.map(f => f.method), [1, 1, 1]);
  const result = await run('edit', {
    steps:[{fields:['group'], method:2, editor:'apply'}, {fields:['amount'], method:0, editor:'apply'}],
    finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.current.fields.map(f => [f.method, f.usage_type, f.required, f.is_derived]),
    [[1, 3, true, false], [2, 3, true, false], [0, 0, false, false]]);
  const cleared = await run('edit', {steps:[{fields:['idx'], method:0, editor:'apply'}], finish:'apply'});
  assert.equal(cleared.status, 'SUCCEEDED', JSON.stringify(cleared));
  assert.deepEqual(cleared.output.current.fields.map(f => [f.method, f.usage_type, f.required, f.is_derived]),
    [[0, 0, false, false], [2, 3, true, false], [0, 0, false, false]]);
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
    assert.deepEqual(result.output.current.fields.map(f => [f.required, f.usage_type, f.is_derived]),
      [[false, 0, false], [false, 0, false], [false, 0, false]]);
    assert.deepEqual(counters, {done:0, closes:2, wizard:0, save:0});
  }
});

test('reveals an offscreen field without changing the existing Ctrl selection', async () => {
  const {run, clicks} = fixture({offscreen:true});
  const result = await run('edit', {
    steps:[{fields:['group', 'amount'], method:2, editor:'apply'}], finish:'apply',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.current.fields.map(f => f.method), [1, 2, 2]);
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
