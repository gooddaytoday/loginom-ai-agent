import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const prefix = 'MF;TF-1';
const graphTid = prefix + ';Graph;';
const wizardTid = prefix + ';WizrdMCF';
const address = 'replacement.example.test:9440:demo';
const otherAddress = 'unexpected.example.test:9440:demo';
const provider = 'bg-vendor-icon-clickhousedbconnection';

function fixture({ configured = false, freeInput, importStatus, changeNeighbor = false,
  cardAddress = address, reportedAddress = cardAddress, useReferenceEngine = false } = {}) {
  const f = createStudioFixture();
  const { addElement, document, controller, workflow, globals, page } = f;
  const model = controller.FController;
  const root = addElement(document.body, 'div', { tid: prefix + ';ModelForm' });
  const canvas = addElement(root, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const nodes = [], links = [], drawings = new Map(), clicks = new Map(), journal = [];
  let tick = Date.now(), chosen, from, to, opens = 0, dragStarts = 0;
  Object.assign(globals, { innerWidth: 1280, innerHeight: 800, Date: { now: () => tick } });
  page.waitForTimeout = async ms => { tick += Math.max(100, ms); };
  const graph = {
    container: canvas,
    view: { getState: cell => ({ shape: { node: drawings.get(cell) } }) },
    getSelectionCells: () => [chosen?.FCell],
  };
  model.FView.el.dom = root;
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: nodes }, FLinks: { FCollection: links } };
  function node(id, label, icon, ports) {
    const FCell = { geometry: { x: 100 + nodes.length * 120, y: 120 } };
    const native = { FGuid: id, FCell, FIconCls: icon, FPorts: [{ FCollection: [] }] };
    const drawing = addElement(canvas, 'g', { tid: graphTid + label });
    const body = addElement(drawing, 'rect');
    body.rect = drawing.rect = { ...FCell.geometry, width: 90, height: 45 };
    drawings.set(FCell, drawing);
    for (const [index, port] of ports.entries()) {
      const cell = { id: id + ';' + port, parent: FCell, edges: [] };
      const portDrawing = addElement(canvas, 'g', { tid: graphTid + label + ';' + port });
      portDrawing.rect = { x: body.rect.x + index * 15, y: 230, width: 10, height: 10 };
      drawings.set(cell, portDrawing);
      native.FPorts[0].FCollection.push({ FCell: cell, parent: native });
    }
    nodes.push(native);
    return native;
  }
  const port = (node, i = 0) => node.FPorts[0].FCollection[i];
  const old = node('old-ref', '↶A', provider, ['Output_Connection-0']);
  const replacement = node('new-ref', '↶B', provider, ['Output_Connection-0']);
  const source = cardAddress === null ? null : { ConnectionPath: Promise.resolve(cardAddress) };
  if (useReferenceEngine) {
    const component = { Engine: { ReferencedNode: Promise.resolve(source) } };
    const type = Symbol('IBGReferenceNodeComponent');
    globals.bg.IBGReferenceNodeComponent = type;
    globals.safeCast = (value, target) => value === component && target === type ? component : null;
    replacement.GetData = async () => ({ Component: component });
  } else {
    replacement.GetData = async () => ({ SourceNode: Promise.resolve(source) });
  }
  const importing = node('import', 'Import', 'bg-vendor-icon-dbimport', ['Input_Connection-0', 'Output_Data-0']);
  const exporting = node('export', 'Export', 'bg-vendor-icon-dbexport', ['Input_Connection-0', 'Input_Data-1']);
  addElement(drawings.get(port(old).FCell), 'image', { attrs: { href: 'output_model_error.svg' } });
  addElement(drawings.get(port(replacement).FCell), 'image', { attrs: { href: 'output_connection_inactive.svg' } });
  for (const ref of [old, replacement]) {
    const tid = drawings.get(ref.FCell).getAttribute('data-tid');
    addElement(canvas, 'g', { tid: tid + ';ReferenceInfo' });
  }
  function link(id, source, target) {
    const FCell = { source: source.FCell, target: target.FCell };
    const endpoint = p => drawings.get(p.FCell).getAttribute('data-tid').slice(graphTid.length).replace(/;([^;]+)$/, '|$1');
    drawings.set(FCell, addElement(canvas, 'g', { tid: graphTid + endpoint(source) + '|' + endpoint(target) }));
    const edge = { FGuid: id, FCell, FSourcePort: source, FTargetPort: target };
    links.push(edge);
    for (const p of [source, target]) p.FCell.edges.push(FCell);
    return edge;
  }
  if (freeInput !== 'import') link('old-import', port(configured ? replacement : old), port(importing));
  if (freeInput !== 'export') link('old-export', port(old), port(exporting));
  link('data', port(importing, 1), port(exporting, 1));
  let sql = '', savedSql = '', savedMode = 'table', silent = false;
  const menu = addElement(document.body, 'div', { className: 'x-menu', ext: {} });
  menu.style.display = 'none';
  model.FNodeContextMenu = globals.Ext.getCmp(menu.id);
  const control = (parent, tid, click, ext = {}, text = '') => {
    const el = addElement(parent, 'button', { tid, ext, text });
    clicks.set(el, click);
    return el;
  };
  control(menu, 'mn;mniSetupNode', () => {
    opens++;
    menu.style.display = root.style.display = 'none';
    const owner = { ParentNode: workflow, FGuid: chosen.FGuid, FModelNode: {} };
    controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), { ParentNode: owner });
    const wizard = f.addWizard(wizardTid);
    controller.FController = { FModelNode: owner.FModelNode, FView: { el: { dom: wizard } } };
    const isExport = chosen === exporting;
    const stepTid = wizardTid + ';' + (isExport ? 'DBExportParamsWizard' : 'DBImportWizard');
    const step = addElement(wizard, 'div', { tid: stepTid });
    if (isExport) {
      step.style.display = 'none';
      const first = addElement(wizard, 'div', { tid: wizardTid + ';TuneDataSourceInputPortWizard' });
      control(wizard, wizardTid + ';btnNext', () => { first.remove(); step.style.display = 'block'; });
    }
    const incoming = links.find(edge => edge.FTargetPort === port(chosen));
    const repaired = incoming?.FSourcePort.parent === replacement;
    const loadedAt = tick + 80;
    addElement(step, 'div', { tid: stepTid + ';edtConnection', ext: {
      readOnly: true, getValue: () => tick < loadedAt ? '' : repaired ? reportedAddress : 'Нет подключения',
    } });
    const activate = control(step, stepTid + ';btnConnect', () => assert.fail('Unexpected database activation'));
    Object.defineProperty(globals.Ext.getCmp(activate.id), 'disabled', { get: () => tick < loadedAt || !repaired });
    if (isExport) {
      for (let i = 0; i < 6; i++) {
        const name = i === 0 ? 'radiofield' : 'radiofield-' + i;
        addElement(step, 'div', { tid: stepTid + ';rbgExportType;' + name, ext: {
          getValue: () => i === 0, disabled: i === 5,
        } });
      }
      for (const [name, value, disabled] of [['MaxParamSets', 1000, false], ['RecordCountForCommit', 0, true]]) {
        addElement(step, 'div', { tid: stepTid + ';ped' + name + ';ValueControl', ext: {
          getValue: () => value, disabled,
        } });
      }
      addElement(step, 'div', { tid: stepTid + ';pedTableName;ValueControl', ext: {} });
      addElement(step, 'button', { tid: stepTid + ';btnCreateTable', ext: { disabled: true } });
    }
    const restore = () => {
      wizard.remove();
      root.style.display = 'block';
      controller.Node.data.node = workflow;
      controller.FController = model;
    };
    if (!isExport) {
      let mode = savedMode, draftSilent = silent;
      sql = savedSql;
      const editorRoot = addElement(step, 'div', { tid: stepTid + ';cmpQueryCM' });
      editorRoot.style.display = mode === 'sql' ? 'block' : 'none';
      const editor = addElement(editorRoot, 'div', { className: 'CodeMirror', ext: {} });
      editor.CodeMirror = { getValue: () => sql, hasFocus: () => true };
      const modeControl = (name, value) => {
        addElement(step, 'div', { tid: stepTid + ';' + name, ext: { getValue: () => mode === value } });
        control(step, stepTid + ';' + name + ';DisplayEl', () => {
          mode = value;
          editorRoot.style.display = mode === 'sql' ? 'block' : 'none';
          tableEditor.style.display = mode === 'table' ? 'block' : 'none';
        });
      };
      modeControl('rbSQL', 'sql');
      modeControl('rbTable', 'table');
      control(step, stepTid + ';btnPreview', () => assert.fail('Unexpected SQL preview'), { disabled: true });
      const tableEditor = addElement(step, 'div', { tid: stepTid + ';cntDBObjects' });
      tableEditor.style.display = mode === 'table' ? 'block' : 'none';
      addElement(tableEditor, 'span', { tid: stepTid + ';lblNoDBConnection', text: 'Нет подключения к базе данных' });
      addElement(tableEditor, 'div', { tid: stepTid + ';pedTableName;ValueControl', ext: {
        getValue: () => '', getStore: () => ({ getCount: () => 0, getRange: () => [] }),
      } });
      for (const name of ['txtTablesFilterField', 'txtFieldsFilterField']) {
        const input = addElement(tableEditor, 'input', { tid: stepTid + ';' + name + ';InputEl' });
        input.value = '';
        addElement(tableEditor, 'div', { tid: stepTid + ';' + name, ext: {
          getValue: () => input.value, inputEl: { dom: input },
        } });
      }
      const silentTid = stepTid + ';pedSilentActivation;ValueControl';
      addElement(step, 'div', { tid: silentTid, ext: { getValue: () => draftSilent } });
      control(step, silentTid + ';DisplayEl', () => { draftSilent = !draftSilent; });
      const columns = addElement(wizard, 'div', { tid: wizardTid + ';ColumnsMappingEngineOutputPortWizard' });
      const description = addElement(wizard, 'div', { tid: wizardTid + ';DoneWizard' });
      columns.style.display = description.style.display = 'none';
      control(wizard, wizardTid + ';btnNext', () => {
        if (step.checkVisibility()) {
          step.style.display = 'none';
          columns.style.display = 'block';
        } else {
          columns.style.display = 'none';
          description.style.display = 'block';
        }
      });
      control(wizard, wizardTid + ';btnDone', () => {
        assert.ok(description.checkVisibility());
        savedMode = mode;
        savedSql = sql;
        silent = draftSilent;
        restore();
      });
      clicks.set(editor, () => {});
    }
    control(wizard, wizardTid + ';btnClose', () => {
      const dialog = addElement(document.body, 'div', { className: 'x-window x-message-box' });
      addElement(dialog, 'div', { tid: 'msgbox;cnt;cnt;cmp', text: 'Вы действительно хотите закрыть мастер настройки?' });
      control(dialog, 'msgbox;tlb;yes', () => {
        dialog.remove();
        restore();
      }, {}, 'Да');
    });
  });
  page.locator = selector => ({
    async fill(value) { document.querySelectorAll(selector)[0].value = value; },
    async click({ trial } = {}) {
      const [element] = document.querySelectorAll(selector);
      assert.ok(clicks.has(element), selector);
      if (!trial) await clicks.get(element)();
    },
  });
  page.keyboard = {
    async press(key) { assert.equal(key, 'Control+A'); },
    async insertText(text) { sql = text; },
  };
  const previousClick = async (x, y, { button }) => {
    assert.equal(button, 'right');
    chosen = nodes.find(n => drawings.get(n.FCell).contains(document.elementFromPoint(x, y)));
    assert.ok(chosen);
    menu.style.display = 'block';
  };
  if (importStatus !== undefined) {
    page.evaluate = async (_, { mode }) => {
      if (mode === 'ready') return importStatus === 'inactive'
        ? { failure: { code: 'SCENARIO_PORT_INACTIVE', reason: 'output_inactive' } } : { x: 900, y: 600 };
      if (mode === 'port') return { x: 900, y: 600 };
      if (mode === 'owned_menu') return false;
      if (mode === 'read') return {
        port: 1, port_kind: 'variables', sample_complete: true, variable_count: 2,
        variables: [
          { name: 'ErrCode', cell: { type: 'integer', value: '1' } },
          { name: 'ErrMsg', cell: { type: 'string', value: 'Connection refused. Synthetic trace' } },
        ],
      };
      return true;
    };
  }
  page.mouse = {
    async click(x, y, options) {
      if (importStatus !== undefined && x === 900 && y === 600) return;
      return previousClick(x, y, options);
    },
    async move(x, y) {
      const hit = document.elementFromPoint(x, y);
      const cell = [...drawings].find(([, el]) => el.contains(hit) && el.getAttribute('data-tid')?.includes('_Connection-'))?.[0];
      if (!graph.isMouseDown) from = cell;
      else {
        to = cell;
        graph.connectionHandler = { first: {}, previous: { cell: from }, marker: { validState: { cell: to } } };
      }
    },
    async down() { graph.isMouseDown = true; dragStarts++; },
    async up() {
      graph.isMouseDown = false;
      graph.connectionHandler = null;
      if (from === to || !to) return;
      const target = nodes.flatMap(node => node.FPorts[0].FCollection).find(port => port.FCell === to);
      const incoming = links.find(edge => edge.FTargetPort === target);
      assert.equal(Boolean(incoming), freeInput !== target.parent.FGuid);
      if (incoming) {
        const [removed] = links.splice(links.indexOf(incoming), 1);
        drawings.get(removed.FCell).remove();
        for (const p of [removed.FSourcePort, removed.FTargetPort]) {
          p.FCell.edges.splice(p.FCell.edges.indexOf(removed.FCell), 1);
        }
      }
      link('repaired-' + target.parent.FGuid, port(replacement), target);
      journal.push(target.parent.FGuid);
      if (changeNeighbor) links.splice(links.findIndex(edge => edge.FGuid === 'data'), 1);
    },
  };
  page.evaluateHandle = async expression => {
    if (typeof expression === 'function') return { dispose: async () => {} };
    const fn = runInNewContext(expression, globals);
    return { evaluate: async (cb, arg) => structuredClone(await cb(fn, arg)), dispose: async () => {} };
  };
  async function run(action, args) {
    const op = findStudioOp('dock_connection_clickhouse');
    const prepared = op.prepare({
      operation_id: 'ch-consumer', document_id: 'doc-1', workflow_id: 'wf-1', action, ...args,
    }, f.workspaceContext);
    const code = op.browserCode({ ...prepared.browserTask, operationId: 'ch-consumer', deadline: tick + 15000 });
    const result = structuredClone(await runInNewContext(code, { page, Date: globals.Date }));
    if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output, 'output');
    op.validateReceipt(prepared, result);
    return result;
  }
  return { run, links, journal, opened: () => opens, dragStarts: () => dragStarts,
    persisted: () => ({ sql: savedSql, mode: savedMode, silent }) };
}

test('replaces each occupied ClickHouse input separately and verifies the loaded address without activation', async () => {
  const f = fixture({ useReferenceEngine: true });
  for (const [target, neighbor] of [['export', 'import'], ['import', 'export']]) {
    const intact = f.links.filter(edge => edge.FTargetPort.parent.FGuid === neighbor || edge.FGuid === 'data');
    const result = await f.run('replace_consumer_link', {
      target_node_id: target, old_reference_node_id: 'old-ref', reference_node_id: 'new-ref', expected_address: address,
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.consumer, {
      kind: target, target_node_id: target, reference_node_id: 'new-ref', old_reference_node_id: 'old-ref',
      connection_state: 'configured', connect_enabled: true, address_verified: true, neighbors_preserved: true,
    });
    assert.equal(result.output.package_saved, false);
    assert.ok(intact.every(edge => f.links.includes(edge)));
  }
  assert.deepEqual(f.journal, ['export', 'import']);
  assert.equal(f.opened(), 4);
});

test('inspects export modes and disabled commit controls without connecting', async () => {
  const f = fixture();
  const result = await f.run('inspect_consumer', { target_node_id: 'export', reference_node_id: 'old-ref' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer.export_options, {
    modes_enabled: [true, true, true, true, true, false], mode: 0,
    batch_size: 1000, batch_editable: true, commit_interval: 0, commit_editable: false,
    choose_table_enabled: true, create_table_enabled: false, data_linked: true,
  });
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.journal, []);
});

test('sets and reopens offline import SQL and the ignore-errors flag without running the query', async () => {
  const f = fixture({ configured: true });
  const result = await f.run('configure_import', {
    target_node_id: 'import', reference_node_id: 'new-ref', expected_address: address, sql: 'SELECT 1', ignore_errors: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer.import_options, {
    mode: 'sql', mode_enabled: { sql: true, table: true }, preview_enabled: false,
    ignore_errors: true, ignore_errors_editable: true, query_verified: true,
  });
  assert.equal(JSON.stringify(result).includes('SELECT 1'), false);
  assert.deepEqual(f.persisted(), { sql: 'SELECT 1', mode: 'sql', silent: true });
  assert.deepEqual(f.journal, []);
  assert.equal(f.opened(), 2);
});

test('probes unloaded import table filters and discards the table-mode draft', async () => {
  const f = fixture({ configured: true });
  const ids = { target_node_id: 'import', reference_node_id: 'new-ref', expected_address: address };
  assert.equal((await f.run('configure_import', { ...ids, sql: 'SELECT 1' })).status, 'SUCCEEDED');
  const result = await f.run('inspect_consumer', { ...ids, table_filters: { tables: 'probe', fields: 'column' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer.table_options, {
    table_selected: false, table_enabled: true, table_count: 0, object_count: 0, no_connection: true,
    tables_filter_enabled: true, fields_filter_enabled: true, filters_verified: true,
  });
  assert.equal(result.output.consumer.import_options.mode, 'sql');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.persisted(), { sql: 'SELECT 1', mode: 'sql', silent: false });
});

test('distinguishes an inactive status output from an ignored connection failure without returning ErrMsg', async () => {
  const ids = { target_node_id: 'import', reference_node_id: 'new-ref' };
  const inactive = await fixture({ configured: true, importStatus: 'inactive' }).run('read_import_status', ids);
  assert.equal(inactive.status, 'SUCCEEDED', JSON.stringify(inactive));
  assert.deepEqual(inactive.output.import_status, { state: 'inactive' });
  const failure = await fixture({ configured: true, importStatus: 'failure' }).run('read_import_status', ids);
  assert.equal(failure.status, 'SUCCEEDED', JSON.stringify(failure));
  assert.deepEqual(failure.output.import_status, { state: 'available', error_code: 1, error_category: 'connection_refused' });
  assert.equal(JSON.stringify(failure).includes('Synthetic trace'), false);
  assert.equal(failure.effect_possible, false);
});

test('refuses a stale old source before opening or modifying the consumer', async () => {
  const f = fixture();
  const result = await f.run('replace_consumer_link', {
    target_node_id: 'import', old_reference_node_id: 'other-ref', reference_node_id: 'new-ref', expected_address: address,
  });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'CLICKHOUSE_CONSUMER_LINK_MISMATCH');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.journal, []);
  assert.equal(f.opened(), 0);
});

test('refuses an occupied or free ClickHouse input before dragging if the replacement address is different or unavailable', async () => {
  for (const target of ['import', 'export']) {
    for (const free of [false, true]) {
      for (const cardAddress of [otherAddress, null]) {
        const f = fixture({ cardAddress, freeInput: free ? target : undefined });
        const edges = [...f.links];
        const result = await f.run('replace_consumer_link', {
          target_node_id: target, reference_node_id: 'new-ref', expected_address: address,
          ...(!free && { old_reference_node_id: 'old-ref' }),
        });
        assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
        assert.equal(result.effect_possible, false);
        assert.equal(result.cleanup_complete, true);
        assert.equal(f.dragStarts(), 0);
        assert.deepEqual(f.journal, []);
        assert.deepEqual(f.links, edges);
        const receipt = JSON.stringify(result);
        assert.ok(!receipt.includes(address) && !receipt.includes(otherAddress));
      }
    }
  }
});

test('withholds success after the drop if another edge changes or the loaded address differs from the verified card', async () => {
  for (const options of [{ changeNeighbor: true }, { reportedAddress: otherAddress }]) {
    const f = fixture(options);
    const result = await f.run('replace_consumer_link', {
      target_node_id: 'import', old_reference_node_id: 'old-ref', reference_node_id: 'new-ref', expected_address: address,
    });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(result.output, {});
    assert.deepEqual(f.journal, ['import']);
  }
});

test('links free ClickHouse inputs and requires the old source on an occupied input', async () => {
  for (const target of ['import', 'export']) {
    const free = fixture({ freeInput: target });
    const edges = [...free.links];
    const result = await free.run('replace_consumer_link', {
      target_node_id: target, reference_node_id: 'new-ref', expected_address: address,
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(Object.hasOwn(result.output.consumer, 'old_reference_node_id'), false);
    assert.equal(result.output.consumer.address_verified, true);
    assert.deepEqual(free.journal, [target]);
    assert.ok(edges.every(edge => free.links.includes(edge)));
  }
  const request = { target_node_id: 'import', reference_node_id: 'new-ref', expected_address: address };
  const occupied = fixture();
  const refused = await occupied.run('replace_consumer_link', request);
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.deepEqual(occupied.journal, []);
});
