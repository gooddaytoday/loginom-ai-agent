import {validateActionParameters} from '../action-catalog.mjs';
import {inspectorPanel, inspectorRecords} from './canvas-nodes-inspector.mjs';
import {soapWizard} from './soap-request-browser.mjs';
import {
  makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';

const key = 'soap.request';
const id = STUDIO_ID_SCHEMA;
const shape = studioObjectSchema;
const text = {type:'string', maxLength:240};
const name = {...text, minLength:1};
const path = {type:'string', minLength:1, maxLength:1024};
const bool = {type:'boolean'};
const count = {type:'integer', minimum:0};
const variable = shape({variable:name});
const byVariable = value => ({oneOf:[value, variable]});
const pages = [
  'TuneDataSourceInputPortWizard', 'TuneVariablesMappingWizard', 'RequestMethodWizard',
  'WSDLRequestWizard', 'OperationOutputWizard', 'OperationFaultsWizard',
  'WSDLCustomHeadersWizard', 'AdditionalParamsWizard', 'DoneWizard',
];
const portIndex = {type:'integer', minimum:0, maximum:2, description:'Port index: 0=response, 1=faults, 2=extra.'};
const timeZoneMode = {type:'integer', minimum:0, maximum:2, description:'0, 1, or 2 (request_time_zone).'};
const identity = {document_id:id, workflow_id:id, node_id:id};
const headerName = {type:'string', pattern:"^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$"};
const settings = shape({
  request_id_field:{oneOf:[name, {const:null}]}, composite_names:bool, composite_labels:bool,
  label_separator:{enum:['.', '|', ' ', '-', '_']}, repeat_unique:bool, strict_validation:bool,
  time_zone:name, error_descriptions:bool, raw_output:bool,
  timeout:byVariable({type:'integer', minimum:-1, maximum:2073600}),
  dump_request:{oneOf:[{const:false}, shape({folder:path, consent:{const:true}})]},
  response_stub:{oneOf:[{const:false}, path]},
}, []);
const headerValue = byVariable({type:'string', maxLength:4096, pattern:'^[^\\r\\n]*$'});
const actions = {
  inspect:{}, output:{port_index:portIndex}, open:{}, read:{},
  next:{allow_warning:bool}, back:{}, apply:{}, cancel:{}, keep_editing:{},
  connect:{}, expand:{target:path}, operation:{target:path},
  link:{target:path, column:{oneOf:[name, {const:null}]}},
  auto_link:{overwrite:{const:true}}, clear_links:{confirm:{const:true}},
  request_time_zone:{value:byVariable(timeZoneMode)},
  check:{target:path, checked:bool},
  filter:{field:{enum:['text', 'description']}, value:text},
  header_add:{header:headerName, value:headerValue},
  header_edit:{header:headerName, rename:headerName, value:headerValue},
  header_delete:{header:headerName},
  settings:{settings}, description:{description:shape({
    automatic_title:bool, display_name:name, log_rows:bool, markdown:{type:'string', maxLength:4000},
  }, [])},
};
const optional = {next:['allow_warning'], header_edit:['rename', 'value']};
const input = {
  port_index:portIndex, allow_warning:bool, target:path, column:actions.link.column, overwrite:{const:true},
  confirm:{const:true}, value:{oneOf:[headerValue.oneOf[0], timeZoneMode, variable]},
  checked:bool, field:actions.filter.field, header:headerName, rename:headerName,
  settings, description:actions.description.description,
};
const output = {
  ...identity, package_saved:{const:false}, save_count:{const:0}, save_as_count:{const:0},
  page:{enum:['graph', ...pages]},
  warning:{enum:[null, 'SOAP_WIZARD_WARNING', 'SOAP_CONTINUE_ANYWAY', 'SOAP_XML_3004']},
  state:{type:'object', additionalProperties:true},
};

export const soapRequestOp = {
  tool:{
    name:'dock_soap_request',
    description:'Inspect a SOAP Request node and its three ports, or edit the prepared Studio 7.4.2 wizard one page at a time. '
      + 'Use action inspect, output, open, read, next, back, apply, cancel, keep_editing, connect, expand, operation, link, '
      + 'auto_link, clear_links, request_time_zone, check, filter, header_add, header_edit, header_delete, settings or description. '
      + 'Before inspect, select the SOAP node and open its property inspector with dock_canvas_nodes_view action show_inspector. '
      + 'Before output, open Quick Preview for the requested port and keep it open. Use a port with status active (never inactive or unknown). '
      + 'See references/studio/soap-request.md for page requirements, exact targets and explicit consents.',
    inputSchema:shape({operation_id:id, ...identity, action:{enum:Object.keys(actions)}, ...input},
      ['operation_id', ...Object.keys(identity), 'action']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false},
  },
  action:{action_key:key, revision:'1', capability:key, timeout_ms:30_000, output_schema:shape(output)},
  enabled:({userProfile}) => Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:'SOAP_REQUEST_UNCONFIRMED',
  inspectInstruction:'Проверьте исходную операцию и текущую страницу SOAP-мастера перед новым действием.',
  prepare(request, context) {
    const {operation_id, action, document_id, workflow_id, node_id, ...args} = request;
    const required = Object.keys(actions[action] ?? {}).filter(field => !optional[action]?.includes(field));
    if (!Object.hasOwn(actions, action) || (action === 'header_edit' && !args.rename && args.value === undefined)) {
      throw Error('SOAP_REQUEST_ARGUMENTS: supply the fields for the selected action');
    }
    validateActionParameters(shape(actions[action], required), args, 'SOAP action');
    const folder = args.settings?.dump_request?.folder;
    if (folder !== undefined && (!folder.replace(/[\\/\s]/g, '') || folder.split(/[\\/]/).some(part => /^\.{1,2}$/.test(part.trim())))) {
      throw Error('SOAP_DUMP_FOLDER_REQUIRED: supply an explicit non-root folder');
    }
    if (typeof args.settings?.response_stub === 'string' &&
      (!/^\/[^\\:%*?]+\.xml$/i.test(args.settings.response_stub)
        || args.settings.response_stub.split('/').slice(1).some(part => !part.trim() || /^\.{1,2}$/.test(part.trim())))) {
      throw Error('SOAP_STUB_PATH: supply an absolute Studio storage path to one XML file');
    }
    for (const field of ['settings', 'description']) {
      if (args[field] && !Object.keys(args[field]).length) throw Error('SOAP_REQUEST_ARGUMENTS: supply at least one setting');
    }
    const writable = !['inspect', 'output', 'read'].includes(action);
    return prepareStudioScenario(request, context, {writable, extraTask:{key, pages, writable}});
  },
  browserCode:task => makeStudioBrowserCode(runSoapRequest, task, soapWizard, soapGraph, inspectorPanel, inspectorRecords, makeStudioReceipt),
  redactForLog(record) {
    const parameters = record.parameters;
    return ['header_add', 'header_edit'].includes(parameters?.action) && Object.hasOwn(parameters, 'value')
      ? {...record, parameters:{...parameters, value:'[REDACTED]'}} : record;
  },
  validateReceipt({parameters}, {status, output}) {
    if (status === 'SUCCEEDED' && (Object.keys(identity).some(field => parameters[field] !== output[field])
      || output.package_saved !== false || output.save_count !== 0 || output.save_as_count !== 0)) {
      throw Error('SOAP_REQUEST_UNCONFIRMED');
    }
  },
};

async function runSoapRequest(page, task, runtime, poll, _evaluate, wizard, graph, inspectorPanel, inspectorRecords, receipt) {
  const q = task.parameters;
  const {document_id, workflow_id, node_id, action} = q;
  let effect = false;
  let stage = 'entry';
  const inspect = async (step, arg) => {
    stage = step;
    const input = JSON.stringify({task, step, arg});
    const result = await page.evaluate(`(${wizard})((${runtime})(${JSON.stringify(task)}),${input},${graph},${inspectorPanel},${inspectorRecords})`);
    if (result?.failure) throw result;
    return result;
  };
  const wait = (step, predicate, arg) => poll(page, task.deadline, async () => {
    const result = await inspect(step, arg);
    return result && predicate(result) ? result : null;
  }, {label:step});
  const click = async (step, arg) => {
    const point = await inspect(step, arg);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) throw {failure:'SOAP_CONTROL_UNAVAILABLE'};
    effect = true;
    await page.mouse.click(point.x, point.y, point.clickCount ? {clickCount:point.clickCount} : {});
  };
  const edit = async (step, arg, commit) => {
    let check = await inspect(step, {...arg, commit:false});
    if (check?.switch) {
      effect = true;
      await page.mouse.click(check.switch.x, check.switch.y);
      check = await wait(step, result => !result.switch, {...arg, commit:false});
    }
    if (check?.same) return;
    if (!check) throw {failure:'SOAP_CONTROL_UNAVAILABLE'};
    effect = true;
    await inspect(step, {...arg, commit:true});
    if (commit) await page.keyboard.press(commit);
    await wait(step, result => result.same, {...arg, commit:false});
  };
  const observed = async () => inspect('read');
  const finish = output => receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:effect, output:{
    document_id, workflow_id, node_id, save_count:0, save_as_count:0,
    page:output.page, warning:output.warning, state:output.state,
  }});

  try {
    let before = await observed();
    if (['inspect', 'output', 'read'].includes(action)) {
      if (action !== 'read' && before.page !== 'graph') {
        throw {failure:action === 'inspect' ? 'SOAP_INSPECTOR_REQUIRED' : 'SOAP_OUTPUT_PREVIEW_REQUIRED'};
      }
      return finish(before);
    }
    if (action === 'open') {
      await click('open');
      return finish(await wait('read', result => result.page !== 'graph'));
    }
    const current = before.page;
    if (current === 'graph') throw {failure:'SOAP_PAGE_UNAVAILABLE'};
    const arg = {page:current};
    if (action === 'next' || action === 'back') {
      const expected = task.pages.indexOf(current);
      if (expected < 0 || current === (action === 'next' ? 'DoneWizard' : task.pages[0])) {
        throw {failure:'SOAP_PAGE_UNAVAILABLE'};
      }
      await click('navigate', arg);
      return finish(await wait('read', result => {
        if (action === 'next' && result.warning === 'SOAP_XML_3004') throw {failure:result.warning};
        if (result.page === current && result.warning === 'SOAP_CONTINUE_ANYWAY'
          && before.warning !== result.warning && action === 'next') return true;
        const index = task.pages.indexOf(result.page);
        return index >= 0 && Math.sign(index - expected) === (action === 'next' ? 1 : -1);
      }));
    }
    if (action === 'apply') {
      await click('done', arg);
      return finish(await wait('read', result => result.page === 'graph'));
    }
    if (action === 'cancel' || action === 'keep_editing') {
      if (!before.close_confirmation) await click('close', arg);
      if (action === 'cancel') {
        before = await wait('read', result => result.close_confirmation || result.page === 'graph');
        if (before.page === 'graph') return finish(before);
      } else {
        await wait('read', result => result.close_confirmation);
      }
      await click('close_confirm', arg);
      return finish(await wait('read', result =>
        action === 'cancel' ? result.page === 'graph' : result.page === current && !result.close_confirmation));
    }

    if (['connect', 'expand', 'operation', 'check'].includes(action)) {
      if (await inspect('target_verified', arg)) return finish(before);
      await click('target', arg);
      await wait('target_verified', Boolean, arg);
    } else if (action === 'auto_link' || action === 'clear_links') {
      if (!await inspect('links_snapshot', arg)) throw {failure:'SOAP_LINKS_UNAVAILABLE'};
      await click('links_button', arg);
      let previousSignature;
      const autoLinkSettled = async () => {
        const snapshot = await inspect('links_snapshot', arg);
        // Two ready samples let a delayed confirmation or busy state appear.
        const settled = snapshot && snapshot.signature === previousSignature;
        previousSignature = snapshot?.signature;
        return settled;
      };
      const confirm = await poll(page, task.deadline, async () => {
        if (await inspect('links_confirm', arg)) return 'confirm';
        return action === 'auto_link' && await autoLinkSettled();
      }, {label:'SOAP links'});
      if (confirm === 'confirm') {
        await click('links_confirm', arg);
        if (action === 'clear_links') await wait('links_snapshot', current => current.linked === 0, arg);
        else {
          previousSignature = undefined;
          await poll(page, task.deadline, autoLinkSettled, {label:'SOAP links'});
        }
      }
    } else if (action === 'link') {
      if (await inspect('link_verified', arg)) return finish(before);
      await click('link_cell', arg);
      // The grid commits its ComboBox editor on Enter and may immediately discard it.
      if (!await inspect('link_editor', arg)) throw {failure:'SOAP_LINK_EDITOR'};
      await inspect('link_editor', {...arg, commit:true});
      await page.keyboard.press('Enter');
      await wait('link_verified', Boolean, arg);
    } else if (action.startsWith('header_')) {
      let header = q.header;
      if (action === 'header_add') {
        const names = new Set(before.state.headers.map(row => row.name));
        await click('header_add', arg);
        const snapshot = await wait('read', result => result.page === current &&
          result.state.headers.length === names.size + 1);
        const added = snapshot.state.headers.filter(row => !names.has(row.name));
        if (added.length !== 1) throw {failure:'SOAP_HEADER_ROW'};
        header = added[0].name;
      }
      if (action === 'header_delete') {
        await click('header_delete', {...arg, header});
        await wait('read', result => result.page === current &&
          !result.state.headers.some(row => row.name === header));
      } else {
        const rename = action === 'header_add' ? q.header : q.rename;
        if (rename !== undefined && rename !== header) {
          await edit('header_name', {...arg, header, value:rename}, 'Tab');
          header = rename;
        }
        if (q.value !== undefined) await edit('header_value', {...arg, header, value:q.value}, 'Tab');
      }
    } else if (action === 'settings') {
      const {time_zone, request_id_field, dump_request, response_stub, ...fields} = q.settings;
      // Refuse the known Linux control before making any other edit in the batch.
      if (time_zone !== undefined) await inspect('field', {...arg, field:'time_zone', value:time_zone});
      if (request_id_field !== undefined) {
        await edit('field', {...arg, field:request_id_field === null ? 'simple' : 'complex', value:true});
        if (request_id_field !== null) await edit('field', {...arg, field:'id_field', value:request_id_field});
      }
      for (const [field, value] of Object.entries(fields)) await edit('field', {...arg, field, value});
      if (time_zone !== undefined) await edit('field', {...arg, field:'time_zone', value:time_zone});
      if (dump_request !== undefined) {
        if (dump_request === false) await edit('field', {...arg, field:'dump', value:false});
        else {
          await edit('field', {...arg, field:'dump', value:true});
          await edit('field', {...arg, field:'dump_folder', value:dump_request.folder});
        }
      }
      if (response_stub !== undefined) {
        await edit('field', {...arg, field:'use_stub', value:response_stub !== false});
        if (response_stub !== false) {
          await click('stub_picker', arg);
          await wait('stub_dialog', Boolean, arg);
          await edit('stub_file', {...arg, value:response_stub});
          await click('stub_open', arg);
          await wait('stub_verified', Boolean, {...arg, value:response_stub});
        }
      }
    } else if (action === 'description') {
      const order = ['automatic_title', 'display_name', 'log_rows', 'markdown'];
      for (const field of order) {
        if (Object.hasOwn(q.description, field)) await edit('field', {...arg, field, value:q.description[field]});
      }
    } else if (action === 'filter') {
      await edit('field', {...arg, field:q.field + '_filter', value:q.value});
    } else if (action === 'request_time_zone') {
      await edit('field', {...arg, field:'request_time_zone', value:q.value});
    }
    return finish(await wait('read', result => result.page === current, arg));
  } catch (error) {
    const code = error?.failure ?? (effect ? 'SOAP_REQUEST_UNCONFIRMED' : 'SOAP_REQUEST_PREFLIGHT');
    const messages = {
      SOAP_INSPECTOR_REQUIRED:'Выберите узел SOAP-запрос и откройте инспектор свойств действием show_inspector.',
      SOAP_OUTPUT_PREVIEW_REQUIRED:'Откройте быстрый просмотр запрошенного активного выхода узла SOAP-запрос.',
      SOAP_XML_3004:'libxml2 3004 при построении схемы SOAP 1.2. Выберите совместимое связывание SOAP 1.1.',
      SOAP_CONTINUE_ANYWAY:'Studio предлагает «Всё равно далее». Для перехода требуется явное allow_warning.',
      SOAP_TIME_ZONE_EMPTY:'Список временных зон ответа пуст (forceSelection в Studio 7.4.2 на Linux).',
      SOAP_DUMP_FOLDER_REQUIRED:'Для записи XML запроса укажите непустую папку вне корня хранилища.',
    };
    return receipt(task, {
      actionKey:task.key, status:effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:effect,
      cleanupComplete:!effect, code, message:messages[code] ?? `SOAP Studio: ${code} (${stage})`,
    });
  }
}

function soapGraph(rt, {task, step}, session, inspectorPanel, inspectorRecords) {
  const {model, app, prefix, prep} = session;
  const {node_id, action, port_index} = task.parameters;
  const form = model?.FView?.el?.dom;
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const canvas = graph?.container;
  rt.need(model instanceof app.ModelForm && rt.visible(canvas) && form?.contains(canvas), 'SOAP graph');
  const node = rt.one((diagram.FNodes?.FCollection ?? []).filter(row => row.FGuid === node_id), 'SOAP node');
  rt.need(node?.data && node.FCell, 'SOAP node');
  const drawing = cell => graph.view?.getState?.(cell)?.shape?.node;
  const tid = drawing(node.FCell)?.getAttribute('data-tid') ?? diagram.TestIdentifier?.GetId?.(node.FCell);
  const control = name => rt.inside(form, prefix + ';ModelForm;' + name);
  const selection = graph.getSelectionCells();
  const selected = selection.length === 1 && selection[0] === node.FCell;
  const panel = selected || action === 'inspect' ? inspectorPanel(rt, {control, model}) : null;
  const inspected = selected && panel?.open ? inspectorRecords(panel, node) : null;
  const rows = inspected?.root.childNodes ?? [];
  const labels = new Set(rows.map(row => row.data?.text));
  const headers = 'Настройки пользовательских заголовков';
  const soapRows = (rows.length === 22 || rows.length === 23 && labels.has(headers))
    && labels.has('Сигнатура выбранной операции') && labels.has('Настройки отладки запроса')
    && labels.has('Общий тайм-аут (с)');
  // On return from a bound wizard, a generated title can replace the original canvas label.
  const soapNode = /;Graph;SOAP-запрос(?:$|[ :])/.test(tid ?? '') || soapRows;
  if (step === 'open') {
    rt.need(soapNode && selected && !node.FRunning && !node.FLocked && !graph.isMouseDown
      && !rt.classifyOverlays({prep}).hasBlockingOverlay, 'SOAP setup precondition');
    const setup = control('btnSetup');
    const point = rt.native(setup) && rt.hitPoint(setup);
    if (point) prep.soapRequestWizard = {nodeId:node_id};
    return point;
  }
  if (action !== 'inspect' && action !== 'output') {
    if (prep.soapRequestWizard?.root) delete prep.soapRequestWizard;
    return rt.classifyOverlays({prep}).hasBlockingOverlay ? null : {page:'graph', warning:null, state:{}};
  }
  if (action === 'inspect') {
    rt.need(!rt.classifyOverlays({prep}).hasBlockingOverlay, 'SOAP inspector overlay');
    if (!selected && panel?.open) rt.need(soapNode && panel.owner.FModelNode === node.data, 'SOAP node type');
    if (!rows.length) return {failure:'SOAP_INSPECTOR_REQUIRED'};
  }
  rt.need(soapNode, 'SOAP node type');
  const outputs = (node.FPorts?.flatMap(group => group.FCollection) ?? []).filter(port =>
    port.parent === node && port.FCell?.parent === node.FCell && port.FType === 1 && port.FSubType === 1);
  const ports = [0, 1, 2].map(index => {
    const suffix = ';Output_Data-' + index;
    const port = rt.one(outputs.filter(port => {
      const id = drawing(port.FCell)?.getAttribute('data-tid') ?? diagram.TestIdentifier?.GetId?.(port.FCell);
      return id ? id.endsWith(suffix) : port.FPortIndex === index;
    }), 'SOAP output');
    rt.need(port, 'SOAP output inventory');
    const element = drawing(port.FCell);
    const images = element?.querySelectorAll('image') ?? [];
    const source = [element, ...images].map(item =>
      item?.getAttribute('href') ?? item?.getAttribute('xlink:href') ?? '').join(' ');
    const status = /output_table_active\.svg/.test(source) ? 'active'
      : /output_table_inactive\.svg/.test(source) ? 'inactive' : 'unknown';
    return {port, output:{index, guid:port.FGuid, visible:rt.visible(element), status}};
  });
  const result = state => ({page:'graph', warning:null, state});
  if (action === 'inspect') {
    if (!soapRows) return {failure:'SOAP_INSPECTOR_REQUIRED'};
    return result({ports:ports.map(p => p.output), properties:rows.map(({data}) => ({
      name:data.text, value:data.text === headers ? '[REDACTED]'
        : data.DisplayValue == null ? null : String(data.DisplayValue).slice(0, 350),
    }))});
  }
  const manager = model.FPreviewManager;
  const preview = manager?.FPreviewForm;
  const root = preview?.FView?.el?.dom;
  const window = manager?.FPreviewWindow?.FView?.el?.dom;
  const {port, output} = ports[port_index];
  rt.need(!rt.classifyOverlays({prep, expectedModal:window}).hasBlockingOverlay, 'SOAP preview overlay');
  if (!manager?.FPreviewVisible || preview?.FCurrentPreviewNode !== node || preview.FCurrentPreviewPort !== port
    || !rt.visible(root) || output.status !== 'active') return {failure:'SOAP_OUTPUT_PREVIEW_REQUIRED'};
  const grid = rt.native(rt.one(rt.all('[data-tid]', root).filter(el => el.getAttribute('data-tid').endsWith(';grdDataTable'))));
  const columns = grid?.getColumnManager?.().getColumns().filter(column => column.dataIndex != null);
  const byIndex = (columns ?? []).map(column => ({data_index:String(column.dataIndex), label:String(column.text ?? '')}));
  rt.need(byIndex.length && new Set(byIndex.map(column => column.data_index)).size === byIndex.length, 'SOAP output columns');
  const dataset = rt.native(rt.one(rt.all('[data-tid]', root)
    .filter(el => el.getAttribute('data-tid').endsWith(';DataSetForm'))))?.Controller;
  const rowCount = dataset?.FDataTable?.FTotalRowCount;
  rt.need(dataset?.FModelNode === node.data && dataset.FDataSource && dataset.FDataTable?.FDataSource === dataset.FDataSource
    && Number.isSafeInteger(rowCount) && rowCount >= 0, 'SOAP row count');
  return result({port:output, row_count:rowCount,
    columns:Object.fromEntries(byIndex.map(column => [column.data_index, column.label]))});
}
