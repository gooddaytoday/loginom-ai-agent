import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readGroupingBrowser } from '../lib/grouping-context.mjs';
import { createNodeTargetBrowserAdapter } from '../lib/node-target-browser.mjs';
import { readNodeMapping, readMappingBrowser } from '../lib/node-mapping-context.mjs';
import { readOutputContext } from '../lib/node-output-context.mjs';
import { readSamplingBrowser } from '../lib/sampling-context.mjs';
import { makeRestConnectionCode } from '../lib/rest-connection.mjs';
import { makeRestRequestCode } from '../lib/rest-request.mjs';
import { makeWorkspacePrepareCode } from '../lib/workspace.mjs';
import { configureCrossTable } from '../lib/crosstable-procedure.mjs';

function makeGroupingDom(records) {
  const prefix = 'MF;TF-1';
  const base = prefix + ';WizrdMCF;GroupDataWizard;';
  const nodes = [];
  const components = {};
  const add = (tid, parent = null, cmp = {}) => {
    const e = {
      id: 'g' + nodes.length,
      tid,
      parent,
      getAttribute: (k) => (k === 'data-tid' ? tid : null),
      checkVisibility: () => true,
      contains(x) { return x === this || (!!x?.parent && this.contains(x.parent)); },
    };
    nodes.push(e);
    components[e.id] = { el: { dom: e }, ...cmp };
    return e;
  };
  const root = add(base.slice(0, -1));
  const sourceStore = {
    $className: 'Ext.data.Store',
    isBufferedStore: false,
    isLoading: () => false,
    getData: () => ({ items: records, getSource: () => ({ items: records }) }),
    getCount: () => records.length,
  };
  const chain = () => ({
    $className: 'Ext.data.ChainedStore',
    isLoading: () => false,
    getSource: () => sourceStore,
    getData: () => ({ items: records }),
  });
  add(base + 'grdDataFields', root, { getStore: chain, getSelectionModel: () => ({ getSelection: () => [] }) });
  add(base + 'grdUsedFields', root, { getStore: chain, getSelectionModel: () => ({ getSelection: () => [] }) });
  for (const key of ['pedDimCache', 'pedSortResult']) {
    add(base + key + ';ValueControl', root, { getValue: () => false });
    add(base + key + ';SwitchButton', root, { pressed: false });
  }
  const document = {
    querySelectorAll(sel) {
      const m = /^\[data-tid=(.+)\]$/.exec(sel);
      if (!m) return [];
      const wanted = JSON.parse(m[1]);
      return nodes.filter((n) => n.tid === wanted);
    },
  };
  return vm.runInNewContext(`(${readGroupingBrowser.toString()})(${JSON.stringify(prefix)})`, {
    document,
    Ext: { getCmp: (id) => components[id] },
  });
}

test('grouping-context ignores Studio 7.5 unused synthetic CountField record and fails closed if duplicated or used', () => {
  const fieldRec = {
    isModel: true,
    internalId: '259',
    data: { Name: 'Cat', DisplayName: 'Cat', DataType: 5, Disposition: 0, Order: 0, Index: 0, GroupFunctions: 0, Separator: ',', Wrapper: '', UniqueOnly: true, Sort: false, SortDirection: 0, CountField: false },
  };
  const placeholder6 = {
    isModel: true,
    internalId: '232',
    data: { DataType: 0, DisplayName: '', Disposition: 6, Order: 0, Index: 0, GroupFunctions: 0, Separator: '', Wrapper: '', UniqueOnly: false, Sort: false, SortDirection: 0, CountField: false },
  };
  const placeholder7 = {
    isModel: true,
    internalId: '233',
    data: { DataType: 0, DisplayName: '', Disposition: 7, Order: 0, Index: 0, GroupFunctions: 0, Separator: '', Wrapper: '', UniqueOnly: false, Sort: false, SortDirection: 0, CountField: false },
  };
  const countFieldUnused = {
    isModel: true,
    internalId: '271',
    data: { DataType: 4, DisplayName: 'Количество', Disposition: 0, Order: 0, Index: -1, GroupFunctions: 2, Separator: '', Wrapper: '', UniqueOnly: false, Sort: false, SortDirection: 0, CountField: true },
  };

  const ok = makeGroupingDom([countFieldUnused, fieldRec, placeholder6, placeholder7]);
  assert.equal(ok.verified, true, JSON.stringify(ok));
  assert.deepEqual([...ok.input_fields.map((f) => f.name)], ['Cat']);

  const dup = makeGroupingDom([countFieldUnused, { ...countFieldUnused, internalId: '272' }, fieldRec, placeholder6, placeholder7]);
  assert.equal(dup.verified, false);
  assert.equal(dup.reason, 'grouping_duplicate_count_field');

  const used = makeGroupingDom([{ ...countFieldUnused, data: { ...countFieldUnused.data, Disposition: 7 } }, fieldRec, placeholder6]);
  assert.equal(used.verified, false);
  assert.equal(used.reason, 'grouping_input_record');
});

test('node-target-browser formats hyphenated palette titles with underscores on Studio 7.5 and preserves hyphens on 7.4.2', async () => {
  for (const [build, type, expectedSegment] of [
    ['7.5.0-beta+build.9609', 'transform.cross_table', 'Трансформация>Кросс_таблица'],
    ['7.5.0-beta+build.9609', 'integration.rest_request', 'Интеграция>REST_запрос'],
    ['7.4.2', 'transform.cross_table', 'Трансформация>Кросс-таблица'],
    ['7.4.2', 'integration.rest_request', 'Интеграция>REST-запрос'],
  ]) {
    const calls = [];
    const adapter = createNodeTargetBrowserAdapter({
      origin: 'https://loginom.example.test',
      build,
      pinned: { actions: new Map([['link.create', {}]]) },
      execute: async (code) => {
        calls.push(code);
        return true;
      },
    });
    await adapter.preflight(
      {
        workflow_ref: { prefix: 'MF;TF-1', workflow_id: 'wf' },
        target: { kind: 'new', type },
        inputs: [],
        variable_inputs: [],
      },
      { interaction_ready: true, nodes: [], links: [], variable_links: [] },
      Date.now() + 10000,
    );
    assert.ok(
      calls.some((c) => c.includes(`MF;TF-1;ModelForm;colVendors_Компоненты>${expectedSegment};TreeText`)),
      `expected ${expectedSegment} for ${build}/${type}, got: ${calls[0]}`,
    );
  }
});

test('node-mapping-context admits Studio 7.5 wizard-prefixed EditTuneColumnDefForm modal mask', async () => {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelNodeTreeNode {}
  class WizardModelComponentForm {}
  class EditTuneColumnDefForm {}
  const packageNode = new PackageTreeNode();
  const workflowNode = Object.assign(new WorkFlowTreeNode(), { ParentNode: packageNode });
  const model = {};
  const nodeTree = Object.assign(new ModelNodeTreeNode(), { ParentNode: workflowNode, FGuid: 'node-1', FModelNode: model });
  const prefix = 'MF;TF-1';
  const wizardTid = prefix + ';WizrdMCF';
  const formTid = wizardTid + ';TuneDataSourceMappingWizard';
  const editorTid = wizardTid + ';EditTuneColumnDefForm';
  const all = [];
  const components = {};
  const mk = (tid, parent = null, extra = {}) => {
    const e = {
      id: 'm' + all.length,
      tid,
      parent,
      parentElement: parent,
      textContent: '',
      className: extra.className ?? '',
      classList: { contains: (c) => (extra.classes ?? []).includes(c) },
      matches: (sel) => (extra.matches ?? []).includes(sel),
      getAttribute(k) {
        if (k === 'data-tid') return tid;
        return extra.attrs?.[k] ?? null;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
      checkVisibility: () => true,
      contains(x) { return x === this || (!!x?.parent && this.contains(x.parent)); },
      querySelectorAll: (sel) => (extra.qsa ? extra.qsa(sel) : []),
    };
    all.push(e);
    return e;
  };
  const body = mk('MF');
  const tab = mk('MF;cntMain;cntWorkspace;Workspace;t.br;tb', body, { classes: ['x-tab-active'] });
  const crumb = mk(prefix + ';cnrNaviMode;b.s_Scenario', body);
  crumb.textContent = 'Scenario';
  const wizardEl = mk(wizardTid, body);
  const rootEl = mk(formTid, wizardEl);
  const srcGridEl = mk(formTid + ';grdSourceColumns;tbl', rootEl);
  const targetRow = {
    getAttribute: (k) => ({ 'data-recordindex': '0', 'data-recordid': 'r1', 'data-boundview': tgtGridEl.id }[k] ?? null),
    querySelectorAll: (sel) => {
      if (sel === '[data-tid]') return targetCells;
      const m = /^\[data-tid=(.+)\]$/.exec(sel);
      if (!m) return [];
      const wanted = JSON.parse(m[1]);
      return targetCells.filter((c) => c.tid === wanted);
    },
    contains: (x) => targetCells.includes(x),
    closest: () => null,
  };
  const mkCell = (col, text) => {
    const cell = {
      tid: formTid + ';' + col + 'Cat',
      textContent: text,
      parent: targetRow,
      getAttribute: (k) => (k === 'data-tid' ? formTid + ';' + col + 'Cat' : null),
      checkVisibility: () => true,
    };
    all.push(cell);
    return cell;
  };
  const targetCells = [mkCell('colName_', 'Cat'), mkCell('colDisplayName_', 'Cat'), mkCell('colSourceDisplayName_', 'Cat')];
  const tgtGridEl = mk(formTid + ';grdTargetColumns;tbl', rootEl, {
    qsa: (sel) => (sel === 'table.x-grid-item-selected' || sel === 'table.x-grid-item' ? [targetRow] : []),
  });
  const autoSyncEl = mk(formTid + ';btnAutoSyncThroughColumns', rootEl, { classes: ['x-btn-pressed'] });
  components[autoSyncEl.id] = { el: { dom: autoSyncEl }, pressed: true };
  const editorEl = mk(editorTid, body, { matches: ['.x-window'] });
  const maskEl = mk(null, body, { classes: ['x-mask'], attrs: { role: 'presentation' } });
  const srcRec = { isModel: true, internalId: 's1', data: { Index: 0, ID: 1, Name: 'Cat', DisplayName: 'Cat', DataType: 5, DataKind: 2, UsageType: 0, Required: false, Broken: false, ReverseBroken: false, ConnectedRecord: null } };
  const tgtRec = { isModel: true, internalId: 'r1', data: { Index: 0, ID: 1, Name: 'Cat', DisplayName: 'Cat', DataType: 5, DataKind: 2, UsageType: 0, Required: false, Broken: false, ReverseBroken: false, SourceDisplayName: 'Cat', SourceDataType: 5, ConnectedRecord: srcRec } };
  srcRec.data.ConnectedRecord = tgtRec;
  const makeStore = (items) => ({
    $className: 'Ext.data.Store',
    isBufferedStore: false,
    isLoading: () => false,
    getData: () => ({ items, getSource: () => ({ items }) }),
    getCount: () => items.length,
    getTotalCount: () => items.length,
    getAt: (i) => items[i],
  });
  components[srcGridEl.id] = { el: { dom: srcGridEl }, getStore: () => makeStore([srcRec]) };
  components[tgtGridEl.id] = { el: { dom: tgtGridEl }, getStore: () => makeStore([tgtRec]) };
  const wizardForm = Object.assign(new WizardModelComponentForm(), { FModelNode: model, FView: { el: { dom: wizardEl } } });
  const nativeEditor = Object.assign(new EditTuneColumnDefForm(), { Records: [tgtRec], FView: { el: { dom: editorEl } }, FAddMode: false });
  const windowManager = { front: null, mask: { dom: maskEl } };
  const editorCmp = { el: { dom: editorEl }, $className: 'bg.wizards.columns.view.EditColumnDefForm', modal: true, hidden: false, Controller: nativeEditor, zIndexManager: windowManager };
  windowManager.front = editorCmp;
  components[editorEl.id] = editorCmp;
  const document = {
    body,
    querySelectorAll(sel) {
      if (sel === '.x-mask,.x-mask-msg,.bg-mask-message') return [maskEl];
      if (sel === '[data-tid]') return all.filter((e) => e.tid !== null);
      const m = /^\[data-tid(\^?=)(.+)\]$/.exec(sel);
      if (!m) return [];
      const wanted = JSON.parse(m[2]);
      return all.filter((e) => (m[1] === '=' ? e.tid === wanted : e.tid?.startsWith(wanted)));
    },
  };
  const receipt = { phase: 'verified', workflowId: 'wf', tab, packageNode, nodeTargetWorkflowNode: workflowNode };
  const card = { Controller: { FController: wizardForm, Node: { data: { node: nodeTree } } } };
  const app = { PackageTreeNode, WorkFlowTreeNode, ModelNodeTreeNode, Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => card } } } } } };
  const binding = {
    document_id: 'doc',
    workflow_ref: { prefix, tab_tid: tab.tid, workflow_id: 'wf', navigation_path: [{ tid: crumb.tid, label: 'Scenario' }] },
    node: { document_id: 'doc', workflow_id: 'wf', node_id: 'node-1' },
  };
  const page = {
    evaluate: (cb, arg) => vm.runInNewContext(typeof cb === 'string' ? cb : `(${cb.toString()})(arg)`, {
      arg,
      document,
      innerWidth: 1280,
      innerHeight: 800,
      bg: { app },
      Ext: { getCmp: (id) => components[id], WindowManager: windowManager },
      getComputedStyle: () => ({ visibility: 'visible' }),
      __loginomDockPreparationV1: { document, id: 'doc', receipts: new Map([['r', receipt]]) },
    }),
  };
  const editorBinding = {
    opening_operation_id: 'op-1',
    port_guid: '11111111-1111-1111-1111-111111111111',
    record_id: 'r1',
  };
  const fakeNode = async () => ({
    verified: true,
    surface: 'wizard',
    input_port: { direction: 'input', port: 0, port_guid: editorBinding.port_guid, opening_operation_id: editorBinding.opening_operation_id },
  });
  const res = await readNodeMapping(page, binding, fakeNode, readMappingBrowser, editorBinding);
  assert.equal(res.verified, true, JSON.stringify(res));
  assert.equal(res.target_fields[0].name, 'Cat');
});


test('node-output-context resolves Studio 7.5 ConnectionHandler FTidAttrDisabled port TID and fails closed when unowned', async () => {
  const portGuid = '58f7e6c3-511e-39d7-8853-036e0a1a7612';
  const nodeGuid = 'ee487a19-2337-4f16-b542-9e0c354809de';
  const nodeTid = 'MF;TF-1;Graph;SrcRich';
  const portTid = nodeTid + ';Output_Data-0';

  for (const [label, opts, expectVerified] of [
    ['owned_connect_icon', { disabled: true, iconStateMatches: true, nativeMatches: true }, true],
    ['unflagged_cell_refused', { disabled: false, iconStateMatches: true, nativeMatches: true }, false],
    ['wrong_icon_state_refused', { disabled: true, iconStateMatches: false, nativeMatches: true }, false],
    ['wrong_native_handler_refused', { disabled: true, iconStateMatches: true, nativeMatches: false }, false],
  ]) {
    const portCell = { visible: true, FTidAttrDisabled: opts.disabled };
    const img = { getAttribute: (k) => (k === 'href' ? '/icons/output_table_active.svg' : null) };
    const shapeNode = {
      getAttribute: () => null,
      querySelectorAll: (sel) => (sel === 'image' ? [img] : []),
    };
    const iconNode = {
      getAttribute: (k) => (k === 'data-tid' ? portTid : null),
    };
    const container = { contains: (el) => el === shapeNode || el === iconNode };
    const otherCell = {};
    const node = {
      FGuid: nodeGuid,
      FCell: {},
      FPorts: [{ FCollection: [{ FGuid: portGuid, FCell: portCell, FType: 1, FSubType: 1, FDisplayName: 'Data' }] }],
    };
    const diagram = {
      FNodes: { FCollection: [node] },
      FHandlers: { FConnectionHandler: { FDisabledTidPort: opts.nativeMatches ? portCell : otherCell } },
      FmxGraph: {
        container,
        view: { getState: (c) => (c === portCell ? { shape: { node: shapeNode } } : null) },
        connectionHandler: {
          iconState: { cell: opts.iconStateMatches ? portCell : otherCell },
          icons: [{ node: iconNode }],
        },
        getSelectionCells: () => [],
      },
    };
    const card = { Controller: { FController: { FDiagram: diagram } } };
    const app = { Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => card } } } } } };
    const document = {
      querySelectorAll: (sel) => (sel === `[data-tid=${JSON.stringify(portTid)}]` ? [iconNode] : []),
    };
    const binding = { node: { node_id: nodeGuid }, workflow_ref: { prefix: 'MF;TF-1' } };
    const fakeReadNode = async () => ({ verified: true, surface: 'graph', tid: nodeTid, node_id: nodeGuid });
    const page = {
      evaluate: (cb, arg) => vm.runInNewContext(`(${cb.toString()})(arg)`, { arg, bg: { app }, document }),
    };
    const res = await readOutputContext(page, binding, fakeReadNode);
    assert.equal(res.verified, expectVerified, `${label}: ${JSON.stringify(res)}`);
    if (expectVerified) {
      assert.equal(res.ports.length, 1);
      assert.equal(res.ports[0].active, true);
      assert.equal(res.ports[0].tid, portTid);
    } else {
      assert.equal(res.reason, 'port_identity');
    }
  }
});


test('sampling-context reads Studio 7.5 DisplayName colSizeType and flattened FloatPropEdit;ValueControl', () => {
  const prefix = 'MF;TF-1';
  const shellTid = prefix + ';WizrdMCF';
  const base = shellTid + ';SamplingComponentWizard;';
  const sizeBase = base + 'SizeGridForm;';
  const all = [];
  const components = {};
  const add = (tid, parent = null, extra = {}) => {
    const el = {
      id: 's' + all.length,
      tid,
      parent,
      attrs: { ...(tid ? { 'data-tid': tid } : {}), ...(extra.attrs ?? {}) },
      textContent: extra.text ?? '',
      children: [],
      getAttribute(k) { return this.attrs[k] ?? null; },
      checkVisibility: () => true,
      contains(x) { return x === this || (!!x?.parent && this.contains(x.parent)); },
      closest(sel) {
        if (sel === '[data-recordid]') {
          for (let cur = this; cur; cur = cur.parent) if (cur.attrs['data-recordid'] != null) return cur;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel === '[data-tid]' && c.tid != null) out.push(c);
            else if (sel === '[data-recordid]' && c.attrs['data-recordid'] != null) out.push(c);
            else if (sel === 'img[role=button]' && c.tag === 'img' && c.attrs.role === 'button') out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      tag: extra.tag ?? 'div',
    };
    if (parent) parent.children.push(el);
    all.push(el);
    if (extra.cmp) components[el.id] = { el: { dom: el }, ...extra.cmp };
    return el;
  };

  const shell = add(shellTid);
  const root = add(base.slice(0, -1), shell);
  add(base + 'pedSamplingMethod;ValueControl', root, { cmp: { getRawValue: () => 'Случайный' } });
  add(base + 'RandSeedEdit;edtRandSeed;ValueControl', root, { cmp: { getValue: () => 42 } });
  const sizeRecord = { isModel: true, internalId: '205', data: { DisplayName: 'Сэмплированное', SamplingType: 1, SizePath: 'Sampling.SamplingRecordCount', id: 1 } };
  const store = {
    $className: 'Ext.data.Store',
    isBufferedStore: false,
    isLoading: () => false,
    getData: () => ({ items: [sizeRecord], getSource: () => ({ items: [sizeRecord] }) }),
    getCount: () => 1,
  };
  const grid = add(sizeBase + 'grdDataSet', root, { cmp: { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }) } });
  const row = add(null, grid, { attrs: { 'data-recordid': '205' }, text: 'Сэмплированное' });
  const sizeTypeCell = add(sizeBase + 'colSizeType_Сэмплированное', row);
  const icon = add(null, sizeTypeCell, { tag: 'img', attrs: { role: 'button', title: 'Rows', class: 'bg-icon' } });
  add(sizeBase + 'colRelativeSize;FloatPropEdit;ValueControl', row, { cmp: { getValue: () => 50, isDisabled: () => true } });
  add(sizeBase + 'colAbsoluteSize;FloatPropEdit;ValueControl', row, { cmp: { getValue: () => 8, isDisabled: () => false } });

  const document = {
    querySelectorAll(sel) {
      const exactM = /^\[data-tid=(.+)\]$/.exec(sel);
      if (exactM) { const w = JSON.parse(exactM[1]); return all.filter((e) => e.tid === w); }
      const endM = /^\[data-tid\$=(.+)\]$/.exec(sel);
      if (endM) { const w = JSON.parse(endM[1]); return all.filter((e) => e.tid?.endsWith(w)); }
      return [];
    },
  };
  const ids = new WeakMap([[icon, 'ui-icon-1']]);
  const refs = new Map([['ui-icon-1', { deref: () => icon }]]);
  const res = vm.runInNewContext(`(${readSamplingBrowser.toString()})(${JSON.stringify(prefix)})`, {
    document,
    Ext: { getCmp: (id) => components[id] },
    [Symbol.for('loginom-dock.workspace-ui.identity.v1')]: { document, ids, refs },
  });
  assert.equal(res.verified, true, JSON.stringify(res));
  assert.equal(res.units.length, 1);
  assert.equal(res.units[0].unit, 'rows');
  assert.equal(res.units[0].absolute_size, 8);
  assert.equal(res.units[0].absolute_control_tid, sizeBase + 'colAbsoluteSize;FloatPropEdit;ValueControl');
});

test('rest-connection selects underscored vendor tree TID on Studio 7.5 and hyphenated TID on 7.4.2', async () => {
  for (const [build, expectedVendor] of [
    ['7.5.0-beta+build.9609', 'text_Источники_данных>Веб_сервисы>REST_сервис;TreeText'],
    ['7.4.2', 'text_Источники_данных>Веб-сервисы>REST-сервис;TreeText'],
  ]) {
    const seen = [];
    const prefix = 'MF;TF-1';
    const workflow = { workflow_id: 'wf', tab_tid: 'MF;tb-1', prefix, navigation_path: [{ tid: 'mod', label: 'M' }, { tid: 'wf', label: 'W' }] };
    const task = { deadline: Date.now() + 500, document_id: 'doc', origin: 'https://loginom.example.test', build, workflow_ref: workflow, connection: { name: 'NewConn', base_url: 'http://127.0.0.1:1/echo' }, query_parameters: [] };
    const locator = (selector) => {
      seen.push(selector);
      return {
        count: async () => (selector.startsWith('.x-mask') ? 0 : 1),
        isVisible: async () => true,
        evaluate: async () => {
          if (selector.includes('pnlConnectionsTree')) throw Error('stop-at-vendor:' + selector);
          return { x: 10, y: 10 };
        },
        evaluateAll: async () => (selector.includes('ListViewForm') ? [prefix + ';ListViewForm;cntTile;ListView;headercontainer;title_1'] : []),
        locator: () => locator(selector + ' input'),
      };
    };
    const page = {
      locator,
      mouse: { click: async () => {}, dblclick: async () => {} },
      waitForTimeout: async () => {},
      evaluateHandle: async () => ({ dispose: async () => {} }),
      evaluate: async () => true,
    };
    const fn = vm.runInNewContext('(' + makeRestConnectionCode(task) + ')', {});
    const res = await fn(page);
    assert.equal(res.verified, false);
    assert.ok(seen.some((s) => s.includes(expectedVendor)), `expected ${expectedVendor} for ${build}, saw: ${seen.join(' | ')}`);
  }
});

test('rest-request custom headers use flattened StringPropEdit TIDs on Studio 7.5 and ignore transient PropContainer TIDs', async () => {
  const prefix = 'MF;TF-1';
  const root = prefix + ';WizrdMCF';
  const headers = root + ';RESTCustomHeadersWizard';
  const grid = headers + ';grdCustomHeaders;tbl';
  const task = {
    deadline: Date.now() + 5000,
    document_id: 'doc',
    origin: 'https://loginom.example.test',
    build: '7.5.0-beta+build.9609',
    workflow_ref: { workflow_id: 'wf', tab_tid: 'MF;tb-1', prefix, navigation_path: [{ tid: 'm', label: 'M' }, { tid: 'w', label: 'W' }] },
    node: { document_id: 'doc', workflow_id: 'wf', node_id: 'n1' },
    connection: { method: 'GET' },
    query_parameters: [],
    headers: [{ name: 'X-Test', value: 'studio75' }],
  };
  let pageIndex = 0;
  const captions = ['Настройка запроса', 'Настройка пользовательских заголовков', 'Описание узла'];
  const headerRows = [];
  let transient = true;
  const allDom = () => {
    const out = [
      { id: 'root', tid: root },
      { id: 'grid', tid: grid },
    ];
    for (const r of headerRows) {
      const suf = transient ? ';PropContainer;ValueContainer;ValueControl' : ';ValueControl';
      const vsuf = transient ? ';PropContainer;VariableContainer;VariableControl' : ';VariableControl';
      const nameTid = `${headers};colName;StringPropEdit-${r.id}${suf}`;
      const valTid = `${headers};colHeaderValue;StringPropEdit-${r.id}${suf}`;
      const swTid = `${headers};colHeaderValue;StringPropEdit-${r.id};SwitchButton`;
      const varTid = `${headers};colHeaderValue;StringPropEdit-${r.id}${vsuf}`;
      const delTid = `${headers};colDelete_header${r.id}`;
      out.push(
        { id: nameTid, tid: nameTid, val: () => r.name, set: (v) => { r.name = v; } },
        { id: valTid, tid: valTid, val: () => r.value, set: (v) => { r.value = v; } },
        { id: swTid, tid: swTid, pressed: false },
        { id: varTid, tid: varTid },
        { id: delTid, tid: delTid },
      );
    }
    return out;
  };
  const makeScope = () => {
    const doms = allDom();
    const byId = new Map();
    const wrap = (d) => {
      const input = { disabled: false, readOnly: false };
      const el = {
        id: d.id,
        getAttribute: (k) => (k === 'data-tid' ? d.tid : null),
        getBoundingClientRect: () => ({ x: 10, y: 10, width: 100, height: 20 }),
        querySelector: (s) => (s === 'input' ? input : null),
        querySelectorAll: (sel) => query(sel),
        contains: () => true,
        closest: () => null,
      };
      byId.set(d.id, d.pressed !== undefined
        ? { el: { dom: el }, pressed: d.pressed }
        : { el: { dom: el }, inputEl: { dom: input }, getValue: () => (d.val ? d.val() : '') });
      return el;
    };
    const wrapped = doms.map(wrap);
    const query = (sel) => {
      const eq = /^\[data-tid=(.+)\]$/.exec(sel);
      if (eq) { const t = JSON.parse(eq[1]); return wrapped.filter((e) => e.getAttribute('data-tid') === t); }
      const preEnd = /^\[data-tid\^=(.+)\]\[data-tid\$=(.+)\]$/.exec(sel);
      if (preEnd) {
        const p = JSON.parse(preEnd[1]), s = JSON.parse(preEnd[2]);
        return wrapped.filter((e) => { const t = e.getAttribute('data-tid'); return t.startsWith(p) && t.endsWith(s); });
      }
      const pre = /^\[data-tid\^=(.+)\]$/.exec(sel);
      if (pre) { const p = JSON.parse(pre[1]); return wrapped.filter((e) => e.getAttribute('data-tid').startsWith(p)); }
      return [];
    };
    const rootEl = wrapped[0];
    const restWiz = {
      constructor: { name: 'RESTRequestWizard' },
      FVerb: 0,
      FRequestConfig: {
        FView: { el: { dom: { getAttribute: () => root + ';RESTRequestWizard;ParamLinks' } } },
        FItems: {
          grdFields: { getStore: () => colStore },
          grdParams: { getStore: () => grdParamStore },
          pnlLinkGrid: null,
        },
        FColumnsStore: null,
        FGrdParamStore: null,
        FParamStore: { getRange: () => [] },
        FRequestParamLinks: { loading: false, complete: true },
      },
    };
    const colStore = { loading: false, getRange: () => [] };
    const grdParamStore = { loading: false };
    const pnlLinkGrid = { FLinkDrawContainer: null };
    pnlLinkGrid.FLinkDrawContainer = { FOwner: pnlLinkGrid, FLinks: {} };
    restWiz.FRequestConfig.FColumnsStore = colStore;
    restWiz.FRequestConfig.FGrdParamStore = grdParamStore;
    restWiz.FRequestConfig.FItems.pnlLinkGrid = pnlLinkGrid;
    const controller = {
      FView: { el: { dom: rootEl } },
      FCardLayout: { getActiveItem: () => ({ id: 'card-' + pageIndex, el: { dom: rootEl } }) },
      FWizardItems: [{ FWizard: restWiz }],
    };
    return {
      location: { origin: task.origin },
      bg: { TBGHTTPVerb: { httpGET: 0, httpPOST: 1, httpPUT: 2, httpDELETE: 3, httpPATCH: 4 }, app: { Version: task.build, Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => ({ Controller: { FController: controller } }) } } } } } } },
      Ext: { getCmp: (id) => byId.get(id) },
      document: { querySelectorAll: (sel) => sel === '[data-tid=' + JSON.stringify(root + ';RESTRequestWizard;ParamLinks') + ']' ? [restWiz.FRequestConfig.FView.el.dom] : query(sel), elementFromPoint: () => null },
      __wrapped: wrapped,
    };
  };
  let lastClickTid = null;
  const page = {
    evaluate: async (fn, arg) => {
      const sc = makeScope();
      return vm.runInNewContext('(' + fn.toString() + ')', sc)(arg);
    },
    waitForTimeout: async () => { transient = false; },
    mouse: {
      click: async () => {
        if (lastClickTid === root + ';btnNext') pageIndex++;
        else if (lastClickTid === headers + ';btnAddHeader') { headerRows.push({ id: headerRows.length + 1, name: '', value: '' }); transient = true; }
      },
    },
    locator: (sel) => {
      const tidM = /^\[data-tid=(.+)\]$/.exec(sel);
      const tid = tidM ? JSON.parse(tidM[1]) : null;
      const loc = {
        count: async () => {
          if (sel.includes('.x-mask')) return 0;
          if (tid === root + ';btnError') return 0;
          if (tid === root + ';btnNext' || tid === headers + ';btnAddHeader') return 1;
          return allDom().filter((d) => d.tid === tid).length;
        },
        isVisible: async () => false,
        innerText: async () => captions[pageIndex],
        evaluateAll: async () => true,
        evaluate: async (fn, arg) => {
          lastClickTid = tid;
          const sc = makeScope();
          if (tid === grid) {
            const gridEl = sc.__wrapped.find((e) => e.id === 'grid');
            return vm.runInNewContext('(' + fn.toString() + ')', sc)(gridEl, arg);
          }
          const el = { getBoundingClientRect: () => ({ x: 10, y: 10, width: 100, height: 20 }), contains: () => true, closest: () => null };
          sc.document.elementFromPoint = () => el;
          return vm.runInNewContext('(' + fn.toString() + ')', sc)(el, arg);
        },
        locator: () => ({
          fill: async (text) => {
            const d = allDom().find((x) => x.tid === tid);
            assert.ok(d && d.set, 'expected settled flattened TID on fill: ' + tid);
            d.set(text);
          },
          press: async () => {},
        }),
      };
      return loc;
    },
  };
  const fn = vm.runInNewContext('(' + makeRestRequestCode(task) + ')', {});
  const readContext = async () => ({ verified: true, surface: 'wizard', node_id: 'n1' });
  // Invoke compiled capability with stubbed readContext by evaluating with our readContext wrapper
  const { restRequestCapability } = await import('../lib/rest-request.mjs');
  const res = await restRequestCapability(page, task, readContext);
  assert.equal(res.verified, true, JSON.stringify(res));
  assert.deepEqual(res.configuration.headers, [{ name: 'X-Test', value: 'studio75' }]);
  assert.ok(typeof fn === 'function');
});

test('workspace graph_navigation enters Studio 7.5 Supernode without NodesControls data-tid and leaves via btnLeaveSubmodel', async () => {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  const prefix = 'MF;TF-1';
  const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
  const pkg = Object.assign(new PackageTreeNode(), { PackageName: 'p', PackageFileName: '/user/p.lgp', ReadOnly: false });
  const outerWf = Object.assign(new WorkFlowTreeNode(), { ParentNode: pkg });
  const ownerModelData = { id: 'sub-data' };
  const ownerTree = { FGuid: 'sn-1', FModelNode: ownerModelData, ParentNode: outerWf };
  const innerWf = Object.assign(new WorkFlowTreeNode(), { ParentNode: ownerTree });
  let currentWf = outerWf;
  let crumbs = [
    { tid: prefix + ';cnrNaviMode;b.s_Сервер', label: '' },
    { tid: prefix + ';cnrNaviMode;b.s_Сервер>Пакеты>p>M>Сценарий', label: 'Сценарий' },
  ];
  let enterVisible = false;
  const makeEl = (tid, extra = {}) => ({
    id: extra.id ?? tid ?? 'anon',
    isConnected: true,
    textContent: extra.text ?? '',
    classList: { contains: (c) => (extra.classes ?? []).includes(c) },
    getAttribute: (k) => (k === 'data-tid' ? tid : null),
    getBoundingClientRect: () => extra.rect ?? { x: 100, y: 100, width: 80, height: 40 },
    contains(x) { return x === this || (extra.children ?? []).some((c) => c === x || c.contains?.(x)); },
    querySelectorAll: () => [],
    matches: () => false,
  });
  const tab = makeEl(tabTid, { classes: ['x-tab-active'] });
  const body = makeEl(prefix + ';Graph;Sub1');
  const overlay = makeEl(null); // Studio 7.5: NodesControls has no data-tid
  const enterText = makeEl(prefix + ';Graph;Sub1;GenericEnterLabel;Label', { text: 'Войти' });
  const leaveBtn = makeEl(prefix + ';ModelForm;btnLeaveSubmodel', { id: 'btn-leave' });
  const diagram = makeEl(prefix + ';ModelForm;cmpDiagram', { children: [body, overlay, enterText] });
  const formRoot = makeEl(prefix + ';ModelForm', { children: [diagram, leaveBtn] });
  const compositeCell = {};
  const controlsCell = { parent: compositeCell };
  const enterCell = { parent: compositeCell, visible: false };
  const composite = { FGuid: 'sn-1', FIconCls: 'bg-vendor-icon-modelgeneric', FCell: compositeCell, data: ownerModelData };
  composite.FControls = { parent: composite, FCell: controlsCell };
  composite.FEnterLabel = { parent: composite, FCell: enterCell };
  const states = new Map([
    [compositeCell, { shape: { node: body } }],
    [controlsCell, { shape: { node: overlay } }],
  ]);
  const mxGraph = { container: diagram, view: { getState: (cell) => (cell === enterCell && !enterVisible ? null : states.get(cell) ?? null) } };
  const modelForm = Object.assign(new ModelForm(), {
    FView: { el: { dom: formRoot } },
    FDiagram: { FmxGraph: mxGraph, FNodes: { FCollection: [composite] } },
  });
  const doc = {
    querySelectorAll: (sel) => {
      if (sel.startsWith('[data-tid^="MF;TF-1;cnrNaviMode;b.s_')) return crumbs.map((c) => makeEl(c.tid, { text: c.label }));
      const m = /^\[data-tid=(.+)\]$/.exec(sel);
      if (!m) return [];
      const wanted = JSON.parse(m[1]);
      const pool = [tab, diagram, body, ...(enterVisible ? [enterText] : []), ...(currentWf === innerWf ? [leaveBtn] : [])];
      return pool.filter((e) => e.getAttribute('data-tid') === wanted);
    },
    elementFromPoint: () => overlay,
  };
  const prep = {
    id: 'doc-75',
    document: doc,
    sequence: 1,
    receipts: new Map([['init', {
      phase: 'verified',
      workflowId: 'doc-75-1',
      tab,
      packageNode: pkg,
      crumbs: structuredClone(crumbs),
      nodeTargetWorkflowNode: outerWf,
      stepSession: 's1',
    }]]),
  };
  const scope = {
    location: { origin: 'https://loginom.example.test' },
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: doc,
    __loginomDockPreparationV1: prep,
    Ext: { getCmp: (id) => (id === 'btn-leave' ? { el: { dom: leaveBtn }, disabled: false } : null) },
    bg: {
      app: {
        Version: '7.5.0-beta+build.9609',
        ModelForm,
        PackageTreeNode,
        WorkFlowTreeNode,
        Application: { FInstance: { FMainForm: { FMapTree: { FServerConnection: { Connected: true, UserName: 'user' } }, Items: { Workspace: { getActiveTab: () => ({ Controller: { FController: modelForm, Node: { data: { node: currentWf } } } }) } } } } },
      },
    },
  };
  let mouseClicks = 0;
  let leaveClicks = 0;
  const page = {
    evaluate: async (fn, arg) => vm.runInNewContext('(' + fn.toString() + ')', scope)(arg),
    waitForTimeout: async () => {},
    mouse: {
      click: async (x, y) => {
        mouseClicks++;
        assert.equal(x, 140);
        assert.equal(y, 120);
        enterVisible = true;
        enterCell.visible = true;
        states.set(enterCell, { text: { node: enterText } });
      },
    },
    locator: (sel) => ({
      click: async (opts) => {
        if (opts?.trial) return;
        if (sel.includes('GenericEnterLabel')) {
          currentWf = innerWf;
          crumbs = [...crumbs, { tid: prefix + ';cnrNaviMode;b.s_Сервер>Пакеты>p>M>Сценарий>Sub1', label: 'Sub1' }];
        } else if (sel.includes('btnLeaveSubmodel')) {
          leaveClicks++;
          currentWf = outerWf;
          crumbs = crumbs.slice(0, 2);
        } else {
          throw Error('Unexpected click: ' + sel);
        }
      },
    }),
  };
  const baseOpts = {
    loginomUrl: 'https://loginom.example.test/app/',
    compatibility: { profile_id: 'p', loginom_build: '7.5.0-beta+build.9609', platform: 'linux', browser: 'chromium' },
    platform: 'linux',
    sessionId: 's1',
    intent: 'existing_workflow',
    timeoutMs: 5000,
  };
  const runNav = (opts) => vm.runInNewContext('(' + makeWorkspacePrepareCode(opts) + ')', {})(page);
  const entered = await runNav({
    ...baseOpts,
    operationId: 'nav-enter-75',
    workflowRef: { document_id: 'doc-75', workflow_id: 'doc-75-1', tab_tid: tabTid, prefix, navigation_path: structuredClone(crumbs) },
    graphNavigation: { direction: 'enter', node_ref: { document_id: 'doc-75', workflow_id: 'doc-75-1', node_id: 'sn-1' } },
  });
  assert.equal(entered.status, 'READY', JSON.stringify(entered));
  assert.equal(mouseClicks, 1);

  const left = await runNav({
    ...baseOpts,
    operationId: 'nav-leave-75',
    workflowRef: { document_id: 'doc-75', ...entered.workflow_ref },
    graphNavigation: { direction: 'leave' },
  });
  assert.equal(left.status, 'READY', JSON.stringify(left));
  assert.equal(leaveClicks, 1);
});

test('configureCrossTable admits both legacy boundlist;-> and Studio 7.5 boundlist;_> separators', async () => {
  for (const sepSuffix of ['->', '_>']) {
    const base = 'MF;TF-1;WizrdMCF';
    const nodeCtx = { document_id: 'd', workflow_id: 'w', node_id: 'n' };
    const inputFields = [
      { index: 0, record_id: 'r0', label: 'Grp', type: 'string', data_kind: 'Дискретный', disposition: 0, order: 0, functions: 0, available_functions: 1, min_values: 0, include_null: false, include_other: false },
      { index: 1, record_id: 'r1', label: 'Cat', type: 'string', data_kind: 'Дискретный', disposition: 0, order: 0, functions: 0, available_functions: 1, min_values: 0, include_null: false, include_other: false },
      { index: 2, record_id: 'r2', label: 'Val', type: 'real', data_kind: 'Непрерывный', disposition: 0, order: 0, functions: 1, available_functions: 1, min_values: 0, include_null: false, include_other: false },
    ];
    const inputMapping = {
      verified: true,
      inventory_complete: true,
      node_context: { ...nodeCtx, input_port: { port: 0 } },
      target_fields: [
        { index: 0, name: 'Grp', label: 'Grp', type: 'string', data_kind: 'Дискретный', excluded: false },
        { index: 1, name: 'Cat', label: 'Cat', type: 'string', data_kind: 'Дискретный', excluded: false },
        { index: 2, name: 'Val', label: 'Val', type: 'real', data_kind: 'Непрерывный', excluded: false },
      ],
    };
    const opts = {
      pedSlidingUniqueValues: { value: true, variable: null },
      pedUniqueValueNames: { value: false, variable: null },
      pedSlidingUniqueValuesLimit: { value: 0, variable: null },
      pedDisplayNameSeparator: { value: '|', variable: null },
    };
    let sepOpen = false;
    let selectedAvail = [];
    let selectedUsed = [];
    let activeDialog = null;
    let sepClicked = false;
    const ct = base + ';ColumnEditDialog;';
    const buildState = () => ({
      wizard: { stage: 'crosstable', root_tid: base },
      node_crosstable: {
        verified: true,
        inventory_complete: true,
        node_context: nodeCtx,
        dialogs: activeDialog ? [{
          name: activeDialog,
          controls: [
            { tid: ct + 'fldSlidingUniqueValuesMinCount', value: 0, disabled: false },
            { tid: ct + 'cbNullGroup', value: false, disabled: false },
            { tid: ct + 'cbOtherGroup', value: false, disabled: false },
          ],
        }] : [],
        service_fields: [],
        input_fields: structuredClone(inputFields),
        options: structuredClone(opts),
        selected_available: [...selectedAvail],
        selected_used: [...selectedUsed],
      },
      ui: {
        elements: [
          { ref: 'sliding-box', tid: base + ';CrossTabWizard;pedSlidingUniqueValues;ValueControl;DisplayEl', allowed_actions: ['click'] },
          { ref: 'sep-picker', tid: base + ';CrossTabWizard;pedDisplayNameSeparator;ValueControl;trg_picker', allowed_actions: ['click'] },
          ...(sepOpen ? [
            { ref: 'sep-arrow', tid: base + ';CrossTabWizard;pedDisplayNameSeparator;ValueControl;boundlist;' + sepSuffix, allowed_actions: ['click'] },
          ] : []),
          ...inputFields.map((f) => ({ ref: 'row-' + f.index, crosstable_field: { input_index: f.index, record_id: f.record_id, role: f.disposition > 0 ? 'used' : 'available' }, allowed_actions: ['click', 'press', 'double_click'] })),
          { ref: 'move-0', tid: base + ';CrossTabWizard;frmMoveButtons;btnMove0', allowed_actions: ['click'] },
          { ref: 'move-1', tid: base + ';CrossTabWizard;frmMoveButtons;btnMove1', allowed_actions: ['click'] },
          { ref: 'move-2', tid: base + ';CrossTabWizard;frmMoveButtons;btnMove2', allowed_actions: ['click'] },
          { ref: 'col-apply', tid: ct + 'btnApply', allowed_actions: ['click'] },
        ],
      },
    });
    const channel = {
      observe: async () => buildState(),
      perform: async (op) => {
        const a = op.resolve(buildState());
        if (a.ref === 'sliding-box') opts.pedSlidingUniqueValues.value = !opts.pedSlidingUniqueValues.value;
        else if (a.ref === 'sep-picker') sepOpen = true;
        else if (a.ref === 'sep-arrow') { opts.pedDisplayNameSeparator.value = '->'; sepOpen = false; sepClicked = true; }
        else if (a.ref.startsWith('row-')) {
          const f = inputFields[Number(a.ref.slice(4))];
          if (a.verb === 'double_click') { activeDialog = 'ColumnEditDialog'; selectedUsed = [f.record_id]; }
          else if (f.disposition > 0) { selectedUsed = [f.record_id]; selectedAvail = []; }
          else { selectedAvail = [f.record_id]; selectedUsed = []; }
        } else if (a.ref.startsWith('move-')) {
          const role = Number(a.ref.slice(5)) + 1;
          const f = inputFields.find((x) => x.record_id === selectedAvail[0]);
          f.disposition = role;
          f.order = 0;
        } else if (a.ref === 'col-apply') {
          activeDialog = null;
        }
      },
    };
    const res = await configureCrossTable(channel, {
      row_keys: [{ kind: 'input_field', name: 'Grp' }],
      column: { kind: 'input_field', name: 'Cat' },
      facts: [{ field: { kind: 'input_field', name: 'Val' }, functions: ['sum'] }],
      category_mode: 'sliding',
      separator: '->',
    }, { inputMapping });
    assert.equal(sepClicked, true, sepSuffix);
    assert.equal(res.configuration.options.separator, '->', sepSuffix);
  }
});
