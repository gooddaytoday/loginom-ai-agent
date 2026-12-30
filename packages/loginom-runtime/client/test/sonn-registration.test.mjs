import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchNodeApi, nodeApiTools} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createNodeOperationRunner} from '../lib/node-operation-runner.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {validateUiAction} from '../lib/workspace-ui.mjs';

const node = {document_id:'doc', workflow_id:'wf', node_id:'sonn'};
const train = {
  operation_id:'sonn-train', contract_revision:'1.0.0', document_id:'doc',
  workflow_ref:{workflow_id:'wf', prefix:'MF;TF-1', tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
    navigation_path:[{tid:'root', label:'Scenario'}]},
  target:{kind:'existing', type:'datamining.sonn', ref:node},
  inputs:[],
  mode:'kohonen', parameters:{features:['X','Y'].map(name=>({kind:'input_field', name})), size_x:3, seed:42},
  mappings:[], finish:'execute', read:{ports:[0,1], sample_rows:100, require_exact_numbers:true},
  budgets:{configure_ms:600000, execute_ms:120000, total_ms:600000},
};

test('SONN validates public requests for existing nodes and refuses creation and settings outside r01', async () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://example.test', targetBuild:'7.4.2'});
  const runtime = {tools:nodeApiTools, startNodeApply(args) {
    validateNodeApplyRequest(args, support.nodeApplyHandlers);
    return args.target.type;
  }};
  const apply = {...train, mode:'apply', parameters:{}};
  for (const request of [train, apply]) {
    const reply = await dispatchNodeApi(runtime, 'dock_node_apply', request);
    assert.equal(reply, 'datamining.sonn');
  }
  await assert.rejects(dispatchNodeApi(runtime, 'dock_node_apply', {
    ...train, target:{kind:'new', type:'datamining.sonn'},
    inputs:[{input:0, output:0, source:{...node, node_id:'source'}}],
  }),/existing targets only/);
  for (const request of [
    {...train, parameters:{...train.parameters, size_x:101}},
    {...train, parameters:{...train.parameters, normalization:'standardize'}},
    {...train, mode:'g_means'},
    {...apply, parameters:{seed:43}},
  ]) await assert.rejects(dispatchNodeApi(runtime, 'dock_node_apply', request));
});

test('SONN advertises and enforces the public limit on explicit training seeds', async () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://example.test', targetBuild:'7.4.2'});
  const runtime = {tools:nodeApiTools, startNodeApply(args) {
    validateNodeApplyRequest(args, support.nodeApplyHandlers);
    return args.parameters.seed;
  }};
  const training = seed=>({...train, parameters:{...train.parameters, seed}});
  const limit = 2147483647;
  for (const tool of ['dock_node_apply','dock_node_resume']) {
    assert.equal(await dispatchNodeApi(runtime,tool,training(limit)),limit);
    await assert.rejects(dispatchNodeApi(runtime,tool,training(limit+1)),/parameters.*seed/);
  }
  const seed = support.nodeApplyHandlers.get('datamining.sonn').parameter_schema.properties.seed;
  assert.equal(seed.minimum,1);
  assert.equal(seed.maximum,limit);
  assert.throws(()=>validateNodeApplyRequest(training(limit+1),support.nodeApplyHandlers),/seed/);
});

test('SONN wizard transitions are admitted only from their observed pages', () => {
  const snapshot = (stage, sonn_page=true) => ({
    wizard:{status:'observed', stage, root_ref:'ui-root', sonn_page},
    ui:{elements:[{ref:'ui-next', allowed_actions:['wizard_step'],
      wizard_step:{direction:'next', stage, root_ref:'ui-root'}}]},
  });
  const next = expected_stage => ({verb:'wizard_step', ref:'ui-next', expected_stage});
  assert.doesNotThrow(() => validateUiAction(next('sonn'), snapshot('normalization')));
  assert.doesNotThrow(() => validateUiAction(next('done'), snapshot('sonn')));
  assert.throws(() => validateUiAction(next('sonn'), snapshot('normalization',false)));
  assert.throws(() => validateUiAction(next('sonn'), snapshot('clustering')));
  assert.throws(() => validateUiAction(next('output_mapping'), snapshot('sonn')));
});

test('SONN Apply and Resume reject an explicit incomplete read before launching a node job', async () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://example.test', targetBuild:'7.4.2'});
  const jobs = createNodeOperationRunner({
    validate:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers).handler.revision,
    progress:()=>null,
    run:()=>assert.fail('Incomplete SONN reads must be refused before the node worker starts'),
  });
  const runtime = {tools:nodeApiTools,startNodeApply:jobs.start};
  for (const tool of ['dock_node_apply','dock_node_resume']) {
    for (const request of [train,{...train,mode:'apply',parameters:{}}]) {
      for (const ports of [[],[0],[1]]) {
        await assert.rejects(dispatchNodeApi(runtime,tool,{...request,read:{...request.read,ports}}), /requires both ports/);
        assert.equal(jobs.has(request.operation_id),false);
      }
    }
  }
});

test('SONN compact requests default to both ports and preserve explicit port lists', () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://example.test', targetBuild:'7.4.2'});
  const bindings = createUserWorkflowBindings();
  bindings.remember(train);
  for (const request of [train,{...train,mode:'apply',parameters:{}}]) {
    const expanded = bindings.expandNode({...request,read:undefined});
    assert.deepEqual(expanded.read.ports,[0,1]);
    assert.doesNotThrow(()=>validateNodeApplyRequest(expanded,support.nodeApplyHandlers));
    assert.deepEqual(bindings.expandNode({...request,read:{ports:[0]}}).read.ports,[0]);
    const reversed = bindings.expandNode({...request,read:{ports:[1,0]}});
    assert.deepEqual(reversed.read.ports,[1,0]);
    assert.doesNotThrow(()=>validateNodeApplyRequest(reversed,support.nodeApplyHandlers));
  }
});
