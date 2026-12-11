import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {inspectJavascriptWizardSettlement} from '../lib/javascript-wizard-settlement.mjs';
import {inspectJavascriptViewsSettlement} from '../lib/javascript-output-context.mjs';

const TARGET_ORIGIN = 'http://loginom.example.test';
const TARGET_BUILD = '7.5.0-beta+build.9609';

function visibleElement(tid, extra = {}) {
  return {
    isConnected: true,
    getAttribute: k => (k === 'data-tid' ? tid : null),
    getBoundingClientRect: () => ({x: 0, y: 0, width: 100, height: 40}),
    querySelectorAll: () => [],
    ...extra,
  };
}

function wizardSettlementFixture() {
  const packageNode = {};
  const workflow = {ParentNode: packageNode};
  const nodeData = {};
  const cell = {};
  const native = {FGuid: 'js', data: nodeData, FCell: cell};
  class ModelNodeTreeNode {
    constructor() {
      this.ParentNode = workflow;
      this.FGuid = 'js';
      this.FModelNode = nodeData;
    }
  }
  const tree = new ModelNodeTreeNode();
  class WizardTreeNode {
    constructor() {
      this.ParentNode = tree;
    }
  }
  const wizard = new WizardTreeNode();
  const root = visibleElement('MF;TF-1;WizrdMCF');
  class WizardModelComponentForm {
    constructor() {
      this.FModelNode = nodeData;
      this.FView = {el: {dom: root}};
    }
  }
  const wizardModel = new WizardModelComponentForm();
  const card = {Controller: {Node: {data: {node: wizard}}, FController: wizardModel}};
  const tabEl = {classList: {contains: name => name === 'x-tab-active'}};
  const crumb0 = {getAttribute: () => 'MF;TF-1;cnrNaviMode;b.s_0', textContent: 'Workflow'};
  const crumb1 = {getAttribute: () => 'MF;TF-1;cnrNaviMode;b.s_1', textContent: 'JavaScript'};
  const crumb2 = {getAttribute: () => 'MF;TF-1;cnrNaviMode;b.s_2', textContent: 'Настройка'};
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-tid="tab"]') return [tabEl];
      if (selector.startsWith('[data-tid^="MF;TF-1;cnrNaviMode;b.s_')) return [crumb0, crumb1, crumb2];
      if (selector === '[data-tid="MF;TF-1;WizrdMCF"]') return [root];
      return [];
    },
  };
  const first = {
    phase: 'verified',
    workflowId: 'wf',
    tab: tabEl,
    packageNode,
    nodeTargetWorkflowNode: workflow,
  };
  const receipts = new Map([['open', first]]);
  const realm = vm.createContext({
    document,
    location: {origin: TARGET_ORIGIN},
    getComputedStyle: () => ({visibility: 'visible'}),
    __loginomDockPreparationV1: {document, id: 'doc', receipts},
    bg: {
      app: {
        Version: TARGET_BUILD,
        ModelNodeTreeNode,
        WizardTreeNode,
        Application: {FInstance: {FMainForm: {Items: {Workspace: {getActiveTab: () => card}}}}},
      },
    },
  });
  const binding = {document, tab: card, workflow, native, nodeData, cell, model: {}};
  const prepared = {
    document_id: 'doc',
    node: {node_id: 'js'},
    workflow_ref: {
      workflow_id: 'wf',
      prefix: 'MF;TF-1',
      tab_tid: 'tab',
      navigation_path: [{tid: 'MF;TF-1;cnrNaviMode;b.s_0', label: 'Workflow'}],
    },
  };
  const run = () =>
    vm.runInContext('(' + inspectJavascriptWizardSettlement.toString() + ')', realm)({
      binding,
      prepared,
      targetOrigin: TARGET_ORIGIN,
      targetBuild: TARGET_BUILD,
    });
  return {receipts, first, run};
}

function viewsSettlementFixture() {
  const packageNode = {};
  const workflow = {ParentNode: packageNode};
  const nodeData = {};
  const cell = {};
  const native = {FGuid: 'js', data: nodeData, FCell: cell, FPorts: []};
  const port = {FGuid: 'port', data: {}, FCell: {parent: cell}, parent: native};
  native.FPorts = [{FCollection: [port]}];
  class ModelNodeTreeNode {
    constructor() {
      this.ParentNode = workflow;
      this.FGuid = 'js';
      this.FModelNode = nodeData;
    }
  }
  const nodeTree = new ModelNodeTreeNode();
  const viewRoot = visibleElement('MF;TF-1;ViewsForm');
  const panel = visibleElement('MF;TF-1;ViewsForm;cntPorts;port');
  class ViewsForm {
    constructor() {
      this.FModelNode = nodeData;
      this.FView = {el: {dom: viewRoot}};
      this.FPortList = {port: {Type: 0, Panel: {el: {dom: panel}}}};
    }
  }
  const viewCard = {Controller: {Node: {data: {node: nodeTree}}, FController: new ViewsForm()}};
  const tabEl = {classList: {contains: name => name === 'x-tab-active'}};
  const crumb0 = {getAttribute: () => 'MF;TF-1;cnrNaviMode;b.s_0', textContent: 'Workflow'};
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-tid="tab"]') return [tabEl];
      if (selector.startsWith('[data-tid^="MF;TF-1;cnrNaviMode;b.s_')) return [crumb0];
      if (selector === '[data-tid="MF;TF-1;ViewsForm"]') return [viewRoot];
      if (selector === '[data-tid="MF;TF-1;ViewsForm;cntPorts;port"]') return [panel];
      return [];
    },
  };
  const first = {
    phase: 'verified',
    workflowId: 'wf',
    tab: tabEl,
    packageNode,
    nodeTargetWorkflowNode: workflow,
  };
  const receipts = new Map([['open', first]]);
  const realm = vm.createContext({
    document,
    location: {origin: TARGET_ORIGIN},
    getComputedStyle: () => ({visibility: 'visible'}),
    __loginomDockPreparationV1: {document, id: 'doc', receipts},
    bg: {
      app: {
        Version: TARGET_BUILD,
        ModelNodeTreeNode,
        Application: {FInstance: {FMainForm: {Items: {Workspace: {getActiveTab: () => viewCard}}}}},
      },
    },
  });
  const binding = {document, tab: {}, workflow, native, nodeData, cell, model: {}};
  const held = {port, portData: port.data, portCell: port.FCell};
  const prepared = {
    document_id: 'doc',
    node: {node_id: 'js'},
    workflow_ref: {
      workflow_id: 'wf',
      prefix: 'MF;TF-1',
      tab_tid: 'tab',
      navigation_path: [{tid: 'MF;TF-1;cnrNaviMode;b.s_0', label: 'Workflow'}],
    },
  };
  const run = () =>
    vm.runInContext('(' + inspectJavascriptViewsSettlement.toString() + ')', realm)({
      binding,
      held,
      prepared,
      output: {port_guid: 'port'},
      targetOrigin: TARGET_ORIGIN,
      targetBuild: TARGET_BUILD,
    });
  return {receipts, first, run};
}

for (const [label, createFixture, expectedError, expectedSurface] of [
  ['wizard settlement', wizardSettlementFixture, /Wizard settlement original native owner changed/, 'wizard'],
  ['views settlement', viewsSettlementFixture, /Views settlement original native owner changed/, 'views'],
]) {
  test(`${label} accepts coherent duplicate receipts after Save As on Studio 7.5`, () => {
    const f = createFixture();
    f.receipts.set('rest-save-bind', {...f.first});
    const result = f.run();
    assert.equal(result.ready, true);
    assert.equal(result.surface, expectedSurface);
    assert.equal(result.native_owner_verified, true);
  });

  test(`${label} accepts coherent sibling receipt with unbound workflow when another receipt binds workflow`, () => {
    const f = createFixture();
    f.receipts.set('step-refresh', {...f.first, nodeTargetWorkflowNode: undefined});
    const result = f.run();
    assert.equal(result.ready, true);
    assert.equal(result.surface, expectedSurface);

    const reversed = createFixture();
    const bound = {...reversed.first};
    reversed.first.nodeTargetWorkflowNode = undefined;
    reversed.receipts.set('rest-save-bind', bound);
    const reversedResult = reversed.run();
    assert.equal(reversedResult.ready, true);
    assert.equal(reversedResult.surface, expectedSurface);
  });

  for (const field of ['tab', 'packageNode', 'nodeTargetWorkflowNode']) {
    test(`${label} refuses conflicting ${field} across verified receipts`, () => {
      const f = createFixture();
      f.receipts.set('rest-save-bind', {...f.first, [field]: {}});
      assert.throws(() => f.run(), expectedError);
    });
  }

  test(`${label} refuses empty or unbound receipts`, () => {
    const empty = createFixture();
    empty.receipts.clear();
    assert.throws(() => empty.run(), expectedError);

    const unbound = createFixture();
    unbound.first.nodeTargetWorkflowNode = undefined;
    unbound.receipts.set('rest-save-bind', {...unbound.first});
    assert.throws(() => unbound.run(), expectedError);

    const pending = createFixture();
    pending.first.phase = 'pending';
    assert.throws(() => pending.run(), expectedError);
  });
}
