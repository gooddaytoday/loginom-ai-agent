import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {redactStudioForLog} from '../lib/executor.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const ids = {document_id:'doc-1', workflow_id:'wf-1', node_id:'soap-1'};
const op = () => findStudioOp('dock_soap_request');

async function run(fixture, command) {
  const operation = op();
  assert.ok(operation, 'SOAP Request is registered as a Dock tool');
  const request = {operation_id:'soap-op', ...ids, ...command};
  validateActionParameters(operation.tool.inputSchema, request);
  const prepared = operation.prepare(request, fixture.workspaceContext);
  const task = {...prepared.browserTask, operationId:'soap-op', deadline:Date.now() + 2000};
  const receipt = await runInNewContext(operation.browserCode(task), {page:fixture.page});
  if (receipt.status === 'SUCCEEDED') validateActionParameters(operation.action.output_schema, receipt.output);
  operation.validateReceipt(prepared, receipt);
  return receipt;
}

function wizardFixture(initial, f = createStudioFixture()) {
  const clickHandlers = new Map();
  const keyHandlers = {};
  let x = 20;
  const place = el => {
    el.rect = {x, y:20, width:16, height:20};
    x += 22;
    return el;
  };
  const wizard = f.addWizard();
  const base = wizard.getAttribute('data-tid');
  const node = {};
  const tree = {ParentNode:f.workflow, FGuid:ids.node_id, FModelNode:node};
  f.controller.Node.data.node = Object.assign(new f.globals.bg.app.WizardTreeNode(), {ParentNode:tree});
  f.controller.FController = {FModelNode:node, FView:{el:{dom:wizard}}};
  const show = name => {
    const current = wizard.children.find(el => el.getAttribute('data-tid')?.endsWith('Wizard'));
    current?.remove();
    return f.addElement(wizard, 'div', {tid:base + ';' + name});
  };
  const button = (parent, tid, callback, options = {}) => {
    const el = place(f.addElement(parent, 'button', {tid, ...options}));
    clickHandlers.set(el.rect.x + 8, callback);
    return el;
  };
  f.page.mouse = {click:async mouseX => {
    assert.ok(clickHandlers.has(mouseX), 'click resolves to the intended control');
    clickHandlers.get(mouseX)();
  }};
  f.page.keyboard = {press:async key => keyHandlers[key]?.()};
  const field = (parent, tid, initial, extras) => {
    let value = initial;
    return f.addElement(parent, 'input', {tid, ext:{
      getValue:() => value, setValue:next => { value = next; }, ...extras,
    }});
  };
  const area = show(initial);
  if (initial === 'AdditionalParamsWizard') {
    field(area, 'p;pedDumpRequest;ValueControl', false);
    field(area, 'p;pedUseResponseStub;ValueControl', false);
  }
  return {...f, wizard, base, show, area, place, button, field, clickHandlers, keyHandlers};
}

test('opens, navigates and cancels with the Studio wizard and input-column masks', async () => {
  const graph = graphFixture();
  const inputPage = 'TuneDataSourceInputPortWizard';
  const prefix = graph.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  graph.addElement(graph.document.body, 'button', {tid:prefix + ';ModelForm;btnSetup', ext:{disabled:false}});
  graph.page.mouse = {click:async () => {
    const f = wizardFixture(inputPage, graph);
    f.wizard.classList.add('bg-mask-message');
    const column = f.addElement(f.area, 'div', {
      tid:f.base + ';' + inputPage + ';colTargetDelete', ext:{disabled:true},
    });
    f.addElement(column, 'div', {className:'x-mask x-border-box'});
    const method = f.addElement(f.wizard, 'div', {tid:f.base + ';RequestMethodWizard'});
    method.style.display = 'none';
    f.button(f.wizard, f.base + ';btnNext', () => {
      f.area.style.display = 'none';
      method.style.display = '';
    });
    f.button(f.wizard, f.base + ';btnPrev', () => {
      method.style.display = 'none';
      f.area.style.display = '';
    });
    f.button(f.wizard, f.base + ';btnClose', () => {
      const {dialog, mask, yesButton} = f.showCloseConfirm(f.wizard);
      f.place(yesButton);
      f.clickHandlers.set(yesButton.rect.x + 8, () => {
        dialog.remove();
        mask.remove();
        f.wizard.remove();
        f.controller.Node.data.node = f.workflow;
        f.controller.FController = graph.model;
      });
      f.button(dialog, 'msgbox;tlb;no', () => assert.fail('cancel chose to keep editing'), {text:'Нет'});
    });
  }};

  for (const [action, page] of [
    ['open', inputPage], ['read', inputPage], ['next', 'RequestMethodWizard'],
    ['back', inputPage], ['cancel', 'graph'],
  ]) {
    const result = await run(graph, {action});
    assert.equal(result.status, 'SUCCEEDED', action + ': ' + JSON.stringify(result.error));
    assert.equal(result.output.page, page);
    assert.equal(result.output.save_count + result.output.save_as_count, 0);
  }
});

for (const wizardFirst of [true, false]) {
  test(`cancels the early SOAP wizard when ${wizardFirst ? 'the DOM' : 'the active node'} settles first`, async () => {
    const graph = graphFixture();
    const f = wizardFixture('TuneDataSourceInputPortWizard', graph);
    f.addElement(f.wizard, 'div', {tid:f.base + ';RequestMethodWizard'}).style.display = 'none';
    const removeWizard = () => f.wizard.remove();
    const restoreGraph = () => {
      f.controller.Node.data.node = f.workflow;
      f.controller.FController = graph.model;
    };
    const [first, second] = wizardFirst ? [removeWizard, restoreGraph] : [restoreGraph, removeWizard];
    let polls = 0;
    f.button(f.wizard, f.base + ';btnClose', first);
    f.page.waitForTimeout = async () => {
      polls++;
      second();
    };

    const result = await run(f, {action:'cancel'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.page, 'graph');
    assert.equal(polls, 1);
    assert.equal(result.output.save_count + result.output.save_as_count, 0);
  });
}

test('refuses to cancel a visible SOAP wizard owned by another node', async () => {
  const f = wizardFixture('RequestMethodWizard');
  f.controller.Node.data.node.ParentNode.FGuid = 'other-soap';
  f.button(f.wizard, f.base + ';btnClose', () => assert.fail('foreign wizard closed'));
  const result = await run(f, {action:'cancel'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_REQUEST_PREFLIGHT');
  assert.ok(f.wizard.isConnected);
});

for (const [command, code] of [
  [{action:'output', port_index:2}, 'SOAP_OUTPUT_PREVIEW_REQUIRED'],
  [{action:'inspect'}, 'SOAP_INSPECTOR_REQUIRED'],
]) {
  test(`rejects ${command.action} while the SOAP settings wizard is open`, async () => {
    const f = wizardFixture('RequestMethodWizard');
    const result = await run(f, command);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, code);
  });
}

test('blocks navigation under a wizard overlay, mask message, foreign dialog or menu', async () => {
  const f = wizardFixture('RequestMethodWizard');
  f.wizard.classList.add('bg-mask-message');
  const column = f.addElement(f.area, 'div', {tid:'p;colDelete', ext:{disabled:true}});
  f.button(f.wizard, f.base + ';btnNext', () => assert.fail('an overlay blocked this action'));
  for (const [parent, className, code] of [
    [f.area, 'x-mask', 'SOAP_REQUEST_PREFLIGHT'],
    [column, 'x-mask-msg', 'SOAP_REQUEST_PREFLIGHT'],
    [f.document.body, 'x-window', 'SOAP_DIALOG_OPEN'],
    [f.document.body, 'x-menu', 'SOAP_REQUEST_PREFLIGHT'],
  ]) {
    const overlay = f.addElement(parent, 'div', {className});
    const result = await run(f, {action:'next'});
    assert.equal(result.status, 'NOT_APPLIED', className);
    assert.equal(result.error.code, code);
    overlay.remove();
  }
});

test('reads the bound SOAP wizard and requires consent before “continue anyway”', async () => {
  const f = wizardFixture('RequestMethodWizard');
  f.addElement(f.wizard, 'button', {tid:f.base + ';btnError', attrs:{'data-qtip':'Метод не выбран'}});
  f.button(f.wizard, f.base + ';btnNext', () => f.show('WSDLRequestWizard'), {attrs:{'data-qtip':'Всё равно далее'}});
  const result = await run(f, {action:'read'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.page, 'RequestMethodWizard');
  assert.equal(result.output.warning, 'SOAP_CONTINUE_ANYWAY');
  assert.equal(result.output.package_saved, false);
  assert.equal((await run(f, {action:'next'})).error.code, 'SOAP_CONTINUE_ANYWAY');
  assert.equal((await run(f, {action:'next', allow_warning:true})).output.page, 'WSDLRequestWizard');
});

test('reads and advances past the empty mask on the disabled SOAP services tree', async () => {
  const f = wizardFixture('RequestMethodWizard');
  const tree = f.addElement(f.area, 'div', {
    tid:f.base + ';RequestMethodWizard;trpServices', ext:{disabled:true},
  });
  const target = '0>SOAP 1.1>Ping';
  const operation = f.button(tree, 'p;colChecker_' + target, () => assert.fail('disabled tree was clicked'));
  f.addElement(tree, 'div', {className:'x-mask x-border-box'}).rect = {...operation.rect};
  f.addElement(f.wizard, 'button', {tid:f.base + ';btnError',
    attrs:{'data-qtip':'Подключение к Web-сервису не активно'}});
  f.button(f.wizard, f.base + ';btnNext', () => f.show('WSDLRequestWizard'), {
    attrs:{'data-qtip':'Всё равно далее'},
  });

  const read = await run(f, {action:'read'});
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.equal(read.output.page, 'RequestMethodWizard');
  assert.equal(read.output.warning, 'SOAP_CONTINUE_ANYWAY');
  assert.equal(read.output.state.warning_kind, 'connection_inactive');

  const select = await run(f, {action:'operation', target});
  assert.equal(select.status, 'NOT_APPLIED');
  assert.equal(select.error.code, 'SOAP_CONTROL_UNAVAILABLE');

  const next = await run(f, {action:'next', allow_warning:true});
  assert.equal(next.status, 'SUCCEEDED', JSON.stringify(next.error));
  assert.equal(next.output.page, 'WSDLRequestWizard');
});

test('blocks read and next for a loading mask or a mask on the enabled SOAP services tree', async () => {
  const f = wizardFixture('RequestMethodWizard');
  const tree = f.addElement(f.area, 'div', {
    tid:f.base + ';RequestMethodWizard;trpServices', ext:{disabled:true},
  });
  const mask = f.addElement(tree, 'div', {className:'x-mask x-border-box'});
  f.button(f.wizard, f.base + ';btnNext', () => assert.fail('masked wizard advanced'));

  for (const [disabled, text] of [[true, 'Загрузка…'], [false, '']]) {
    f.components.get(tree.id).disabled = disabled;
    mask.textContent = text;
    for (const command of [{action:'read'}, {action:'next', allow_warning:true}]) {
      const result = await run(f, command);
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'SOAP_REQUEST_PREFLIGHT');
    }
  }
});

test('classifies the Studio warning for an unconfigured SOAP response', async () => {
  const f = wizardFixture('OperationOutputWizard');
  f.addElement(f.wizard, 'button', {tid:f.base + ';btnError',
    attrs:{'data-qtip':'Ответ сервиса не настроен'}});

  const result = await run(f, {action:'read'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.state.warning_kind, 'response_fields_required');
});

test('reports SOAP 1.2 schema failure and still permits wizard recovery', async () => {
  const graph = graphFixture();
  const f = wizardFixture('RequestMethodWizard', graph);
  const error = f.addElement(f.wizard, 'button', {tid:f.base + ';btnError',
    attrs:{'data-qtip':'libxml2 3004 fixture-specific diagnostic'}});
  error.rect.y = 48;
  f.button(f.wizard, f.base + ';btnNext', () => assert.fail('invalid wizard advanced'), {
    attrs:{'data-qtip':'Всё равно далее'},
  });
  f.button(f.wizard, f.base + ';btnPrev', () => {
    f.show('TuneVariablesMappingWizard').rect.y = 48;
  });
  f.button(f.wizard, f.base + ';btnClose', () => {
    const {dialog, mask, yesButton} = f.showCloseConfirm(f.wizard);
    dialog.rect.width = 240;
    const dismiss = () => {
      dialog.remove();
      mask.remove();
      f.wizard.classList.remove('bg-mask-message');
    };
    f.place(yesButton);
    f.clickHandlers.set(yesButton.rect.x + 8, () => {
      dismiss();
      f.wizard.remove();
      f.controller.Node.data.node = f.workflow;
      f.controller.FController = graph.model;
    });
    f.button(dialog, 'msgbox;tlb;no', dismiss, {text:'Нет'});
  });
  const tree = f.addElement(f.area, 'div', {tid:'p;trpServices'});
  const row = f.addElement(tree, 'div', {attrs:{'aria-expanded':'false'}});
  f.button(row, 'p;colText_0>SOAP 1.1;TreeExpander', () => row.setAttribute('aria-expanded', 'true'));
  const target = '0>SOAP 1.1>Ping';
  const operation = f.button(row, 'p;colChecker_' + target, () => {
    operation.setAttribute('aria-checked', 'true');
    error.setAttribute('data-qtip', '');
  });

  const observation = await run(f, {action:'read'});
  assert.equal(observation.status, 'SUCCEEDED');
  assert.equal(observation.output.warning, 'SOAP_XML_3004');
  assert.doesNotMatch(JSON.stringify(observation), /fixture-specific/);
  const result = await run(f, {action:'next', allow_warning:true});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_XML_3004');
  assert.doesNotMatch(JSON.stringify(result), /fixture-specific/);
  assert.equal((await run(f, {action:'keep_editing'})).output.warning, 'SOAP_XML_3004');
  const expanded = await run(f, {action:'expand', target:'0>SOAP 1.1'});
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded.error));
  const selected = await run(f, {action:'operation', target});
  assert.equal(selected.status, 'SUCCEEDED');
  assert.equal(selected.output.state.entries.find(entry => entry.target === target).checked, true);
  error.setAttribute('data-qtip', 'libxml2 3004 fixture-specific diagnostic');
  assert.equal((await run(f, {action:'back'})).output.page, 'TuneVariablesMappingWizard');
  const cancelled = await run(f, {action:'cancel'});
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled.error));
  assert.equal(cancelled.output.page, 'graph');
});

test('rejects dump roots, missing consent and timeouts beyond the range before edits', async () => {
  const f = wizardFixture('AdditionalParamsWizard');
  for (const settings of [
    {dump_request:{folder:' / ', consent:true}},
    {dump_request:{folder:'/folder', consent:false}},
    {timeout:2073601},
  ]) {
    await assert.rejects(run(f, {action:'settings', settings}), /SOAP_DUMP_FOLDER_REQUIRED|Invalid parameters/);
  }
  const timeZone = f.field(f.area, 'p;pedTimeZone;ValueControl', null, {
    forceSelection:true, getStore:() => ({getRange:() => []}),
  });
  const strict = f.field(f.area, 'p;pedStrictValidation;ValueControl', false);
  const result = await run(f, {action:'settings', settings:{strict_validation:true, time_zone:'+03:00'}});
  assert.equal(result.error.code, 'SOAP_TIME_ZONE_EMPTY');
  assert.equal(f.components.get(strict.id).getValue(), false);
  assert.equal(f.components.get(timeZone.id).getValue(), null);
});

test('preserves zero as both a grouped input column and the timeout', async () => {
  const f = wizardFixture('AdditionalParamsWizard');
  f.field(f.area, 'p;rbComplex', false);
  const row = {get:key => ({name:'request_id', value:0})[key]};
  f.field(f.area, 'p;cbxField', null, {
    getStore:() => ({getRange:() => [row]}), valueField:'value', displayField:'name',
  });
  f.field(f.area, 'p;pedTimeout;ValueControl', -1);
  const result = await run(f, {action:'settings', settings:{request_id_field:'request_id', timeout:0}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.state.id_field, 0);
  assert.equal(result.output.state.timeout, 0);
});

for (const [initial, emptyValue] of [[-1, -1], [30, -1], [30, null]]) {
  test(`confirms clearing timeout from ${initial} when the empty control returns ${emptyValue}`, async () => {
    const f = wizardFixture('AdditionalParamsWizard');
    let timeout = initial;
    const writes = [];
    f.field(f.area, 'p;pedTimeout;ValueControl', initial, {
      getValue:() => timeout,
      setValue:value => {
        writes.push(value);
        timeout = value === -1 || value === null ? emptyValue : value;
      },
    });

    const result = await run(f, {action:'settings', settings:{timeout:-1}});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.state.timeout, -1);
    assert.deepEqual(writes, initial === -1 ? [] : [-1]);
  });
}

test('the two-button close dialog’s Нет leaves the master open without applying', async () => {
  const f = wizardFixture('WSDLCustomHeadersWizard');
  const grid = f.addElement(f.area, 'div', {tid:'p;grdCustomHeaders', ext:{
    getStore:() => f.makeStore([]),
    getView:() => ({}),
    getColumnManager:() => ({getColumns:() => ['colName','colHeaderValue'].map(name => ({getItemId:() => name}))}),
  }});
  assert.ok(grid.isConnected);
  f.button(f.wizard, f.base + ';btnClose', () => {
    const {dialog, mask} = f.showCloseConfirm(f.wizard);
    f.button(dialog, 'msgbox;tlb;no', () => {
      dialog.remove();
      mask.remove();
      f.wizard.classList.remove('bg-mask-message');
    }, {text:'Нет'});
  });
  const result = await run(f, {action:'keep_editing'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.page, 'WSDLCustomHeadersWizard');
  assert.equal(result.output.save_count + result.output.save_as_count, 0);
  assert.ok(f.wizard.isConnected);
});

test('edits the literal header widget, tabs out, and keeps header values out of the receipt and journal', async () => {
  const f = wizardFixture('WSDLCustomHeadersWizard');
  const secret = 'fixture-header-value';
  const record = {get:name => name === 'HeaderName' ? 'Authorization' : undefined};
  const columns = [
    {getItemId:() => 'colName', dataIndex:'HeaderName'},
    {getItemId:() => 'colHeaderValue'},
  ];
  const nameCell = f.addElement(f.area, 'td');
  const valueCell = f.addElement(f.area, 'td');
  const widget = f.addElement(valueCell, 'div', {tid:'p;StringPropEdit-1'});
  const literal = f.field(widget, 'p;ValueContainer;ValueControl', 'old');
  const inactive = f.field(widget, 'p;VariableContainer;VariableControl', 'previous-variable');
  f.addElement(f.area, 'div', {tid:'p;grdCustomHeaders', ext:{
    getStore:() => f.makeStore([record]),
    getView:() => ({getCell:(_record, column) => column === columns[0] ? nameCell : valueCell}),
    getColumnManager:() => ({getColumns:() => columns}),
  }});
  let tabs = 0;
  f.keyHandlers.Tab = () => { tabs++; };
  const args = {action:'header_edit', header:'Authorization', value:secret};
  const result = await run(f, args);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(f.components.get(literal.id).getValue(), secret);
  assert.equal(f.components.get(inactive.id).getValue(), 'previous-variable');
  assert.equal(tabs, 1);
  assert.deepEqual(result.output.state.headers, [{name:'Authorization', value:'[REDACTED]'}]);
  const journal = redactStudioForLog({action_key:'soap.request', parameters:args, outcome:result});
  assert.equal(journal.parameters.value, '[REDACTED]');
  assert.doesNotMatch(JSON.stringify(journal), /fixture-header-value/);
});

function graphFixture(label = 'SOAP-запрос') {
  const f = createStudioFixture({packagePath:'/draft/example.lgp'});
  const model = f.controller.FController;
  const canvas = f.addElement(f.document.body, 'svg', {tid:'p;ModelForm;cmpDiagram'});
  const bodyTid = 'p;Graph;' + label;
  const node = {FGuid:ids.node_id, data:{}, FCell:{}};
  const drawings = new Map([[node.FCell, f.addElement(canvas, 'g', {tid:bodyTid})]]);
  const ports = [0, 1, 2].map(index => {
    const port = {parent:node, FGuid:'port-' + index, FCell:{parent:node.FCell}, FType:1, FSubType:1, FPortIndex:index};
    drawings.set(port.FCell, f.addElement(canvas, 'image', {
      tid:bodyTid + ';Output_Data-' + index,
      attrs:{href:index === 1 ? 'output_table_inactive.svg' : 'output_table_active.svg'},
    }));
    return port;
  });
  node.FPorts = [{FCollection:ports}];
  model.FDiagram = {
    FNodes:{FCollection:[node]},
    FmxGraph:{container:canvas, getSelectionCells:() => [node.FCell],
      view:{getState:cell => ({shape:{node:drawings.get(cell)}})}},
  };
  return {...f, node, model, ports, drawings};
}

function inspectorFixture(labels, label = 'SOAP-запрос', type = 'SOAP-запрос') {
  const f = graphFixture(label);
  const base = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix + ';ModelForm;';
  const panel = f.addElement(f.document.body, 'div', {tid:base + 'PropertyInspector'});
  f.addElement(f.document.body, 'button', {tid:base + 'btnTogglePropInspector', ext:{pressed:true}});
  const root = {data:{text:type, DisplayValue:label}, childNodes:labels.map(text => ({
    data:{text, DisplayValue:text === 'Настройки пользовательских заголовков' ? 'fixture-header-data' : 'fixture property value'},
  }))};
  f.node.FLabel = {FRawValue:label};
  f.model.FPropertyInspector = {FModelNode:f.node.data, FView:{el:{dom:panel}}};
  f.addElement(panel, 'div', {tid:base + 'PropertyInspector;trpInspector', ext:{
    getStore:() => ({isLoading:() => false, getRange:() => [root, ...root.childNodes], getCount:() => labels.length + 1}),
    getRootNode:() => root,
  }});
  return f;
}

const soapPropertyLabels = ['Сигнатура выбранной операции', 'Настройки отладки запроса', 'Общий тайм-аут (с)',
  ...Array.from({length:19}, (_, index) => 'Fixture property ' + index)];
const headerProperty = 'Настройки пользовательских заголовков';

for (const configured of [false, true]) {
  const labels = configured ? [...soapPropertyLabels, headerProperty] : soapPropertyLabels;
  test(`reads ${labels.length} SOAP properties and three owned outputs`, async () => {
    const result = await run(inspectorFixture(labels), {action:'inspect'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(result.output.state.properties.map(property => property.name), labels);
    assert.deepEqual(result.output.state.ports.map(port => port.status), ['active', 'inactive', 'active']);
    if (configured) assert.equal(result.output.state.properties.at(-1).value, '[REDACTED]');
    assert.doesNotMatch(JSON.stringify(result), /fixture-header-data/);
  });
}

test('requires an open SOAP inspector and reports a blocking overlay first', async () => {
  const f = graphFixture();
  const command = {action:'inspect'};
  const result = await run(f, command);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_INSPECTOR_REQUIRED');

  f.addElement(f.document.body, 'div', {className:'x-mask-msg'});
  const blocked = await run(f, command);
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.error.code, 'SOAP_REQUEST_PREFLIGHT');
});

test('requires an inspector for a renamed SOAP node and rejects a foreign inspector', async () => {
  const command = {action:'inspect'};
  const label = 'Пользовательская метка';
  const open = await run(inspectorFixture(soapPropertyLabels, label), command);
  assert.equal(open.status, 'SUCCEEDED', JSON.stringify(open.error));

  const closed = await run(graphFixture(label), command);
  assert.equal(closed.status, 'NOT_APPLIED');
  assert.equal(closed.error.code, 'SOAP_INSPECTOR_REQUIRED');

  const foreign = await run(inspectorFixture(['Other property', ...soapPropertyLabels.slice(1)], 'Чужой узел'), command);
  assert.equal(foreign.status, 'NOT_APPLIED');
  assert.equal(foreign.error.code, 'SOAP_REQUEST_PREFLIGHT');
});

test('rejects the selected calculator inspector when inspecting a renamed SOAP node by ID', async () => {
  const f = inspectorFixture(['Other property'], 'Калькулятор', 'Калькулятор');
  f.node.FGuid = 'calculator-1';
  const soap = {FGuid:ids.node_id, data:{}, FCell:{}};
  const diagram = f.model.FDiagram;
  diagram.FNodes.FCollection.push(soap);
  f.drawings.set(soap.FCell, f.addElement(diagram.FmxGraph.container, 'g', {tid:'p;Graph;Пользовательская метка'}));

  const result = await run(f, {action:'inspect'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_REQUEST_PREFLIGHT');
});

test('rejects a SOAP inspector with the expected row count but missing SOAP properties', async () => {
  for (const labels of [
    ['Other property', ...soapPropertyLabels.slice(1)],
    [...soapPropertyLabels, 'Other property'],
  ]) {
    const result = await run(inspectorFixture(labels), {action:'inspect'});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'SOAP_INSPECTOR_REQUIRED');
  }
});

test('requires a quick preview of the requested active SOAP output and reports a blocking overlay first', async () => {
  const f = graphFixture();
  const command = {action:'output', port_index:2};
  const result = await run(f, command);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_OUTPUT_PREVIEW_REQUIRED');

  f.addElement(f.document.body, 'div', {className:'x-mask-msg'});
  const blocked = await run(f, command);
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.error.code, 'SOAP_REQUEST_PREFLIGHT');
});

test('maps preview columns by dataIndex after RawOutput moves ahead of ErrorDesc', async () => {
  const f = graphFixture();
  const previewWindow = f.addElement(f.document.body, 'div', {className:'x-window'});
  const preview = f.addElement(previewWindow, 'div', {tid:'p;PreviewForm'});
  f.model.FPreviewManager = {FPreviewVisible:true, FPreviewWindow:{FView:{el:{dom:previewWindow}}}, FPreviewForm:{
    FView:{el:{dom:preview}}, FCurrentPreviewNode:f.node, FCurrentPreviewPort:f.ports[2],
  }};
  const columns = [
    {dataIndex:'RequestID', text:'Идентификатор'},
    {dataIndex:'ErrorCode', text:'Код'},
    {dataIndex:'RawOutput', text:'Ответ'},
    {dataIndex:'ErrorDesc', text:'Описание ошибки'},
  ];
  f.addElement(preview, 'div', {tid:'p;grdDataTable', ext:{getColumnManager:() => ({getColumns:() => columns})}});
  const source = {};
  f.addElement(preview, 'div', {tid:'p;DataSetForm', ext:{Controller:{
    FModelNode:f.node.data, FDataSource:source, FDataTable:{FTotalRowCount:3, FDataSource:source},
  }}});
  const result = await run(f, {action:'output', port_index:2});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.state.port.guid, 'port-2');
  assert.equal(result.output.state.columns.ErrorDesc, 'Описание ошибки');
  assert.equal(result.output.state.columns.RawOutput, 'Ответ');
  assert.equal(result.output.state.row_count, 3);
  const wrongPort = await run(f, {action:'output', port_index:0});
  assert.equal(wrongPort.status, 'NOT_APPLIED');
  assert.equal(wrongPort.error.code, 'SOAP_OUTPUT_PREVIEW_REQUIRED');
  assert.equal((await run(f, {action:'output', port_index:1})).status, 'NOT_APPLIED');
});

test('rejects cached Quick Preview data for an inactive SOAP output', async () => {
  const f = graphFixture();
  const previewWindow = f.addElement(f.document.body, 'div', {className:'x-window'});
  const preview = f.addElement(previewWindow, 'div', {tid:'p;PreviewForm'});
  f.model.FPreviewManager = {FPreviewVisible:true, FPreviewWindow:{FView:{el:{dom:previewWindow}}}, FPreviewForm:{
    FView:{el:{dom:preview}}, FCurrentPreviewNode:f.node, FCurrentPreviewPort:f.ports[1],
  }};
  f.addElement(preview, 'div', {tid:'p;grdDataTable', ext:{
    getColumnManager:() => ({getColumns:() => [{dataIndex:'RequestID', text:'Идентификатор'}]}),
  }});
  const source = {};
  f.addElement(preview, 'div', {tid:'p;DataSetForm', ext:{Controller:{
    FModelNode:f.node.data, FDataSource:source, FDataTable:{FTotalRowCount:3, FDataSource:source},
  }}});

  const result = await run(f, {action:'output', port_index:1});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SOAP_OUTPUT_PREVIEW_REQUIRED');
});

test('applies Done to the same canvas node with no Save or Save As gesture', async () => {
  const graph = graphFixture();
  const f = wizardFixture('DoneWizard', graph);
  const hidden = f.addElement(f.wizard, 'div', {tid:f.base + ';AdditionalParamsWizard'});
  hidden.style.display = 'none';
  f.addElement(f.wizard, 'div', {tid:f.base + ';RequestMethodWizard'}).style.display = 'none';
  f.field(hidden, f.base + ';AdditionalParamsWizard;pedDumpRequest;ValueControl', false);
  f.field(hidden, f.base + ';AdditionalParamsWizard;pedUseResponseStub;ValueControl', false);
  const gestures = [];
  f.button(f.wizard, f.base + ';btnDone', () => {
    gestures.push('Done');
    f.wizard.remove();
    f.controller.Node.data.node = f.workflow;
    f.controller.FController = graph.model;
  });
  const error = f.addElement(f.wizard, 'button', {tid:f.base + ';btnError', attrs:{'data-qtip':'libxml2 3004'}});
  const refused = await run(f, {action:'apply'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'SOAP_XML_3004');
  assert.deepEqual(gestures, []);
  error.remove();
  const result = await run(f, {action:'apply'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.page, 'graph');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(gestures, ['Done']);
  assert.equal(f.pkg.PackageFileName, '/draft/example.lgp');
});

test('checks exactly one response path when two fields have the same leaf name', async () => {
  const f = wizardFixture('OperationOutputWizard');
  const tree = f.addElement(f.area, 'div', {tid:'p;trpXmlTree'});
  const first = f.button(tree, 'p;colTreeNode_0>response>item>label;TreeCheckbox', () => {
    first.classList.add('x-tree-checkbox-checked');
  });
  const second = f.button(tree, 'p;colTreeNode_0>response>label;TreeCheckbox', () => assert.fail('wrong path'));
  const result = await run(f, {action:'check', target:'0>response>item>label', checked:true});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(first.classList.contains('x-tree-checkbox-checked'), true);
  assert.equal(second.classList.contains('x-tree-checkbox-checked'), false);
});

test('sets the outgoing time-zone mode independently of the response time zone', async () => {
  const f = wizardFixture('WSDLRequestWizard');
  const record = {get:key => key === 'id' ? 0 : 'Не указывать'};
  f.field(f.area, 'p;pedSpecifyTimeZone;ValueControl', 2, {
    getStore:() => ({getRange:() => [record]}), valueField:'id', displayField:'label', forceSelection:true,
  });
  const result = await run(f, {action:'request_time_zone', value:0});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.state.request_time_zone, 0);
});

test('commits and clears one named request link through its native cell editor', async () => {
  const f = wizardFixture('WSDLRequestWizard');
  const tree = f.addElement(f.area, 'div', {tid:'p;trpXmlTree'});
  const target = '0>Сообщение:_input>Часть:_parameters>AddRequest>a';
  let editor;
  const cell = f.button(tree, 'p;colRequestLink_' + target, () => {
    const row = {get:key => key === 'id' ? 0 : 'input_a'};
    editor = f.field(tree, 'p;trpXmlTree;tree;celleditor;cbx', null, {
      getStore:() => ({getRange:() => [row]}), valueField:'id', displayField:'label',
      forceSelection:true, focus() {}, setRawValue() {},
    });
  });
  f.keyHandlers.Enter = () => {
    const linked = f.components.get(editor.id).getValue() === 0;
    cell.textContent = linked ? 'input_a' : '';
    editor.remove();
  };
  const linked = await run(f, {action:'link', target, column:'input_a'});
  assert.equal(linked.status, 'SUCCEEDED');
  assert.equal(linked.output.state.entries[0].column, 'input_a');
  const cleared = await run(f, {action:'link', target, column:null});
  assert.equal(cleared.status, 'SUCCEEDED');
  assert.equal(cleared.output.state.entries[0].column, null);
});

for (const {name, before, after, confirmation} of [
  {name:'already matching links', before:'input_a', after:'input_a'},
  {name:'no matching columns', before:null, after:null},
  {name:'no matches after overwrite confirmation', before:'input_a', after:null, confirmation:true},
]) {
  test('completes auto_link with ' + name, async () => {
    const f = wizardFixture('WSDLRequestWizard');
    let linked = before;
    const record = {getId:() => 'field-a', get:() => linked};
    const root = {cascadeBy:visit => visit(record)};
    const tree = f.addElement(f.area, 'div', {tid:'p;trpXmlTree', ext:{
      getStore:() => ({getRoot:() => root}),
      getColumnManager:() => ({getColumns:() => [{getItemId:() => 'colRequestLink', dataIndex:'Link'}]}),
    }});
    const cell = f.addElement(tree, 'div', {tid:'p;colRequestLink_0>request>a', text:linked ?? ''});
    let clicks = 0;
    let confirmations = 0;
    const queue = {IsEmpty:true};
    f.components.get(f.wizard.id)[Symbol('LockQueue')] = queue;
    const completeAutoLink = () => {
      queue.IsEmpty = false;
      autoLink.disabled = true;
      const mask = f.addElement(f.area, 'div', {className:'x-mask'});
      let settlingPolls = 0;
      f.page.waitForTimeout = async () => {
        if (mask.isConnected) {
          linked = after;
          cell.textContent = linked ?? '';
          mask.remove();
        }
        else if (autoLink.disabled) autoLink.disabled = false;
        else if (++settlingPolls === 3) queue.IsEmpty = true;
      };
    };
    const autoLink = f.button(f.area, 'p;btnAutoLink', () => {
      clicks++;
      if (!confirmation) return completeAutoLink();
      const message = 'Выполнить автоматическое связывание?';
      const {dialog, mask, yesButton} = f.showCloseConfirm(f.wizard, {message});
      dialog.textContent = message;
      f.place(yesButton);
      f.clickHandlers.set(yesButton.rect.x + 8, () => {
        confirmations++;
        dialog.remove();
        mask.remove();
        f.wizard.classList.remove('bg-mask-message');
        completeAutoLink();
      });
    });

    const result = await run(f, {action:'auto_link', overwrite:true});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.state.entries[0].column, after);
    assert.equal(result.cleanup_complete, true);
    assert.equal(queue.IsEmpty, true);
    assert.equal(clicks, 1);
    assert.equal(confirmations, confirmation ? 1 : 0);
  });
}

test('sets a response stub only after the owned file picker returns the selected XML', async () => {
  const f = wizardFixture('AdditionalParamsWizard');
  const stub = f.field(f.area, 'p;pedResponseStub;ValueControl', '');
  f.button(f.area, 'p;pedResponseStub;ValueControl;trg_picker', () => {
    const dialog = f.addElement(f.document.body, 'div', {tid:'OpenDialogForm', className:'x-window',
      ext:{$className:'bg.filedialog.view.OpenDialogForm', modal:true}});
    const file = f.field(dialog, 'OpenDialogForm;edtFileName', '');
    f.button(dialog, 'OpenDialogForm;btnOpen', () => {
      f.components.get(stub.id).setValue(f.components.get(file.id).getValue());
      dialog.remove();
    });
  });
  const result = await run(f, {action:'settings', settings:{response_stub:'/fixtures/response.xml'}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.state.response_stub, '/fixtures/response.xml');
});
