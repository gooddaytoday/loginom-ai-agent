import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNode} from '../lib/node-apply.mjs';
import {prepareNodeTarget} from '../lib/node-target.mjs';
import {createSonnNodeSupport} from '../lib/sonn-node.mjs';
import {configureSonnSettings} from '../lib/sonn-procedure.mjs';
import {preflightSonnSource} from '../lib/sonn-preflight.mjs';

const source = {document_id: 'document', workflow_id: 'workflow', node_id: 'source'};
const workflow_ref = {workflow_id: source.workflow_id};
const input = {source, input: 0, output: 0};
const selected = [{kind: 'input_field', name: 'X'}, {kind: 'input_field', name: 'Y'}];
const request = {
  document_id: source.document_id,
  workflow_ref,
  target: {kind: 'new'},
  inputs: [input],
  mode: 'kohonen',
  parameters: {features: selected, normalization: 'none'},
};
const node_context = {...source, verified: true, surface: 'graph'};
const progress_state = {verified: true, source: 'native_progress_record', state: 'completed'};
const processSnapshot = {
  verified: true, show_completed: true, inventory_complete: true, root_id: 'process',
  node_context,
  native_state: {locked: false, running: false, active: true},
  processes: [
    {process_id: '1', record_id: 'group', parent_id: null, children_loaded: true, progress_state, error: false},
    {process_id: '1.1', record_id: 'child', parent_id: '1', progress_state, error: false,
      owner: {verified: true, node_id: source.node_id, source: 'native_process_model_identity'}},
  ],
};

function fixture(rows, {pageOwner = () => node_context, operation = {parameters: request}} = {}) {
  const readOffsets = [];
  const result = async context => preflightSonnSource({operation}, context??{}, {}, {createProcedure: ({preparedNodeContext}) => {
    assert.deepEqual(preparedNodeContext, {document_id: source.document_id, workflow_ref: operation.parameters.workflow_ref, node: source});
    return {
      readExistingProcesses: async () => processSnapshot,
      async readOutputPort({execution, port, rowOffset, sampleRows, requireExactNumbers}) {
        assert.equal(execution.execution_id, 'document:process:1');
        assert.equal(execution.process_record_id, 'child');
        assert.equal(port, 0);
        assert.equal(requireExactNumbers, true);
        readOffsets.push(rowOffset);
        const sample = rows.slice(rowOffset, rowOffset + sampleRows).map(row => row.map(value => ({type: 'real', value})));
        return {
          verified: true,
          cleanup_complete: true,
          node_context: pageOwner(rowOffset),
          output: {
            port,
            port_guid: 'source-port',
            execution_id: execution.execution_id,
            fresh: true,
            freshness_basis: 'completed_execution_port_source',
            schema: ['X', 'Y'].map((name, index) => ({name, index, type: 'real'})),
            row_count: rows.length,
            row_offset: rowOffset,
            next_row_offset: rowOffset + sample.length,
            sample_rows: sample.length,
            sample_complete: rowOffset === 0 && sample.length === rows.length,
            sample,
            precision: {numbers_verified: true},
          },
        };
      },
    };
  }});
  return {result, readOffsets};
}

test('SONN rejects a constant feature in the target preflight even when another feature varies', async () => {
  const training = fixture([[5, 0], [5, 1], [5, 2]]);
  await assert.rejects(training.result, error => {
    assert.equal(error.code, 'SONN_CONSTANT_FEATURE');
    assert.match(error.message, /SONN.*constant feature.*X/);
    assert.deepEqual(error.nodePhaseRefusal, {
      phase: 'target', status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true,
    });
    return true;
  });
  assert.deepEqual(training.readOffsets, [0]);
});

test('SONN checks beyond the first source page and refuses a later page from another node', async () => {
  const rows = Array.from({length: 101}, (_, i) => [i === 100 ? 6 : 5, i]);
  const own = fixture(rows);
  assert.equal((await own.result()).verified, true);
  assert.deepEqual(own.readOffsets, [0, 100]);

  const foreign = fixture(rows, {
    pageOwner: offset => offset === 0 ? node_context : {...node_context, node_id: 'other'},
  });
  await assert.rejects(foreign.result, /source page belongs to another node/);
  assert.deepEqual(foreign.readOffsets, [0, 100]);
});

test('SONN stops reading once two different values are proved for every training feature', async () => {
  const training = fixture(Array.from({length: 201}, (_, i) => [i, -i]));
  assert.equal((await training.result()).verified, true);
  assert.deepEqual(training.readOffsets, [0]);
});

test('SONN retraining refuses source preview for an existing node with unknown native type',async()=>{
  const node={...source,node_id:'unknown-sonn'};
  const parameters={...request,target:{kind:'existing',type:'datamining.sonn',ref:node},inputs:[]};
  const observe=test.mock.fn(async()=>({
    complete:true,document_id:parameters.document_id,workflow_ref:parameters.workflow_ref,
    nodes:[{ref:node,type:'unknown-native-icon'},{ref:source,type:'imports.text'}],
    links:[{source:source.node_id,output:0,target:node.node_id,input:0}],
  }));
  const training=fixture([[0,1],[1,2]],{operation:{parameters,nodeTargetAdapter:{observe}}});
  await assert.rejects(training.result,/native SONN component type is unverified/);
  assert.equal(observe.mock.callCount(),1);
  assert.deepEqual(training.readOffsets,[]);
});

test('SONN Kohonen refuses replacement of an existing 2D node input before changing its link',async()=>{
  const node={...source,node_id:'sonn'};
  const originalSource={...source,node_id:'original'};
  const originalLink={source:originalSource.node_id,output:0,target:node.node_id,input:0};
  const applyRequest={
    ...request, operation_id:'sonn-replace', contract_revision:'1.0.0',
    workflow_ref:{...workflow_ref,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
      navigation_path:[{tid:'root',label:'Scenario'}]},
    target:{kind:'existing',type:'datamining.sonn',ref:node},
    inputs:[{...input,replace_existing:true}], mappings:[], finish:'execute',
    read:{ports:[0,1],sample_rows:10,require_exact_numbers:true},
    budgets:{configure_ms:1000,execute_ms:1000,total_ms:10000},
  };
  const operation={id:applyRequest.operation_id,parameters:applyRequest,deadline:Date.now()+10000};
  const training=fixture([[0,1],[1,2]],{operation});
  // Inject the observation a trusted graph adapter would supply once the native
  // SONN identity is known. The browser adapter still refuses an unknown icon.
  const graph={
    complete:true,document_id:source.document_id,workflow_ref:applyRequest.workflow_ref,
    nodes:[
      {ref:node,type:'datamining.sonn',label:'SONN',inputs:[0],outputs:[0,1]},
      ...[source,originalSource].map(ref=>({ref,type:'imports.text',label:ref.node_id,inputs:[],outputs:[0]})),
    ], links:[originalLink],
  };
  const mutations=[];
  const verified={verified:true,cleanup_complete:true,effect_possible:false};
  const adapter={
    observe:async()=>structuredClone(graph),
    preflight:async()=>{},
    mutate:async ({kind,parameters:{edge}})=>{
      mutations.push(kind);
      if(kind==='remove_link')graph.links=graph.links.filter(link=>link.source!==edge.source);
      if(kind==='connect')graph.links.push(edge);
      return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
    },
  };
  const root='MF;TF-1;WizrdMCF';
  const openWizard=test.mock.fn(async()=>verified);
  const drivers={
    verifySource:async()=>verified,
    async prepareTarget(request,context){
      await training.result(context);
      const prepared=await prepareNodeTarget({
        request,operation,adapter,record:async event=>event,
      });
      assert.equal(prepared.status,'SUCCEEDED',prepared.error);
      return {...verified,effect_possible:mutations.length>0,node:prepared.node.ref};
    },
    mapPorts:async()=>verified,
    openWizard,
    configureCalculator:(_context,parameters)=>configureSonnSettings({
      observe:async()=>({
        wizard:{stage:'sonn',root_tid:root},
        prepared_node_context:{...node,verified:true,surface:'wizard'},
        ui:{elements:[
          {tid:root+';SONNWizard;network',label:'Сеть Кохонена',check_state:{checked:true}},
          {tid:root+';SONNWizard;topology',role:'combobox',signature:{value:'2D'}},
        ]},
      }),
    },parameters),
    finishGraph:async()=>assert.fail('Refused SONN must not execute'),
  };
  const result=await applyNode({
    request:applyRequest,operation,drivers,handlers:createSonnNodeSupport({}).nodeApplyHandlers,
    record:async event=>event,
  });
  assert.deepEqual(graph.links,[originalLink],result.error?.message);
  assert.deepEqual(mutations,[]);
  assert.match(result.error.message,/preserve the existing graph/);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.pending_phase,null);
  assert.equal(openWizard.mock.callCount(),0);
  assert.deepEqual(training.readOffsets,[]);
});
