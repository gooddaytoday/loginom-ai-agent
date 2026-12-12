import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { makeBinningContextCode } from '../lib/binning-context.mjs';
import { makeCoarseClassesContextCode } from '../lib/coarse-classes-context.mjs';
import { makeColUnionContextCode } from '../lib/col-union-context.mjs';
import { makeElimOutlierContextCode } from '../lib/elim-outlier-context.mjs';
import { makeEnrichContextCode } from '../lib/enrich-context.mjs';
import { makeJoinContextCode } from '../lib/join-context.mjs';
import { makeSmoothingContextCode } from '../lib/smoothing-context.mjs';
import { makeUnionContextCode } from '../lib/union-context.mjs';
import { selectCoarseClassesField } from '../lib/coarse-classes-procedure.mjs';

function makeDomFixture(prefix, wizardTid, pageTid, buildPage) {
  const all = [];
  const components = {};
  const element = (tid, parent = null) => {
    const e = {
      id: 'e' + all.length,
      tid,
      parent,
      getAttribute(name) { return name === 'data-tid' ? this.tid : null; },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
      checkVisibility: () => true,
      contains(x) { return x === this || (!!x?.parent && this.contains(x.parent)); },
      querySelectorAll: () => [],
    };
    all.push(e);
    return e;
  };
  const wizard = element(wizardTid);
  const root = element(pageTid, wizard);
  const form = {};
  const wizardView = { el: { dom: wizard }, Controller: form, [Symbol('LockQueue')]: { IsEmpty: true } };
  form.FView = wizardView;
  components[wizard.id] = wizardView;
  const add = (suffix, value, owner = root) => {
    const e = element(pageTid + ';' + suffix, owner);
    components[e.id] = { el: { dom: e }, ...value };
    return components[e.id];
  };
  const controller = buildPage({ add, root, wizard, form, components, element });
  // Ordinary Studio 7.5 Dist/Client exposes GetController(), never @@TestCmpController.
  components[root.id] = { el: { dom: root }, GetController: () => controller };
  return { all, components, form, wizard, root, controller };
}

function runSerializedSwap(makeCode, pageSuffix, buildPage, expectedSurfaceReason, expectedOwnerReason, extractLabel) {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelNodeTreeNode {}
  class WizardModelComponentForm {}
  const packageNode = new PackageTreeNode();
  const workflowNode = Object.assign(new WorkFlowTreeNode(), { ParentNode: packageNode });
  const prefix = 'MF;TF';
  const tab = { tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb', classList: { contains: () => true } };
  const crumb = { tid: prefix + ';cnrNaviMode;b.s_Scenario', textContent: 'Scenario', getAttribute() { return this.tid; } };
  const binding = {
    document_id: 'document',
    workflow_ref: { prefix, tab_tid: tab.tid, workflow_id: 'workflow', navigation_path: [{ tid: crumb.tid, label: crumb.textContent }] },
    node: { document_id: 'document', workflow_id: 'workflow', node_id: 'node-A' },
  };
  const masters = ['A', 'B'].map((label) => {
    const f = makeDomFixture(prefix, prefix + ';WizrdMCF', prefix + ';WizrdMCF;' + pageSuffix, (ctx) => buildPage(ctx, label));
    Object.setPrototypeOf(f.form, WizardModelComponentForm.prototype);
    const model = {};
    const node = Object.assign(new ModelNodeTreeNode(), { ParentNode: workflowNode, FGuid: 'node-' + label, FModelNode: model });
    f.form.FModelNode = model;
    return { ...f, node };
  });
  const document = {};
  const receipt = { phase: 'verified', workflowId: 'workflow', tab, packageNode, nodeTargetWorkflowNode: workflowNode };
  const read = async (...visibleMasters) => {
    let sample = 0;
    const page = {
      evaluate: (callback, arg) => {
        const f = masters[visibleMasters[Math.min(sample++, visibleMasters.length - 1)]];
        document.querySelectorAll = (selector) => {
          const [, op, value] = /^\[data-tid(\^?=)(.+)\]$/.exec(selector);
          return [tab, crumb, ...f.all].filter((e) => (op === '=' ? e.tid === JSON.parse(value) : e.tid.startsWith(JSON.parse(value))));
        };
        const card = { Controller: { FController: f.form, Node: { data: { node: f.node } } } };
        const app = { PackageTreeNode, WorkFlowTreeNode, ModelNodeTreeNode, Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => card } } } } } };
        return vm.runInNewContext(typeof callback === 'string' ? callback : '(' + callback.toString() + ')(arg)', {
          arg,
          document,
          innerWidth: 1280,
          innerHeight: 800,
          bg: { app },
          Ext: { getCmp: (id) => f.components[id] },
          getComputedStyle: () => ({ visibility: 'visible' }),
          __loginomDockPreparationV1: { document, id: 'document', receipts: new Map([['receipt', receipt]]) },
        });
      },
    };
    return vm.runInNewContext(makeCode(binding))(page);
  };
  return {
    async verify() {
      const own = await read(0, 0, 0);
      assert.equal(own.verified, true, JSON.stringify(own));
      assert.equal(own.node_context.node_id, 'node-A');
      assert.equal(extractLabel(own), 'A');

      // A -> B -> A swap during the read itself must refuse atomically without leaking B's data.
      const swapped = await read(0, 1, 0);
      assert.equal(swapped.verified, false, JSON.stringify(swapped));
      assert.equal(swapped.reason, expectedSurfaceReason, JSON.stringify(swapped));

      // A -> A -> B change after read must refuse as owner changed.
      const drifted = await read(0, 0, 1);
      assert.equal(drifted.verified, false, JSON.stringify(drifted));
      assert.equal(drifted.reason, expectedOwnerReason, JSON.stringify(drifted));

      // Missing GetController() (even if legacy @@TestCmpController is present) must refuse.
      const rootCmp = masters[0].components[masters[0].root.id];
      const savedGet = rootCmp.GetController;
      delete rootCmp.GetController;
      rootCmp['@@TestCmpController'] = masters[0].controller;
      const legacyOnly = await read(0, 0, 0);
      rootCmp.GetController = savedGet;
      delete rootCmp['@@TestCmpController'];
      assert.equal(legacyOnly.verified, false, JSON.stringify(legacyOnly));
    },
  };
}

test('binning serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeBinningContextCode,
    'MethodSettingsWizard-1',
    ({ add, form }, label) => {
      const records = [{ isModel: true, internalId: 'r0', data: { Index: 0, DisplayName: label + '_Field', DataType: 3, MethodType: 0, BinsCount: 0, AlwaysDefaultSettings: false } }];
      const store = { $className: 'Ext.data.Store', getData: () => ({ items: records }), getCount: () => 1, isLoading: () => false };
      const binStore = { $className: 'Ext.data.Store', getData: () => ({ items: [] }), getCount: () => 0, isLoading: () => false };
      const grid = add('grdColumns', { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }), editingPlugin: { editing: false } });
      add('grdBins', { getStore: () => binStore });
      class MethodSettingsWizard {}
      return Object.assign(new MethodSettingsWizard(), { FGrdColumns: grid, FInputColumnStore: store, FBinItemsStore: binStore, FBinsReloading: false, FWizardForm: form, FViewedColumnRecord: null, FMethodSettingFrames: {} });
    },
    'binning_surface',
    'binning_owner_changed',
    (r) => r.fields[0].label.split('_')[0],
  ).verify();
});

test('coarse-classes serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeCoarseClassesContextCode,
    'CoarseClassesWizard-1',
    ({ add, form }, label) => {
      const records = [{ isModel: true, internalId: 'r0', data: { Index: 0, Name: label + '_Field', DisplayName: label, DataType: 5, DataKind: 2, ColumnPurpose: 0 } }];
      const store = { $className: 'Ext.data.Store', getData: () => ({ items: records }), getCount: () => 1, isLoading: () => false };
      add('grdColumns', { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }) });
      class CoarseClassesWizard {}
      return Object.assign(new CoarseClassesWizard(), { FColumnsStore: store, FWizardForm: form });
    },
    'coarse_classes_surface',
    'coarse_classes_owner_changed',
    (r) => r.fields[0].name.split('_')[0],
  ).verify();
});

test('col-union serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeColUnionContextCode,
    'ColUnionDataWizard',
    ({ add, form }, label) => {
      for (const [key, value] of [['pedRowsPaddingType', 0], ['pedTailsAlignType', 1]]) {
        const p = { FInitializing: false, FLastViewMode: 0, FLastValue: value, FLastVariable: null };
        add(key, { Controller: p });
        add(key + ';ValueControl', { getValue: () => value, getStore: () => ({ getData: () => ({ items: [0, 1, 2].map((Value) => ({ data: { Value, DisplayText: String(Value) } })) }) }) });
      }
      const rows = [0, 1].map((i) => ({ internalId: 's' + i, data: { Value: '11111111-1111-1111-1111-11111111111' + i, DisplayText: label + '_' + i } }));
      const store = { getData: () => ({ items: rows }), getCount: () => 2, getTotalCount: () => 0, getRemoteFilter: () => false, getRemoteSort: () => false };
      add('grdDataSources', { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }) });
      add('grdDataSources;tbl', { getStore: () => store });
      class ColUnionDataWizard {}
      return Object.assign(new ColUnionDataWizard(), { FWizardForm: form });
    },
    'col_union_surface',
    'col_union_owner_changed',
    (r) => r.sources[0].label.split('_')[0],
  ).verify();
});

test('elim-outlier serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeElimOutlierContextCode,
    'ElimOutlierWizard',
    ({ add, form }, label) => {
      const fields = [{ isModel: true, internalId: 'f0', data: { Name: label + '_X', DisplayName: label + '_X', DataType: 3, DataKind: 1, ChkUsable: false } }];
      const store = { $className: 'Ext.data.Store', getData: () => ({ items: fields }), getCount: () => 1, getProxy: () => ({ $className: 'bg.ext.CollectionProxy' }), isLoading: () => false };
      add('grdColumnsSettings', { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }) });
      for (const [k, v] of Object.entries({ pedDetectOSko: 1, pedDetectESko: 3, pedDetectOKvartil: 1.5, pedDetectEKvartil: 3, pedActionOut: 1, pedActionExtr: 1, pedOrderedSample: false, pedUseQuality: false })) {
        add(k + ';ValueControl', { getValue: () => v });
        add(k + ';SwitchButton', { pressed: false });
      }
      add('pedModeOE;ValueControl;radiofield', { getValue: () => true });
      add('pedModeOE;ValueControl;radiofield-1', { getValue: () => false });
      class ElimOutlierWizard {}
      return Object.assign(new ElimOutlierWizard(), { FWizardForm: form, FColumnsStore: store, FCurrentRecord: null, FColumnPropEditors: null });
    },
    'elim_outlier_surface',
    'elim_outlier_owner_changed',
    (r) => r.fields[0].name.split('_')[0],
  ).verify();
});

test('enrich serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeEnrichContextCode,
    'EnrichDataWizard',
    ({ add, form }, label) => {
      const records = [
        [{ isModel: true, internalId: '0-0', data: { Name: label + '_Key', DisplayName: label, DataType: 5, Index: 0, chk1: true, col1: 0 } }],
        [{ isModel: true, internalId: '1-0', data: { Name: label + '_Key', DisplayName: label, DataType: 5, Index: 0, Value: 0, Link: 0 } }],
      ];
      const stores = records.map((items) => ({ $className: 'Ext.data.Store', getProxy: () => ({ $className: 'bg.ext.CollectionProxy' }), getData: () => ({ items }), getCount: () => 1, getTotalCount: () => 1, getRemoteFilter: () => false, getRemoteSort: () => false }));
      for (const k of ['grdEnrichData', 'grdEnrichData;grd', 'grdEnrichData;grd-1']) add(k, { getStore: () => stores[0] });
      add('cntUsePrefixes;cnt;chb', { getValue: () => false });
      add('pedUsePrefixes', { Controller: { FLastViewMode: 0, FLastValue: false, FInitializing: false } });
      add('pedUsePrefixes;ValueControl', { getValue: () => false });
      for (const k of ['pedNamePrefix', 'pedDisplayNamePrefix']) {
        add(k, { Controller: { FLastViewMode: 0, FLastValue: '', FInitializing: false } });
        add(k + ';ValueControl', { getValue: () => '' });
      }
      class EnrichDataWizard {}
      return Object.assign(new EnrichDataWizard(), { FWizardForm: form, FMainColumnStore: stores[0], FJoinedColumnStores: [stores[1]], FColumnsPrepared: true, FLinkAssignedProps: ['chk1'], FLinkValueProps: ['col1'] });
    },
    'enrich_node_surface',
    'enrich_node_changed',
    (r) => r.input_fields[0][0].name.split('_')[0],
  ).verify();
});

test('join serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeJoinContextCode,
    'JoinDataWizard',
    ({ add, form }, label) => {
      const r0 = { isModel: true, internalId: 'r00', data: { ID: 0, Name: label + '_Key', DisplayName: label, DataType: 5, Broken: false, GroupField: '', ConnectedRecord: null } };
      const r1 = { isModel: true, internalId: 'r10', data: { ID: 0, Name: label + '_Key', DisplayName: label, DataType: 5, Broken: false, GroupField: '', ConnectedRecord: null } };
      r0.data.ConnectedRecord = r1;
      r1.data.ConnectedRecord = r0;
      const stores = [[r0], [r1]].map((items) => ({ $className: 'Ext.data.Store', getProxy: () => ({ $className: 'bg.ext.CollectionProxy' }), getData: () => ({ items }), getCount: () => 1, getTotalCount: () => 1 }));
      const grids = [add('grdSourceColumns', { getStore: () => stores[0] }), add('grdTargetColumns', { getStore: () => stores[1] })];
      add('LinkGrid', { LeftGrid: grids[0], RightGrid: grids[1] });
      add('SourceFilter', { getValue: () => '' });
      add('TargetFilter', { getValue: () => '' });
      for (const [k, v] of [['pedJoinType', 0], ['chbCaseSensitive', false], ['chbIncludeJoinedKeyFields', false]]) {
        add(k, { Controller: { FLastViewMode: 0, FLastValue: v, FInitializing: false } });
        add(k + ';ValueControl', { getValue: () => v });
      }
      class JoinDataWizard {}
      return Object.assign(new JoinDataWizard(), { FWizardForm: form, FSourceStore: stores[0], FTargetStore: stores[1], FMissingLinks: false, FRelationRefreshMode: false, FLinksUpdateMode: false });
    },
    'join_node_surface',
    'join_node_changed',
    (r) => r.input_fields[0][0].name.split('_')[0],
  ).verify();
});

test('smoothing serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeSmoothingContextCode,
    'SmoothingWizard',
    ({ add, form }, label) => {
      const record = { isModel: true, internalId: 'x', data: { Name: label + '_X', DisplayName: label + '_X', DataType: 3, DataKind: 1, Usable: false, Algorithm: 0 } };
      const store = { $className: 'Ext.data.Store', getData: () => ({ items: [record] }), getCount: () => 1, isLoading: () => false };
      add('grdColumnsSettings', { getStore: () => store, getSelectionModel: () => ({ getSelection: () => [] }) });
      class SmoothingWizard {}
      return Object.assign(new SmoothingWizard(), { FColumnsStore: store, FWizardForm: form });
    },
    'smoothing_node_surface',
    'smoothing_node_changed',
    (r) => r.fields[0].name.split('_')[0],
  ).verify();
});

test('union serialized reader uses GetController() and refuses A->B->A wizard swap', async () => {
  await runSerializedSwap(
    makeUnionContextCode,
    'UnionDataWizard',
    ({ add, form }, label) => {
      const records = [
        [{ isModel: true, internalId: '0-0', data: { Name: label + '_Key', DisplayName: label, DataType: 5, Index: 0, chk1: true, col1: 0 } }],
        [{ isModel: true, internalId: '1-0', data: { Name: label + '_Key', DisplayName: label, DataType: 5, Index: 0, Value: 0, Link: 0 } }],
      ];
      const stores = records.map((items) => ({ $className: 'Ext.data.Store', getProxy: () => ({ $className: 'bg.ext.CollectionProxy' }), getData: () => ({ items }), getCount: () => 1, getTotalCount: () => 1, getRemoteFilter: () => false, getRemoteSort: () => false }));
      for (const k of ['grdUnionData', 'grdUnionData;grd', 'grdUnionData;grd-1']) add(k, { getStore: () => stores[0] });
      add('cntUsePrefixes;cnt;chb', { getValue: () => false });
      add('pedUsePrefixes', { Controller: { FLastViewMode: 0, FLastValue: false, FInitializing: false } });
      add('pedUsePrefixes;ValueControl', { getValue: () => false });
      for (const k of ['pedNamePrefix', 'pedDisplayNamePrefix']) {
        add(k, { Controller: { FLastViewMode: 0, FLastValue: '', FInitializing: false } });
        add(k + ';ValueControl', { getValue: () => '' });
      }
      class UnionDataWizard {}
      return Object.assign(new UnionDataWizard(), { FWizardForm: form, FMainColumnStore: stores[0], FJoinedColumnStores: [stores[1]], FColumnsPrepared: true, FLinkAssignedProps: ['chk1'], FLinkValueProps: ['col1'] });
    },
    'union_node_surface',
    'union_node_changed',
    (r) => r.input_fields[0][0].name.split('_')[0],
  ).verify();
});

test('selectCoarseClassesField scrolls obscured rows into view before clicking', async () => {
  const fields = Array.from({ length: 8 }, (_, index) => ({
    index,
    record_id: String(100 + index),
    name: `Col${index}`,
    label: `Col${index}`,
    type: 'string',
    data_kind: 'Дискретный',
    role: 'unused',
    frozen: false,
  }));
  const baseline = { verified: true, fields };
  let scrollTop = 0;
  let selected = fields[0];
  const actions = [];
  const snapshot = () => ({
    wizard: { root_tid: 'MF;TF-1;WizrdMCF', stage: 'coarse_classes' },
    node_coarse_classes: { verified: true, fields, selected },
    ui: {
      elements: fields.map((f) => {
        const visible = f.index >= Math.floor(scrollTop / 23) && f.index < Math.floor(scrollTop / 23) + 4;
        return {
          ref: `ref-${f.name}`,
          tid: `MF;TF-1;WizrdMCF;CoarseClassesWizard-1;colColumnDisplayName_${f.name}`,
          scroll: { ref: 'grid-scroll', top: scrollTop, max_top: 126 },
          interaction: { state: visible ? 'point_observed' : 'point_not_observed' },
          allowed_actions: visible ? ['click', 'scroll'] : ['click'],
        };
      }),
    },
  });
  const channel = {
    async observe({ ready }) {
      const s = snapshot();
      if (ready && !ready(s)) throw new Error('not ready');
      return s;
    },
    async perform({ initialObservation, resolve }) {
      const act = resolve(initialObservation ?? snapshot());
      actions.push(act);
      if (act.verb === 'scroll') {
        scrollTop = Math.max(0, Math.min(126, scrollTop + act.delta_y));
        return;
      }
      if (act.verb === 'click') {
        const name = act.ref.replace('ref-', '');
        selected = fields.find((f) => f.name === name);
      }
    },
  };

  await selectCoarseClassesField(channel, baseline, 'Col6');
  assert.equal(selected.name, 'Col6');
  assert.ok(actions.some((a) => a.verb === 'scroll' && a.delta_y > 0));

  await selectCoarseClassesField(channel, baseline, 'Col1');
  assert.equal(selected.name, 'Col1');
  assert.ok(actions.some((a) => a.verb === 'scroll' && a.delta_y < 0));
});
