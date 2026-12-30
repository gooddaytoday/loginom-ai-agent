import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {dispatchNodeApi, nodeApiTools} from '../lib/node-api.mjs';
import {createNodeReadDrivers} from '../lib/node-read-driver.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const workflow = {
  workflow_id: 'workflow', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  prefix: 'MF;TF-1', navigation_path: [{tid: 'scenario', label: 'Scenario'}],
};
const ref = node_id => ({document_id: 'document', workflow_id: workflow.workflow_id, node_id});
const support = createCandidateNodeSupport({targetOrigin: 'https://app.loginom.ai', targetBuild: '7.4.2'});
const request = () => ({
  operation_id: 'tree-join', contract_revision: '1.0.0', document_id: 'document', workflow_ref: workflow,
  target: {kind: 'new', type: 'trees.join'},
  inputs: [{source: ref('main'), input: 0, output: 0}, {source: ref('attached'), input: 1, output: 0}],
  mode: 'container', parameters: {receiver_path: '/Root/Target', skip_root: false}, mappings: [],
  finish: 'execute', read: {ports: [0], sample_rows: 0, require_exact_numbers: true},
  budgets: {configure_ms: 10000, execute_ms: 10000, total_ms: 20000},
});

test('node apply admits two named tree roles and only the explicit container configuration', async () => {
  const valid = request();
  const admitted = await dispatchNodeApi({
    tools: nodeApiTools,
    startNodeApply: args => validateNodeApplyRequest(args, support.nodeApplyHandlers, {fresh: true}),
  }, 'dock_node_apply', valid);
  assert.deepEqual(admitted.handler.modes, ['container']);
  const tool = nodeApiTools.find(tool => tool.name === 'dock_node_apply');
  assert.ok(tool.inputSchema.properties.target.properties.type.enum.includes('trees.join'));
  for (const [invalid, error] of [
    [{mode: 'array'}, /configuration mode/],
    [{inputs: [valid.inputs[0]]}, /inputs 0 and 1/],
    [{parameters: {receiver_path: '/Root/Target'}}, /skip_root/],
    [{parameters: {receiver_path: '/Root/Bad~2Name', skip_root: false}}, /receiver_path/],
    [{mappings: [{direction: 'output', port: 0, autosync: false}]}, /mapping/],
  ]) assert.throws(() => validateNodeApplyRequest({...valid, ...invalid}, support.nodeApplyHandlers, {fresh: true}), error);
});

test('target preflight refuses array receivers, targets inside arrays and a skipped array root', async () => {
  const shape = (path, parent, is_array = false) => ({path, parent, is_array, is_container: true});
  const mainRoot = {...shape('', null), name: 'Root'};
  const attachedRoot = {...shape('', null), name: 'Details'};
  for (const [main, attached, parameters, error] of [
    [[mainRoot, shape('/Target', 0, true)], [attachedRoot], {}, /receiver is an array/],
    [[mainRoot, shape('/Batch', 0, true), shape('/Batch/Target', 1)], [attachedRoot],
      {receiver_path: '/Root/Batch/Target'}, /receiver is inside an array/],
    [[mainRoot, shape('/Target', 0)], [{...attachedRoot, is_array: true}], {skip_root: true}, /cannot skip an array root/],
    [[mainRoot, shape('/Target', 0)], [attachedRoot], {}, null],
  ]) {
    const current = request();
    Object.assign(current.parameters, parameters);
    const graph = {
      complete: true, document_id: current.document_id, workflow_ref: workflow,
      nodes: current.inputs.map(input => ({ref: input.source, outputs: [0], output_kinds: ['tree']})), links: [],
    };
    const steps = current.inputs.flatMap(({source}, input) => {
      const node_context = {...source, verified: true, surface: 'graph'};
      const port_guid = 'port-' + input;
      const group = {process_id: '1', record_id: 'group', parent_id: null, children_loaded: true, error: false,
        progress_state: {verified: true, source: 'native_progress_record', state: 'completed'}};
      const execution_id = 'document:root:1';
      return [
        {verified: true, node_context, ports: [{index: 0, kind: 'tree', active: true, port_guid}]},
        {verified: true, root_id: 'root', node_context, show_completed: true, inventory_complete: true,
          native_state: {active: true, running: false, locked: false},
          processes: [group, {...group, process_id: '1.1', record_id: 'child', parent_id: '1',
            owner: {verified: true, node_id: source.node_id, source: 'native_process_model_identity'}}]},
        {verified: true, cleanup_complete: true, node_context, output: {
          port: 0, port_guid, port_kind: 'tree', fresh: true, execution_id, sample_complete: false,
          freshness_basis: 'completed_execution_port_source', tree: {schema: input === 0 ? main : attached},
        }},
      ];
    });
    const driver = support.nodeApplyDriverFactory({
      operation: {parameters: current, nodeTargetAdapter: {observe: async () => graph}},
      execute: async () => {
        assert.ok(steps.length, 'only existing read capabilities may be called');
        return steps.shift();
      },
    });
    if (error) await assert.rejects(() => driver.beforeTarget({deadline: Date.now() + 1000}), error);
    else {
      const result = await driver.beforeTarget({deadline: Date.now() + 1000});
      assert.deepEqual(result.sources.map(port => [port.input, port.source.node_id, port.source_port_guid]),
        [[0, 'main', 'port-0'], [1, 'attached', 'port-1']]);
    }
  }
});

test('the wizard advances both input pages and checks the exact receiver before committing settings', async () => {
  const {configureTreeJoin} = await import('../lib/trees-joindatatree-node.mjs');
  const root_tid = 'MF;TF-1;WizrdMCF';
  const base = root_tid + ';JoinTreeWizard;';
  const makeState = () => ({
    prepared_node_context: {...ref('join'), verified: true, surface: 'wizard'},
    wizard: {status: 'observed', stage, root_tid},
    ui: {elements: [
      {tid: root_tid + ';btnNext', ref: 'next', allowed_actions: ['wizard_step']},
      ...['primary', 'backup', 'skip'].map(name => ({tid: base + name, ref: name, allowed_actions: ['click']})),
    ]},
    node_tree: {verified: true, mode: 'container', skip_root: skip, skip_tid: base + 'skip', rows: [
      {path: '/Root/Target', record_id: 'primary-record', checked: selected === 'primary', checkbox_tid: base + 'primary'},
      {path: '/Root/Backup/Target', record_id: 'backup-record', checked: selected === 'backup', checkbox_tid: base + 'backup'},
    ]},
  });
  const targets = ['tree_input_mapping', 'tree_join_input_attached', 'tree_join', 'tree_output_mapping', 'done'];
  const actions = [];
  let stage = targets[0];
  let selected = 'backup';
  let skip = false;
  const channel = {
    observe: async ({ready}) => {const state = makeState(); assert.ok(ready(state)); return state;},
    perform: async ({initialObservation, ready, identity, resolve}) => {
      assert.ok(ready(initialObservation));
      assert.ok(identity(initialObservation));
      const action = resolve(initialObservation);
      actions.push(action.ref === 'next' ? action.expected_stage : action.ref);
      if (action.ref === 'next') stage = targets[targets.indexOf(stage) + 1];
      else if (action.ref === 'skip') skip = true;
      else selected = action.ref;
    },
  };
  const applied = await configureTreeJoin(channel, {receiver_path: '/Root/Target', skip_root: true}, {request: request()});
  assert.deepEqual(actions, ['tree_join_input_attached', 'tree_join', 'primary', 'skip', 'tree_output_mapping', 'done']);
  assert.equal(applied.configuration.receiver_record_id, 'primary-record');
  assert.equal(applied.configuration.receiver_path, '/Root/Target');
  assert.equal(applied.configuration.skip_root, true);
});

test('the common reread accepts only the full tree join output with the retained schema', async () => {
  const schema = [{path: '', name: 'Root', is_container: true, is_array: false}];
  const execution = {verified: true, owner_verified: true, execution_id: 'fresh-execution'};
  const complete = {port: 0, port_kind: 'tree', sample_complete: true, tree: {
    schema, complete: true, instances: [{path: '/id', value: '9007199254740993'}],
  }};
  let current = complete;
  const readFactory = vm.runInNewContext('(' + createNodeReadDrivers.toString() + ')', {
    need: (ok, message) => {if (!ok) throw Error(message);},
    verified: value => value,
    isUnchangedTextImportExecution: () => false,
    isUnchangedTransformExecution: () => false,
    createNodeProcedure: () => ({readOutputPort: async () => ({output: current})}),
    createNodeExecutionProcedure: () => ({prepare: async () => {}, waitCompleted: async () => execution}),
    finishConfiguredGraph: async () => ({}),
  });
  const apply = request();
  const parameters = {
    ...apply, target: {kind: 'existing', type: 'trees.join', ref: ref('saved')}, mode: 'read_existing_output',
    parameters: {schemas: [{port: 0, schema}], execution_policy: 'execute'},
  };
  const ctx = {node: parameters.target.ref, deadline: Date.now() + 1000, execution};
  const reread = readFactory({operation: {parameters}}, {});
  await reread.finishGraph('execute', ctx);
  await reread.waitExecution(ctx);
  const output = await reread.readOutput(apply.read, ctx);
  assert.equal(output.status, 'complete');
  assert.equal(output.ports[0], complete);
  for (const tree of [{...complete.tree, complete: false}, {...complete.tree, schema: [{...schema[0], name: 'Other'}]}]) {
    current = {...complete, sample_complete: tree.complete, tree};
    await assert.rejects(() => reread.readOutput(apply.read, ctx), /Retained tree schema changed/);
  }
});
